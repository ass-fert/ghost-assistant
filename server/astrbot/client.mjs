/**
 * AstrBot HTTP 客户端：Dashboard 登录、创建 OpenAPI Key、SSE 对话。
 *
 * 只依赖标准 fetch，方便用本地假服务器做单元测试。
 * 协议依据 AstrBot v4.18+ 的 OpenAPI（/api/v1/chat，SSE）。
 */

export class AstrBotError extends Error {
  constructor(message, { status = 0, code = 'ASTRBOT_ERROR', cause = null } = {}) {
    super(message);
    this.name = 'AstrBotError';
    this.status = status;
    this.code = code;
    this.cause = cause;
  }
}

function trimBase(baseUrl) {
  return String(baseUrl ?? '').replace(/\/+$/, '');
}

function errorFromPayload(payload, status) {
  const message = payload?.message ?? payload?.error?.message ?? `AstrBot 返回 HTTP ${status}`;
  return new AstrBotError(String(message), { status, code: status === 401 ? 'ASTRBOT_AUTH' : 'ASTRBOT_HTTP' });
}

/**
 * 发起 JSON 请求；AstrBot 统一返回 { status, message, data }。
 */
async function jsonRequest(baseUrl, path, options = {}) {
  const {
    method = 'GET',
    token = '',
    body,
    timeoutMs = 20000,
    signal = null,
  } = options;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('请求超时')), Math.max(1000, timeoutMs));
  timer.unref?.();
  const onAbort = () => controller.abort(new Error('请求已取消'));
  signal?.addEventListener?.('abort', onAbort, { once: true });

  try {
    const headers = { accept: 'application/json' };
    if (token) headers.authorization = `Bearer ${token}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const response = await fetch(`${trimBase(baseUrl)}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await response.text();
    let payload = null;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      payload = null;
    }
    if (!response.ok) throw errorFromPayload(payload, response.status);
    if (payload && payload.status === 'error') throw errorFromPayload(payload, response.status);
    return payload?.data ?? payload;
  } catch (error) {
    if (error instanceof AstrBotError) throw error;
    if (error?.name === 'AbortError' || controller.signal.aborted) {
      throw new AstrBotError('请求 AstrBot 超时或已取消', { code: 'ASTRBOT_TIMEOUT', cause: error });
    }
    throw new AstrBotError(`无法连接 AstrBot：${error.message}`, { code: 'ASTRBOT_UNREACHABLE', cause: error });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.('abort', onAbort);
  }
}

/** 去掉 ANSI 与首尾空白，限制单段文本长度。 */
function cleanText(value) {
  return String(value ?? '').replace(/\u001b\[[0-9;]*m/g, '').trim();
}

/**
 * AstrBot 在“没有可用对话模型”时会把错误当普通消息返回；
 * 这里识别这类文本，让上层回退本地 Agent，而不是把报错念给用户。
 */
export function isProviderMissingReply(text) {
  return /未找到任何(可用的)?对话模型|请先在 WebUI 中配置|No (available )?(chat )?model|All available chat models are unavailable|LLM 响应错误/i.test(
    String(text ?? ''),
  );
}

/** 从 run_snapshot / message parts 里提取文本（用于兜底）。 */
export function extractContentText(content) {
  if (!content) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part?.type === 'plain' || part?.type === 'text') return String(part.text ?? '');
        return '';
      })
      .join('');
  }
  return '';
}

/**
 * 解析一条 SSE data 负载，维护聚合状态（导出以便单测）。
 * AstrBot 流式：多条 plain（增量）→ complete（完整文本）→ end。
 */
export function reduceChatEvent(state, payload) {
  if (!payload || typeof payload !== 'object') return state;
  const type = String(payload.type ?? '');
  if (type === 'error') {
    state.error = String(payload.data ?? payload.message ?? 'AstrBot 对话失败');
    return state;
  }
  if (type === 'plain') {
    const text = typeof payload.data === 'string' ? payload.data : extractContentText(payload.data);
    if (text) {
      if (payload.streaming === false) state.finalText = text;
      else state.streamText += text;
    }
    return state;
  }
  if (type === 'complete') {
    const text = typeof payload.data === 'string' ? payload.data : extractContentText(payload.data);
    if (text) state.completeText = text;
    return state;
  }
  if (type === 'run_snapshot' && payload.data) {
    const snapshot = payload.data;
    const text = extractContentText(snapshot.content);
    if (text) state.snapshotText = text;
    if (snapshot.session_id) state.sessionId = String(snapshot.session_id);
    return state;
  }
  if (type === 'session_id' && payload.session_id) {
    state.sessionId = String(payload.session_id);
  }
  return state;
}

/**
 * 读取 SSE 流；每收到一个事件回调一次。
 * @param {Response} response
 * @param {(payload: object) => void} onEvent
 */
export async function readSse(response, onEvent) {
  if (!response.body) throw new AstrBotError('AstrBot 未返回流式响应');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
      let index = buffer.indexOf('\n\n');
      while (index >= 0) {
        const rawEvent = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        const dataLines = rawEvent
          .split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart());
        if (dataLines.length) {
          const text = dataLines.join('\n');
          if (text && text !== '[DONE]') {
            try {
              onEvent(JSON.parse(text));
            } catch {
              /* 非 JSON 心跳/调试行，忽略 */
            }
          }
        }
        index = buffer.indexOf('\n\n');
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* 已释放 */
    }
  }
}

