/**
 * 平台 Python 桥的 JS 客户端（Android / Chaquopy）。
 *
 * 为什么需要这一层：Node 跑在 nodejs-mobile 的独立线程里，没有 JNI 反向调用的通道，
 * 但同一进程里的 Chaquopy 会起一个只监听 127.0.0.1 的 JSON 服务（Java 侧
 * `PythonBridgeServer`）。本模块就是这个服务的客户端，并把它包装成
 * `inprocess-host.mjs` 头注释里定义的 **pythonHost** 契约，于是 runtime 完全不用感知
 * 「Android 还是桌面」。
 *
 * ---------------------------------------------------------------------------
 * 线协议（版本 1）：TCP 回环 + 一问一答 + 每行一个 JSON
 * ---------------------------------------------------------------------------
 *   请求：{ "v": 1, "token": "<48 hex>", "op": "start|stop|status|logs|chat", "params": {...} }
 *   响应：{ "ok": true,  "data": {...} }
 *         { "ok": false, "error": "...", "code": "..." }
 *
 * 约束：
 *   - 只连 127.0.0.1；token 与 Node 的 WS token 分开，防同设备其它应用探测；
 *   - 一次请求一条连接，避免多路复用把「chat 阻塞 120s」拖成状态查询也卡住；
 *   - pythonHost 契约里 `status()` / `logs()` 是同步的，而 RPC 是异步的：
 *     所以这里维护一份缓存，由后台轮询刷新，宿主随时都能读到最近一次快照。
 */
import { connect } from 'node:net';
import { AstrBotError } from '../client.mjs';

export const PYTHON_BRIDGE_PROTOCOL = 1;

const DEFAULT_TIMEOUT_MS = 8000;
const STATUS_TIMEOUT_MS = 3000;
const DEFAULT_POLL_INTERVAL_MS = 400;
/** 每 N 次轮询取一次日志，避免 120s 的长对话期间状态查询被日志拖慢。 */
const LOG_POLL_EVERY = 5;
const MAX_LOGS = 400;
const MAX_RESPONSE_CHARS = 2 * 1024 * 1024;
const MIN_TOKEN_LENGTH = 16;
const START_TIMEOUT_MS = 45000;
const STOP_TIMEOUT_MS = 15000;
const STATUSES = new Set(['stopped', 'starting', 'running', 'error']);

function bridgeError(message, code, cause = null) {
  return new AstrBotError(message, { code, cause });
}

/**
 * 发一次 RPC。
 *
 * @param {{host: string, port: number, token: string}} endpoint
 * @param {string} op
 * @param {object} params
 * @param {number} timeoutMs
 * @param {AbortSignal|null} signal
 */
function requestOnce(endpoint, op, params, timeoutMs, signal = null) {
  const { host, port, token } = endpoint;
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port });
    let buffer = '';
    let settled = false;
    let timer = null;

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      signal?.removeEventListener?.('abort', onAbort);
      socket.destroy();
    };
    const settle = (error, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error);
      else resolve(value);
    };
    const onAbort = () => settle(bridgeError(`Python 桥请求已取消：${op}`, 'ASTRBOT_BRIDGE_ABORTED'));

    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener?.('abort', onAbort, { once: true });

    const wait = Math.max(1000, Number(timeoutMs) || DEFAULT_TIMEOUT_MS);
    timer = setTimeout(
      () => settle(bridgeError(`Python 桥请求超时：${op}（${wait}ms）`, 'ASTRBOT_BRIDGE_TIMEOUT')),
      wait,
    );

    socket.setEncoding('utf8');
    socket.once('connect', () => {
      socket.write(`${JSON.stringify({ v: PYTHON_BRIDGE_PROTOCOL, token, op, params: params ?? {} })}\n`);
    });
    socket.on('data', (chunk) => {
      buffer += chunk;
      if (buffer.length > MAX_RESPONSE_CHARS) {
        settle(bridgeError('Python 桥响应超过 2MB 上限', 'ASTRBOT_BRIDGE_TOO_LARGE'));
        return;
      }
      const end = buffer.indexOf('\n');
      if (end < 0) return;
      let body;
      try {
        body = JSON.parse(buffer.slice(0, end));
      } catch (error) {
        settle(bridgeError(`Python 桥响应不是合法 JSON：${error.message}`, 'ASTRBOT_BRIDGE_BAD_RESPONSE'));
        return;
      }
      if (body?.ok !== true) {
        settle(
          bridgeError(
            String(body?.error ?? 'Python 桥返回失败'),
            String(body?.code ?? 'ASTRBOT_BRIDGE_FAILED'),
          ),
        );
        return;
      }
      settle(null, body.data && typeof body.data === 'object' ? body.data : {});
    });
    socket.on('error', (error) => {
      settle(bridgeError(`Python 桥连接失败：${error?.code ?? error?.message ?? error}`, 'ASTRBOT_BRIDGE_CONNECT'));
    });
    socket.on('close', () => {
      if (!settled) settle(bridgeError('Python 桥在响应前关闭连接', 'ASTRBOT_BRIDGE_CLOSED'));
    });
  });
}

function normalizePort(port) {
  const value = Number(port);
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new Error(`Python 桥端口必须是 1-65535 的整数，当前值：${port}`);
  }
  return value;
}

/**
 * @param {object} options
 * @param {number|string} options.port Java 侧实际监听的端口
 * @param {string} [options.host] 只能是回环地址，默认 127.0.0.1
 * @param {string} options.token 与 Java 侧共享的一次性 token
 * @param {number} [options.timeoutMs] 单次 RPC 默认超时
 * @param {number} [options.pollIntervalMs] 状态轮询间隔
 * @param {Console|object} [options.logger]
 */
