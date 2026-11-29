/**
 * 设备配对（客户端）：用 6 位配对码换一张只属于这台平板的令牌。
 *
 * 走 HTTP 而不是 WS：配对发生在「还没有可用令牌」之前，必须有一条不带令牌的入口；
 * 服务端只接受 POST /api/pair，并对同一 IP 限流。
 * 本模块不碰设置/存储：换到的令牌由调用方（actions）写回设置并重连。
 */

/** ws://host:port/ws → http://host:port；wss → https。 */
export function httpBaseOf(wsUrl) {
  const url = new URL(String(wsUrl ?? ''));
  if (url.protocol !== 'ws:' && url.protocol !== 'wss:') throw new Error('服务器地址需为 ws:// 或 wss://');
  const protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
  return `${protocol}//${url.host}`;
}

/**
 * @param {object} options
 * @param {string} options.wsUrl 已保存的服务器地址
 * @param {string} options.code 6 位配对码
 * @param {string} [options.name] 这台平板的名字
 * @param {Function} [options.fetchImpl] 测试注入
 * @returns {Promise<{ token: string, device: { id: string, name: string } }>}
 */
export async function pairWithCode({
  wsUrl,
  code,
  name = '平板',
  fetchImpl = globalThis.fetch,
  timeoutMs = 10000,
} = {}) {
  const value = String(code ?? '').trim();
  if (!/^\d{6}$/.test(value)) throw new Error('配对码是 6 位数字');
  const base = httpBaseOf(wsUrl);
  const response = await fetchImpl(`${base}/api/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code: value, name: String(name ?? '平板').slice(0, 40) }),
    signal: AbortSignal.timeout?.(timeoutMs),
  });
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (!response.ok || !body?.token) {
    throw new Error(body?.error?.message ?? `配对失败（HTTP ${response.status}）`);
  }
  return { token: String(body.token), device: body.device ?? { id: '', name } };
}

export default pairWithCode;
