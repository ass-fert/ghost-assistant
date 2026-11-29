/**
 * 进程内宿主（Android / Chaquopy）：AstrBot 的 Python 运行时与本应用同进程，
 * 不再 spawn 子进程，也不再需要 6185 端口上的独立服务。
 *
 * 与 process-host 的差别只在「怎么起、怎么停、怎么问状态」；
 * 对话要么走 pythonHost.chat() 直连（transport/direct.mjs），
 * 要么由 pythonHost 自己在本进程内起 loopback HTTP（transport/http.mjs 复用旧契约）。
 *
 * ---------------------------------------------------------------------------
 * pythonHost 契约（平台层注入，纯 JS 可调用的对象或 Promise 包装）
 * ---------------------------------------------------------------------------
 *   start({ rootDir, port, baseUrl, dataDir, knowledgeBase, config }) => Promise<{ pid? }>
 *   stop() => Promise<void>
 *   status() => { status: 'stopped'|'starting'|'running'|'error', pid?, startedAt?, readyAt?, lastError? }
 *   logs(limit) => Array<{ ts, level, message }>
 *   chat?({ text, username, sessionId, timeoutMs, signal }) => Promise<{ text, sessionId }>
 *
 * 约束：
 *   - 平台层没注入 pythonHost 时，构造即抛错（不允许静默退化）；
 *   - 宿主不替平台层做「启动 Python 解释器」这类平台决策，只做生命周期编排；
 *   - 崩溃不自动重启（进程内重启等于重启整个 App），由平台层重启。
 */
import { AstrBotError } from '../client.mjs';

const POLL_INTERVAL_MS = 300;
const DEFAULT_READY_TIMEOUT_MS = 60000;
const MAX_LOGS = 400;

const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));

function requireBridge(pythonHost) {
  if (!pythonHost || typeof pythonHost !== 'object') {
    throw new AstrBotError('进程内宿主要求平台层注入 pythonHost（Android/Chaquopy）', {
      code: 'ASTRBOT_HOST_MISSING',
    });
  }
  for (const method of ['start', 'stop', 'status']) {
    if (typeof pythonHost[method] !== 'function') {
      throw new AstrBotError(`pythonHost 缺少 ${method}()`, { code: 'ASTRBOT_HOST_INVALID' });
    }
  }
  return pythonHost;
}

/**
 * @param {object} options
 * @param {object} options.pythonHost 平台层注入的 Python 宿主
 * @param {string} options.rootDir
 * @param {number} options.port
 * @param {string} [options.baseUrl]
 * @param {string} [options.dataDir]
 * @param {Console|object} [options.logger]
 * @param {number} [options.readyTimeoutMs]
 */
