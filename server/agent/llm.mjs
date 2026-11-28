/** OpenAI 兼容 LLM 客户端：配置读取、URL 规范化、一次性补全（含超时）。 */

export const LLM_CONNECT_TIMEOUT_MS = 3000;
export const LLM_TOTAL_TIMEOUT_MS = 15000;

export function readLlmConfig() {
  if (String(process.env.LLM_DISABLED ?? '') === '1') return null;
  const baseUrl = String(process.env.LLM_BASE_URL ?? '').trim();
  if (!baseUrl) return null;
  return {
    baseUrl,
    apiKey: String(process.env.LLM_API_KEY ?? '').trim(),
    model: String(process.env.LLM_MODEL ?? 'gpt-4o-mini').trim() || 'gpt-4o-mini',
  };
}

export function normalizeBaseUrl(base) {
  const value = String(base ?? '').trim().replace(/\/+$/, '');
  if (!value) return '';
  return value.endsWith('/chat/completions') ? value : `${value}/chat/completions`;
}

/** 调用 /chat/completions；连接 3s、总 15s 超时。 */
export async function chatCompletion(llm, messages, tools) {
  const url = normalizeBaseUrl(llm.baseUrl);
  const controller = new AbortController();
  let totalTimer = null;
  let connectTimer = null;
  try {
    totalTimer = setTimeout(() => controller.abort(new Error('LLM 总超时')), LLM_TOTAL_TIMEOUT_MS);
    connectTimer = setTimeout(() => controller.abort(new Error('LLM 连接超时')), LLM_CONNECT_TIMEOUT_MS);
    const headers = { 'content-type': 'application/json' };
    if (llm.apiKey) headers.authorization = `Bearer ${llm.apiKey}`;
    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: llm.model,
        messages,
        tools,
        tool_choice: 'auto',
        temperature: 0.4,
      }),
      signal: controller.signal,
    });
    clearTimeout(connectTimer);
    connectTimer = null;
    const raw = await response.text();
    if (!response.ok) throw new Error(`LLM HTTP ${response.status}：${raw.slice(0, 200)}`);
    try {
      return JSON.parse(raw);
    } catch {
      throw new Error('LLM 返回不是合法 JSON');
    }
  } finally {
    if (totalTimer) clearTimeout(totalTimer);
    if (connectTimer) clearTimeout(connectTimer);
  }
}
