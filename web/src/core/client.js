import { parseMessage } from './protocol.js';

/**
 * AstrBot WebSocket 客户端（Android 侧对应 :app-shell 的 WsClient）。
 * - 断线指数退避重连，心跳保活
 * - 上行队列有界，断线期间丢弃最旧的非关键事件
 * - 只做协议传输，不承载业务逻辑
 */
const DEFAULT_TIMING = Object.freeze({
  connectTimeoutMs: 8000,
  heartbeatMs: 20000,
  watchdogMs: 45000,
  reconnectBaseMs: 1000,
  reconnectMaxMs: 10000,
});

/** 只接受正数；跨字段关系（上限 ≥ 起点、超时 ≥ 心跳）在这里兜底。 */
function normalizeTiming(input = {}) {
  const source = input && typeof input === 'object' ? input : {};
  const out = {};
  for (const [key, fallback] of Object.entries(DEFAULT_TIMING)) {
    const numeric = Number(source[key]);
    out[key] = Number.isFinite(numeric) && numeric > 0 ? numeric : fallback;
  }
  if (out.reconnectMaxMs < out.reconnectBaseMs) out.reconnectMaxMs = out.reconnectBaseMs;
  if (out.watchdogMs < out.heartbeatMs) out.watchdogMs = out.heartbeatMs;
  return out;
}

export class BridgeClient {
  constructor({ getUrl, onStatus, onEvent, onLog, timing = {} }) {
    this.getUrl = getUrl;
    this.onStatus = onStatus ?? (() => {});
    this.onEvent = onEvent ?? (() => {});
    this.onLog = onLog ?? (() => {});
    this.timing = { ...DEFAULT_TIMING, ...normalizeTiming(timing) };

    this.socket = null;
    this.status = 'idle';
    this.attempts = 0;
    this.queue = [];
    this.heartbeatTimer = null;
    this.watchdogTimer = null;
    this.reconnectTimer = null;
    this.lastMessageAt = 0;
    this.stopped = true;
  }

  start() {
    this.stopped = false;
    this.#connect();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.reconnectTimer);
    this.#teardown();
    this.#setStatus('offline');
  }

  reconnectNow() {
    this.attempts = 0;
    clearTimeout(this.reconnectTimer);
    this.#teardown();
    if (!this.stopped) this.#connect();
  }

  /** 运行时调整重连/心跳参数；心跳在跑时立即按新周期重启，无需重新连接。 */
  configure(timing = {}) {
    this.timing = { ...this.timing, ...normalizeTiming({ ...this.timing, ...timing }) };
    if (this.heartbeatTimer) this.#startHeartbeat();
    return this.timing;
  }

  send(event, { key = false } = {}) {
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify(event));
      return true;
    }
    if (key) {
      this.queue.push(event);
      if (this.queue.length > 50) this.queue.shift();
    }
    return false;
  }

  #connect() {
    if (this.stopped) return;
    this.#setStatus('connecting');
    const url = this.getUrl();

    let socket;
    try {
      socket = new WebSocket(url);
    } catch (error) {
      this.onLog(`连接地址无效：${error.message}`);
      this.#scheduleReconnect();
      return;
    }
    this.socket = socket;

    const connectTimeout = setTimeout(() => {
      if (socket.readyState !== WebSocket.OPEN) {
        this.onLog('连接超时');
        socket.close();
      }
    }, this.timing.connectTimeoutMs);

    socket.addEventListener('open', () => {
      clearTimeout(connectTimeout);
      this.attempts = 0;
      this.lastMessageAt = Date.now();
      this.#setStatus('online');
      this.onLog('已连接 AstrBot');
      this.#startHeartbeat();
      while (this.queue.length) {
        const event = this.queue.shift();
        this.send(event);
      }
    });

    socket.addEventListener('message', (event) => {
      this.lastMessageAt = Date.now();
      const data = parseMessage(event.data);
      if (!data) return;
      if (data.type === 'pong') return;
      this.onEvent(data);
    });

    socket.addEventListener('close', () => {
      clearTimeout(connectTimeout);
      this.#stopHeartbeat();
      if (this.socket === socket) this.socket = null;
      if (socket.__closedByUs) return;
      if (this.stopped) return;
      this.#setStatus('offline');
      this.#scheduleReconnect();
    });

    socket.addEventListener('error', () => {
      // close 事件会接手重连
    });
  }

  #startHeartbeat() {
    this.#stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      this.send({ type: 'ping', ts: Date.now() });
    }, this.timing.heartbeatMs);

    this.watchdogTimer = setInterval(() => {
      if (Date.now() - this.lastMessageAt > this.timing.watchdogMs) {
        this.onLog('心跳超时，准备重连');
        this.socket?.close();
      }
    }, Math.min(5000, Math.max(1000, this.timing.heartbeatMs / 2)));
  }

  #stopHeartbeat() {
    clearInterval(this.heartbeatTimer);
    clearInterval(this.watchdogTimer);
  }

  #scheduleReconnect() {
    const delay = Math.min(
      this.timing.reconnectMaxMs,
      this.timing.reconnectBaseMs * 2 ** Math.min(this.attempts, 3),
    );
    this.attempts += 1;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => this.#connect(), delay + Math.random() * 400);
  }

  #teardown() {
    this.#stopHeartbeat();
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      socket.__closedByUs = true;
      try {
        socket.close();
      } catch {
        /* noop */
      }
    }
  }

  #setStatus(status) {
    if (this.status === status) return;
    this.status = status;
    this.onStatus(status);
  }
}
