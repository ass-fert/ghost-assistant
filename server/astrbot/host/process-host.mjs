/**
 * 进程宿主（desktop / 本地托管）：把 AstrBot 作为独立的 Python 子进程管好。
 *
 * 职责边界（只做四件事，别的都不做）：
 *   1. spawn `python -m astrbot.cli run --port N`；
 *   2. HTTP 就绪探测；
 *   3. 日志环形缓冲 + 崩溃自动重启；
 *   4. 优雅停止（进程树）。
 *
 * 不负责：配置持久化、对话传输、安装依赖 —— 分别属于 runtime / transport / installer。
 * spawn / probe 可注入，单元测试不需要真的安装 AstrBot。
 *
 * 进程内托管请用 ../host/inprocess-host.mjs；两者实现同一套宿主接口，
 * 由 ../host/index.mjs 按平台选择。
 */
import { spawn } from 'node:child_process';
import { delimiter } from 'node:path';
import { astrbotCommand, inspectInstallation } from '../installer.mjs';
import { VENDOR_DIR } from '../vendor.mjs';
import { killProcessTree, stripAnsi } from '../exec.mjs';

const START_TIMEOUT_MS = 180000;
const PROBE_INTERVAL_MS = 600;
const MAX_LOGS = 400;
const MAX_RESTARTS = 3;

const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));