/**
 * @param {object} options
 * @param {string} options.baseUrl
 * @param {(message: string) => void} [options.onLog]
 */
export function createAstrBotClient({ baseUrl, onLog = null } = {}) {
  if (!baseUrl) throw new Error('createAstrBotClient 需要 baseUrl');
  const base = trimBase(baseUrl);

  const request = (path, options) => jsonRequest(base, path, options);

  return {
    baseUrl: base,

    /** Dashboard 是否已可访问（无需鉴权）。 */
    async probe({ timeoutMs = 5000 } = {}) {
      const data = await request('/api/auth/setup-status', { timeoutMs });
      return data ?? {};
    },

    /** 用 Dashboard 账号密码换取 JWT；local 模式由本进程托管密码。 */
    async login({ username, password, timeoutMs = 15000 }) {
      const data = await request('/api/auth/login', {
        method: 'POST',
        token: '',
        body: { username, password },
        timeoutMs,
      });
      const token = data?.token ?? data?.access_token ?? '';
      if (!token) throw new AstrBotError('AstrBot 登录成功但未返回 token');
      return { token, username: data?.username ?? username };
    },

    /** 创建 OpenAPI Key；需要 Dashboard JWT。 */
    async createApiKey({ jwt, name = 'ghost-embedded', scopes = ['chat', 'config'], timeoutMs = 15000 }) {
      const data = await request('/api/v1/api-keys', {
        method: 'POST',
        token: jwt,
        body: { name, scopes },
        timeoutMs,
      });
      const apiKey = data?.api_key ?? data?.key ?? '';
      if (!apiKey) throw new AstrBotError('AstrBot 未返回 API Key');
      return apiKey;
    },

    /** 修改 Dashboard 密码（需要 JWT）；用于把本进程保存的密码与 AstrBot 对齐。 */
    async changePassword({ jwt, password, timeoutMs = 15000 }) {
      await request('/api/auth/account', {
        method: 'PATCH',
        token: jwt,
        body: { password },
        timeoutMs,
      });
      return true;
    },

    /** 校验 API Key 是否可用（拉取当前用户的会话列表）。 */
    async verifyApiKey({ apiKey, username, timeoutMs = 10000 }) {
      await request(`/api/v1/chat/sessions?username=${encodeURIComponent(username)}&page=1&page_size=1`, {
        token: apiKey,
        timeoutMs,
      });
      return true;
    },

    /**
     * 发送一轮对话，返回聚合后的文本。
     * @param {object} options
     * @param {string} options.text
     * @param {string} options.apiKey
     * @param {string} options.username
     * @param {string} [options.sessionId]
     * @param {number} [options.timeoutMs]
     */
    async chat({ text, apiKey, username, sessionId, timeoutMs = 120000, signal = null }) {
      if (!apiKey) throw new AstrBotError('尚未配置 AstrBot API Key', { code: 'ASTRBOT_NO_KEY' });
      const controller = new AbortController();
      const timer = setTimeout(
        () => controller.abort(new Error('对话超时')),
        Math.max(5000, timeoutMs),
      );
      timer.unref?.();
      const onAbort = () => controller.abort(new Error('对话已取消'));
      signal?.addEventListener?.('abort', onAbort, { once: true });

      try {
        const body = {
          username,
          message: [{ type: 'plain', text: String(text ?? '') }],
          enable_streaming: true,
        };
        if (sessionId) body.session_id = sessionId;
        const response = await fetch(`${base}/api/v1/chat`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${apiKey}`,
            'content-type': 'application/json',
            accept: 'text/event-stream',
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        });

        const contentType = String(response.headers.get('content-type') ?? '');
        if (!response.ok || contentType.includes('application/json')) {
          const raw = await response.text();
          let payload = null;
          try {
            payload = JSON.parse(raw);
          } catch {
            /* 保留原文 */
          }
          throw errorFromPayload(payload ?? { message: raw.slice(0, 300) }, response.status);
        }

        const state = {
          streamText: '',
          finalText: '',
          completeText: '',
          snapshotText: '',
          sessionId: sessionId ?? '',
          error: '',
        };
        await readSse(response, (payload) => {
          reduceChatEvent(state, payload);
          const type = payload?.type;
          if (type === 'complete' || type === 'end') onLog?.(`[astrbot] 对话${type === 'end' ? '结束' : '完成'}`);
        });
        if (state.error) throw new AstrBotError(state.error, { code: 'ASTRBOT_CHAT_FAILED' });
        const answer = cleanText(state.completeText || state.finalText || state.snapshotText || state.streamText);
        if (!answer) throw new AstrBotError('AstrBot 返回了空回复', { code: 'ASTRBOT_EMPTY' });
        return { text: answer, sessionId: state.sessionId || sessionId || '' };
      } catch (error) {
        if (error instanceof AstrBotError) throw error;
        if (controller.signal.aborted) {
          throw new AstrBotError('AstrBot 对话超时或已取消', { code: 'ASTRBOT_TIMEOUT', cause: error });
        }
        throw new AstrBotError(`AstrBot 对话失败：${error.message}`, { code: 'ASTRBOT_UNREACHABLE', cause: error });
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener?.('abort', onAbort);
      }
    },
  };
}

export default createAstrBotClient;
