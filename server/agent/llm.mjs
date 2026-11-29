/** OpenAI 兼容 LLM 客户端：配置读取、URL 规范化、一次性补全（含超时）。 */

export const LLM_CONNECT_TIMEOUT_MS = 3000;
export const LLM_TOTAL_TIMEOUT_MS = 15000;
export const LLM_DEFAULT_MODEL = 'gpt-4o-mini';

/** 持久化 key：与 admin 的通用配置共用 store，但只允许这里的代码写入。 */
export const LLM_CONFIG_KEYS = Object.freeze({
  baseUrl: 'llm.base_url',
  apiKey: 'llm.api_key',
  model: 'llm.model',
});

/** 平板写入的配置（store）；没有接口地址时视为未配置。 */
export function readStoredLlm(store) {
  const baseUrl = String(store?.getConfig?.(LLM_CONFIG_KEYS.baseUrl, '') ?? '').trim();
  if (!baseUrl) return null;
  return {
    baseUrl,
    apiKey: String(store?.getConfig?.(LLM_CONFIG_KEYS.apiKey, '') ?? '').trim(),
    model: String(store?.getConfig?.(LLM_CONFIG_KEYS.model, '') ?? '').trim() || LLM_DEFAULT_MODEL,
  };
}

/** 校验并归一化平板提交的配置；非法值抛出中文错误。 */
export function normalizeLlmPatch(patch = {}) {
  const baseUrl = String(patch.baseUrl ?? '').trim().replace(/\/+$/, '');
  if (!baseUrl) throw new Error('接口地址不能为空');
  let parsed;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new Error('接口地址不是合法 URL');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('接口地址只支持 http/https');
  const model = String(patch.model ?? '').trim() || LLM_DEFAULT_MODEL;
  if (model.length > 128) throw new Error('模型名过长');
  const rawKey = patch.apiKey === undefined || patch.apiKey === null ? '' : String(patch.apiKey).trim();
  if (rawKey.length > 512) throw new Error('API Key 过长');
  return { baseUrl, model, apiKey: rawKey };
}

/** 对外只暴露尾号：任何响应、日志、导出都不能带出明文密钥。 */
export function maskLlmStatus(llm, { source = 'none' } = {}) {
  if (!llm?.baseUrl) {
    return { configured: false, source: 'none', baseUrl: '', model: '', hasKey: false, keyTail: '', maskedKey: '' };
  }
  const apiKey = String(llm.apiKey ?? '');
  return {
    configured: true,
    source,
    baseUrl: llm.baseUrl,
    model: llm.model || LLM_DEFAULT_MODEL,
    hasKey: Boolean(apiKey),
    keyTail: apiKey ? apiKey.slice(-4) : '',
    maskedKey: apiKey ? `••••${apiKey.slice(-4)}` : '',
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
    const body = {
      model: llm.model,
      messages,
      temperature: 0.4,
    };
    // 测试连接等场景不传工具：部分兼容实现会拒绝空的 tools
    if (Array.isArray(tools) && tools.length) {
      body.tools = tools;
      body.tool_choice = 'auto';
    }
    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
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