async function defaultProbe(baseUrl, timeoutMs = 2500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/api/auth/setup-status`, {
      signal: controller.signal,
      headers: { accept: 'application/json' },
    });
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * @param {object} options
 * @param {string} options.rootDir
 * @param {number} options.port
 * @param {string} options.baseUrl
 * @param {Console|object} [options.logger]
 * @param {typeof spawn} [options.spawnFn]
 * @param {(baseUrl: string) => Promise<boolean>} [options.probeFn]
 */
export function createProcessHost({
  rootDir,
  port,
  baseUrl,
  vendorDir = VENDOR_DIR,
  logger = console,
  spawnFn = spawn,
  probeFn = defaultProbe,
} = {}) {
  if (!rootDir) throw new Error('createProcessHost 需要 rootDir');

  const state = {
    status: 'stopped',
    pid: null,
    startedAt: null,
    readyAt: null,
    lastError: '',
    restarts: 0,
  };
  const logs = [];
  let child = null;
  let stopping = false;
  let closed = false;
  let restartTimer = null;
  let probeAbort = false;

  function log(message, level = 'info') {
    const line = {
      ts: Date.now(),
      level,
      message: stripAnsi(String(message ?? '')).slice(0, 2000),
    };
    logs.push(line);
    if (logs.length > MAX_LOGS) logs.splice(0, logs.length - MAX_LOGS);
    const output = `[astrbot] ${line.message}`;
    if (level === 'error') logger?.error?.(output);
    else if (level === 'warn') logger?.warn?.(output);
    else logger?.log?.(output);
  }

  function appendChunk(stream, chunk) {
    const text = stripAnsi(chunk.toString('utf8'));
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;
      const level = /error|exception|traceback|failed/i.test(line) ? 'error' : /warn/i.test(line) ? 'warn' : 'info';
      log(line, level);
    }
  }

  function attach(nextChild) {
    child = nextChild;
    nextChild.expectedStop = false;
    state.pid = nextChild.pid ?? null;
    nextChild.stdout?.on('data', (chunk) => appendChunk('stdout', chunk));
    nextChild.stderr?.on('data', (chunk) => appendChunk('stderr', chunk));
    nextChild.on('error', (error) => {
      state.lastError = error.message;
      log(`进程错误：${error.message}`, 'error');
    });
    nextChild.on('close', (code, signal) => {
      const wasStopping = nextChild.expectedStop || stopping;
      child = null;
      state.pid = null;
      if (wasStopping) {
        state.status = 'stopped';
        log(`已停止（code=${code ?? 'null'}）`);
        return;
      }
      state.status = 'error';
      state.lastError = `AstrBot 进程退出（code=${code ?? 'null'}${signal ? `, signal=${signal}` : ''}）`;
      log(state.lastError, 'error');
      if (state.restarts < MAX_RESTARTS) {
        const delay = 2 ** state.restarts * 1000;
        state.restarts += 1;
        log(`${delay}ms 后自动重启（第 ${state.restarts} 次）`, 'warn');
        restartTimer = setTimeout(() => {
          restartTimer = null;
          if (!stopping) void startInternal({ isRestart: true }).catch((error) => log(error.message, 'error'));
        }, delay);
        restartTimer.unref?.();
      } else {
        log('自动重启次数已达上限，请手动重启或查看日志', 'error');
      }
    });
  }

  async function waitForReady(timeoutMs = START_TIMEOUT_MS) {
    const deadline = Date.now() + timeoutMs;
    while (!probeAbort && Date.now() < deadline) {
      if (state.status === 'running') return true;
      if (state.status === 'error' && !child) return false;
      let ready = false;
      try {
        ready = await probeFn(baseUrl);
      } catch {
        ready = false;
      }
      if (ready) {
        state.status = 'running';
        state.readyAt = Date.now();
        state.restarts = 0;
        log(`已就绪：${baseUrl}`);
        return true;
      }
      await sleep(PROBE_INTERVAL_MS);
    }
    return false;
  }

  async function startInternal({ isRestart = false } = {}) {
    if (closed) throw new Error('AstrBot 宿主已关闭');
    if (state.status === 'running' || child) return state.status;
    const install = inspectInstallation(rootDir, { vendorDir });
    if (!install.installed) {
      state.status = 'error';
      state.lastError = 'AstrBot 尚未安装';
      throw new Error(state.lastError);
    }

    stopping = false;
    probeAbort = false;
    if (restartTimer) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
    state.status = 'starting';
    state.lastError = '';
    if (!isRestart) state.restarts = 0;
    state.startedAt = Date.now();

    const { command, args } = astrbotCommand(rootDir);
    log(`启动 AstrBot：${command} ${args.join(' ')} run --port ${port}`);
    let nextChild;
    try {
      nextChild = spawnFn(command, [...args, 'run', '--port', String(port)], {
        cwd: rootDir,
        env: {
          ...process.env,
          ASTRBOT_ROOT: rootDir,
          ASTRBOT_CLI: '1',
          DASHBOARD_PORT: String(port),
          PYTHONPATH: [vendorDir, process.env.PYTHONPATH].filter(Boolean).join(delimiter),
          PYTHONDONTWRITEBYTECODE: '1',
          PYTHONUNBUFFERED: '1',
          PYTHONIOENCODING: 'utf-8',
        },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      state.status = 'error';
      state.lastError = error.message;
      throw error;
    }
    attach(nextChild);

    const ready = await waitForReady();
    if (!ready) {
      state.status = 'error';
      state.lastError = 'AstrBot 在限定时间内未就绪';
      log(state.lastError, 'error');
      killProcessTree(nextChild, logger);
      throw new Error(state.lastError);
    }
    return state.status;
  }

  async function stop() {
    stopping = true;
    probeAbort = true;
    if (restartTimer) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
    if (!child) {
      state.status = 'stopped';
      state.pid = null;
      return;
    }
    state.status = 'stopping';
    const target = child;
    target.expectedStop = true;
    log('正在停止 AstrBot…');
    killProcessTree(target, logger);
    const deadline = Date.now() + 10000;
    while (child && Date.now() < deadline) await sleep(120);
    if (child) {
      state.status = 'stopped';
      state.pid = null;
      child = null;
      log('停止超时，已强制结束进程树', 'warn');
    }
    state.status = 'stopped';
  }

  return {
    kind: 'process',
    hasDirectChat: false,
    start: () => startInternal(),
    restart: async () => {
      if (closed) throw new Error('AstrBot 宿主已关闭');
      await stop();
      stopping = false;
      return startInternal();
    },
    stop,
    close: async () => {
      closed = true;
      await stop();
    },
    waitForReady,
    status() {
      return { ...state, logs: undefined };
    },
    getLogs(limit = 120) {
      return logs.slice(-Math.max(1, limit));
    },
    get rootDir() {
      return rootDir;
    },
    get baseUrl() {
      return baseUrl;
    },
  };
}

/** 兼容旧名字（v0.5 之前叫 supervisor）。 */
export const createSupervisor = createProcessHost;

export default createProcessHost;