export function createInProcessHost({
  pythonHost = null,
  rootDir,
  port,
  baseUrl = `http://127.0.0.1:${port}`,
  dataDir = '',
  logger = console,
  readyTimeoutMs = DEFAULT_READY_TIMEOUT_MS,
} = {}) {
  if (!rootDir) throw new Error('createInProcessHost 需要 rootDir');
  const bridge = requireBridge(pythonHost);

  const state = {
    status: 'stopped',
    pid: null,
    startedAt: null,
    readyAt: null,
    lastError: '',
    restarts: 0,
  };
  const logs = [];
  let closed = false;
  let starting = null;

  function log(message, level = 'info') {
    const line = { ts: Date.now(), level, message: String(message ?? '').slice(0, 2000) };
    logs.push(line);
    if (logs.length > MAX_LOGS) logs.splice(0, logs.length - MAX_LOGS);
    const output = `[astrbot] ${line.message}`;
    if (level === 'error') logger?.error?.(output);
    else if (level === 'warn') logger?.warn?.(output);
    else logger?.log?.(output);
  }

  function readStatus() {
    try {
      return bridge.status() ?? {};
    } catch (error) {
      return { status: 'error', lastError: error?.message ?? String(error) };
    }
  }

  /** 把平台层的状态同步进本地状态机；平台层报错时保留 lastError。 */
  function sync() {
    const remote = readStatus();
    const next = String(remote.status ?? '');
    if (['starting', 'running', 'error'].includes(next)) state.status = next;
    if (next === 'stopped' && state.status !== 'stopping') state.status = 'stopped';
    if (remote.pid !== undefined) state.pid = remote.pid ?? null;
    if (remote.startedAt !== undefined) state.startedAt = remote.startedAt ?? null;
    if (remote.readyAt !== undefined) state.readyAt = remote.readyAt ?? null;
    if (remote.lastError) state.lastError = String(remote.lastError);
    if (state.status === 'running' && !state.readyAt) state.readyAt = Date.now();
    return state;
  }

  async function waitForReady(timeoutMs = readyTimeoutMs) {
    const deadline = Date.now() + Math.max(1000, timeoutMs);
    while (!closed && Date.now() < deadline) {
      sync();
      if (state.status === 'running') return true;
      if (state.status === 'error') return false;
      await sleep(POLL_INTERVAL_MS);
    }
    return state.status === 'running';
  }

  async function startInternal() {
    if (closed) throw new AstrBotError('AstrBot 宿主已关闭', { code: 'ASTRBOT_HOST_CLOSED' });
    if (state.status === 'running') return state.status;
    if (starting) return starting;

    state.status = 'starting';
    state.lastError = '';
    state.startedAt = Date.now();
    state.readyAt = null;
    log('启动进程内 AstrBot…');

    starting = (async () => {
      try {
        await bridge.start({
          rootDir,
          port,
          baseUrl,
          dataDir,
          // 知识库在进程内一律关闭：体积、内存与启动时间都不可接受（M2 范围之外）。
          knowledgeBase: false,
          config: { knowledgeBase: false },
        });
      } catch (error) {
        state.status = 'error';
        state.lastError = error?.message ?? String(error);
        log(`进程内启动失败：${state.lastError}`, 'error');
        throw new AstrBotError(state.lastError, { code: 'ASTRBOT_START_FAILED', cause: error });
      }
      const ready = await waitForReady();
      if (!ready) {
        state.status = 'error';
        state.lastError = state.lastError || 'AstrBot 进程内运行时在限定时间内未就绪';
        log(state.lastError, 'error');
        try {
          await bridge.stop();
        } catch {
          /* 已失败，忽略二次错误 */
        }
        throw new AstrBotError(state.lastError, { code: 'ASTRBOT_NOT_READY' });
      }
      state.status = 'running';
      log('进程内 AstrBot 已就绪');
      return state.status;
    })().finally(() => {
      starting = null;
    });
    return starting;
  }

  async function stop() {
    if (closed && state.status === 'stopped') return;
    state.status = 'stopping';
    log('正在停止进程内 AstrBot…');
    try {
      await bridge.stop();
    } catch (error) {
      log(`停止失败：${error?.message ?? error}`, 'warn');
    }
    state.status = 'stopped';
    state.pid = null;
  }

  async function chat(payload = {}) {
    if (typeof bridge.chat !== 'function') {
      throw new AstrBotError('进程内宿主未提供 chat 直连能力', { code: 'ASTRBOT_NO_DIRECT_CHAT' });
    }
    if (state.status !== 'running') {
      throw new AstrBotError(state.lastError || 'AstrBot 尚未就绪', { code: 'ASTRBOT_UNAVAILABLE' });
    }
    try {
      const reply = await bridge.chat(payload);
      return {
        text: String(reply?.text ?? ''),
        sessionId: String(reply?.sessionId ?? payload.sessionId ?? ''),
      };
    } catch (error) {
      if (error instanceof AstrBotError) throw error;
      throw new AstrBotError(`AstrBot 进程内对话失败：${error?.message ?? error}`, {
        code: 'ASTRBOT_CHAT_FAILED',
        cause: error,
      });
    }
  }

  return {
    kind: 'inprocess',
    get hasDirectChat() {
      return typeof bridge.chat === 'function';
    },
    start: () => startInternal(),
    restart: async () => {
      await stop();
      return startInternal();
    },
    stop,
    close: async () => {
      closed = true;
      await stop();
    },
    waitForReady,
    chat,
    status() {
      sync();
      return { ...state };
    },
    getLogs(limit = 120) {
      let remoteLogs = [];
      try {
        remoteLogs = typeof bridge.logs === 'function' ? bridge.logs(limit) ?? [] : [];
      } catch {
        remoteLogs = [];
      }
      return [...logs, ...remoteLogs]
        .filter((line) => line && line.message)
        .sort((a, b) => (a.ts ?? 0) - (b.ts ?? 0))
        .slice(-Math.max(1, limit));
    },
    get rootDir() {
      return rootDir;
    },
    get baseUrl() {
      return baseUrl;
    },
  };
}

export default createInProcessHost;
