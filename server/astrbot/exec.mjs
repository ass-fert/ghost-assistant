/**
 * 子进程执行工具：安装 AstrBot、探测 Python 时使用。
 *
 * 统一要求：
 *   - 参数数组传入 spawn，绝不拼 shell 字符串；
 *   - 有超时与输出上限，超时会杀掉整个进程树；
 *   - 逐行回调用于把日志实时推给控制台。
 */
import { spawn } from 'node:child_process';

const ANSI = /\u001b\[[0-9;]*m/g;

export function stripAnsi(text) {
  return String(text ?? '').replace(ANSI, '');
}

export function killProcessTree(child, logger = console) {
  if (!child || child.killed || child.exitCode !== null) return;
  try {
    if (process.platform === 'win32' && child.pid) {
      const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
      killer.on('error', (error) => logger?.warn?.('[astrbot] taskkill 失败', error.message));
    } else {
      child.kill('SIGTERM');
      setTimeout(() => {
        try {
          if (child.exitCode === null) child.kill('SIGKILL');
        } catch {
          /* 已退出 */
        }
      }, 3000).unref?.();
    }
  } catch (error) {
    logger?.warn?.('[astrbot] 结束子进程失败', error.message);
  }
}

/**
 * 执行一次命令并等待结束。
 *
 * @param {string} command
 * @param {string[]} args
 * @param {object} [options]
 * @param {string} [options.cwd]
 * @param {NodeJS.ProcessEnv} [options.env]
 * @param {number} [options.timeoutMs]
 * @param {(line: string, stream: 'stdout'|'stderr') => void} [options.onLine]
 * @param {number} [options.maxBuffer]
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<{ code: number|null, signal: NodeJS.Signals|null, stdout: string, stderr: string }>}
 */
export function runCommand(command, args = [], options = {}) {
  const {
    cwd,
    env,
    timeoutMs = 120000,
    onLine = null,
    maxBuffer = 4 * 1024 * 1024,
    signal = null,
  } = options;

  return new Promise((resolvePromise, rejectPromise) => {
    let child;
    try {
      child = spawn(command, args, {
        cwd,
        env: env ? { ...process.env, ...env } : process.env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      rejectPromise(error);
      return;
    }

    let stdout = '';
    let stderr = '';
    let settled = false;
    let timeoutTimer = null;
    let lineBuffer = '';

    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (signal) signal.removeEventListener?.('abort', onAbort);
      if (error) rejectPromise(error);
      else resolvePromise(result);
    };

    const append = (stream, chunk) => {
      const text = stripAnsi(chunk.toString('utf8'));
      if (stream === 'stdout') stdout = (stdout + text).slice(-maxBuffer);
      else stderr = (stderr + text).slice(-maxBuffer);
      lineBuffer += text;
      const lines = lineBuffer.split(/\r?\n/);
      lineBuffer = lines.pop() ?? '';
      for (const line of lines) {
        if (line.trim() && onLine) onLine(line.trim(), stream);
      }
    };

    const onAbort = () => {
      killProcessTree(child);
      finish(Object.assign(new Error('AstrBot 安装已取消'), { code: 'ABORTED' }));
    };
    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener?.('abort', onAbort, { once: true });
    }

    child.stdout?.on('data', (chunk) => append('stdout', chunk));
    child.stderr?.on('data', (chunk) => append('stderr', chunk));

    timeoutTimer = setTimeout(() => {
      killProcessTree(child);
      finish(
        Object.assign(new Error(`命令执行超时（${Math.round(timeoutMs / 1000)}s）：${command}`), {
          code: 'TIMEOUT',
          stderr,
        }),
      );
    }, Math.max(1000, timeoutMs));
    timeoutTimer.unref?.();

    child.on('error', (error) => finish(error));
    child.on('close', (code, closeSignal) => {
      if (lineBuffer.trim() && onLine) onLine(lineBuffer.trim(), 'stdout');
      lineBuffer = '';
      finish(null, { code, signal: closeSignal, stdout, stderr });
    });
  });
}

export default runCommand;