export function createPythonBridgeHost({
  port,
  host = '127.0.0.1',
  token,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  logger = console,
} = {}) {
  if (host !== '127.0.0.1' && host !== 'localhost') {
    throw new Error(`Python 桥只允许回环地址，收到：${host}`);
  }
  if (typeof token !== 'string' || token.length < MIN_TOKEN_LENGTH) {
    throw new Error(`Python 桥 token 至少 ${MIN_TOKEN_LENGTH} 位`);
  }
  const endpoint = { host: host === 'localhost' ? '127.0.0.1' : host, port: normalizePort(port), token };

  const state = { status: 'stopped', pid: null, startedAt: null, readyAt: null, lastError: '' };
  const logs = [];
  let closed = false;
  let pollTimer = null;
  let polling = false;
  let tick = 0;

  function warn(message) {
    logger?.warn?.(`[astrbot] ${message}`);
  }

  function applyStatus(data = {}) {
    const next = String(data.status ?? '');
    if (STATUSES.has(next)) state.status = next;
    if (data.pid !== undefined) state.pid = data.pid ?? null;
    if (data.startedAt !== undefined) state.startedAt = data.startedAt ?? null;
    if (data.readyAt !== undefined) state.readyAt = data.readyAt ?? null;
    if (data.lastError) state.lastError = String(data.lastError);
    if (state.status === 'running') {
      state.lastError = '';
      if (!state.readyAt) state.readyAt = Date.now();
    }
  }

  async function call(op, params = {}, ms = timeoutMs, signal = null) {
    if (closed) throw bridgeError('Python 桥客户端已关闭', 'ASTRBOT_BRIDGE_CLOSED');
    const data = await requestOnce(endpoint, op, params, ms, signal);
    // Python 侧把业务错误也放在 data 里（如启动参数不合法），这里统一升级成异常。
    if (data?.error) {
      throw bridgeError(String(data.error), String(data.code ?? 'ASTRBOT_BRIDGE_ERROR'));
    }
    return data ?? {};
  }

  function stopPolling() {
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = null;
  }

  function schedule(delay = pollIntervalMs) {
    if (closed || pollTimer) return;
    pollTimer = setTimeout(() => {
      pollTimer = null;
      void pollOnce();
    }, Math.max(50, Number(delay) || pollIntervalMs));
    pollTimer.unref?.();
  }

  async function refreshLogs() {
    try {
      const lines = await call('logs', { limit: 120 }, STATUS_TIMEOUT_MS);
      if (Array.isArray(lines)) logs.splice(0, logs.length, ...lines.slice(-MAX_LOGS));
    } catch {
      /* 日志失败不影响状态机：下一次轮询再试 */
    }
  }

  async function pollOnce() {
    if (closed) return;
    if (polling) {
      schedule();
      return;
    }
    polling = true;
    try {
      applyStatus(await call('status', {}, STATUS_TIMEOUT_MS));
      tick += 1;
      if (state.status === 'starting' || state.status === 'running') {
        if (tick % LOG_POLL_EVERY === 0) await refreshLogs();
      }
    } catch (error) {
      state.status = 'error';
      state.lastError = error?.message ?? String(error);
      warn(`状态轮询失败：${state.lastError}`);
    } finally {
      polling = false;
      schedule(state.status === 'starting' ? pollIntervalMs : pollIntervalMs * 2);
    }
  }

  return {
    /** 平台实现的是「进程内 Python」，不暴露 pid 之外的生命周期语义。 */
    kind: 'python-bridge',

    async start(options = {}) {
      if (closed) throw bridgeError('Python 桥客户端已关闭', 'ASTRBOT_BRIDGE_CLOSED');
      state.status = 'starting';
      state.lastError = '';
      state.startedAt = Date.now();
      state.readyAt = null;
      try {
        applyStatus(await call('start', options, START_TIMEOUT_MS));
      } catch (error) {
        state.status = 'error';
        state.lastError = error?.message ?? String(error);
        throw error instanceof AstrBotError
          ? error
          : bridgeError(state.lastError, 'ASTRBOT_BRIDGE_START_FAILED', error);
      }
      schedule(0);
      return { pid: state.pid };
    },

    async stop() {
      if (closed) return;
      try {
        await call('stop', {}, STOP_TIMEOUT_MS);
      } catch (error) {
        warn(`停止失败：${error?.message ?? error}`);
      } finally {
        stopPolling();
        state.status = 'stopped';
        state.pid = null;
        state.readyAt = null;
      }
    },

    status() {
      return { ...state };
    },

    /** 同步读取最近一次轮询的日志快照（pythonHost 契约要求同步返回）。 */
    logs(limit = 120) {
      const size = Math.max(1, Number(limit) || 120);
      return logs.slice(-size);
    },

    async chat({ text = '', username, sessionId = '', timeoutMs: chatTimeoutMs, signal = null } = {}) {
      if (state.status !== 'running') {
        throw bridgeError(state.lastError || 'AstrBot 尚未就绪', 'ASTRBOT_UNAVAILABLE');
      }
      const wait = Math.max(timeoutMs, Number(chatTimeoutMs) || 120000) + 5000;
      const reply = await call(
        'chat',
        {
          text: String(text ?? ''),
          username,
          sessionId,
          timeoutMs: Number(chatTimeoutMs) || 120000,
        },
        wait,
        signal,
      );
      return { text: String(reply?.text ?? ''), sessionId: String(reply?.sessionId ?? sessionId ?? '') };
    },

    async close() {
      closed = true;
      stopPolling();
    },
  };
}

export default createPythonBridgeHost;
