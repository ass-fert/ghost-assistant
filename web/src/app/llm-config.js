/**
 * 模型服务配置客户端（平板侧）。
 *
 * 三条消息：llm_status / llm_config / llm_test，都经桥转发到服务端 Agent。
 * 这里只缓存「掩码后的状态」，密钥明文既不落 localStorage，也不进入 UI 状态。
 */
const DEFAULT_TIMEOUT_MS = 8000;
const TEST_TIMEOUT_MS = 25000;

export function createLlmConfig({ client, timeoutMs = DEFAULT_TIMEOUT_MS, testTimeoutMs = TEST_TIMEOUT_MS } = {}) {
  let cached = null;
  const pending = new Map();
  const listeners = new Set();
  let seq = 0;

  const notify = () => {
    for (const listener of listeners) {
      try {
        listener(cached);
      } catch (error) {
        console.warn('[llm] 监听器失败', error?.message ?? error);
      }
    }
  };

  function setCached(state) {
    cached = state;
    notify();
    return state;
  }

  function request(type, payload, timeout) {
    return new Promise((resolve, reject) => {
      const requestId = `llm_${++seq}_${Date.now().toString(36)}`;
      const timer = setTimeout(() => {
        pending.delete(requestId);
        reject(new Error('服务端响应超时'));
      }, timeout);
      pending.set(requestId, { resolve, reject, timer });
      const sent = client?.send?.({ type, requestId, ...payload });
      if (sent === false) {
        clearTimeout(timer);
        pending.delete(requestId);
        reject(new Error('尚未连接服务端'));
      }
    });
  }

  function settle(requestId, message) {
    const item = pending.get(requestId);
    if (!item) return false;
    pending.delete(requestId);
    clearTimeout(item.timer);
    if (message.ok === false) item.reject(new Error(message.error?.message ?? '服务端处理失败'));
    else item.resolve(message.data ?? null);
    return true;
  }

  return {
    getCached() {
      return cached;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** 下行分发入口：只认 llm_* 且 requestId 匹配的消息。 */
    handle(message) {
      if (!String(message?.type ?? '').startsWith('llm_')) return false;
      return settle(String(message.requestId ?? ''), message);
    },
    async refresh() {
      return setCached(await request('llm_status', {}, timeoutMs));
    },
    async save(patch) {
      return setCached(await request('llm_config', patch, timeoutMs));
    },
    async test() {
      return request('llm_test', {}, testTimeoutMs);
    },
  };
}
