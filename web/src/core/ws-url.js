/**
 * 连接地址与令牌的拆分/组装（纯函数）。
 *
 * 历史上前端把 `?token=` 直接拼进 wsUrl 并写入 localStorage，等于令牌明文落盘。
 * v0.5 起拆成「服务器地址 + 访问令牌」两个字段：地址可展示，令牌只显示尾号。
 */

/** 地址 + 令牌 → 实际连接的 URL；令牌为空时原样返回地址。 */
export function buildWsUrl({ wsUrl = '', wsToken = '' } = {}) {
  const address = String(wsUrl ?? '').trim();
  if (!address) return '';
  const token = String(wsToken ?? '').trim();
  if (!token) return address;
  try {
    const url = new URL(address);
    url.searchParams.set('token', token);
    return url.toString();
  } catch {
    return address;
  }
}

/** 旧格式 URL → { wsUrl, wsToken }；无法解析时保留原值。 */
export function splitWsUrl(raw) {
  const value = String(raw ?? '').trim();
  if (!value) return { wsUrl: '', wsToken: '' };
  try {
    const url = new URL(value);
    const token = url.searchParams.get('token') ?? '';
    if (!token) return { wsUrl: value, wsToken: '' };
    url.searchParams.delete('token');
    const query = url.searchParams.toString();
    return { wsUrl: `${url.origin}${url.pathname}${query ? `?${query}` : ''}`, wsToken: token };
  } catch {
    return { wsUrl: value, wsToken: '' };
  }
}

/** 令牌掩码：只保留末 4 位；空令牌给出可读占位。 */
export function maskToken(token) {
  const value = String(token ?? '');
  if (!value) return '未设置';
  if (value.length <= 4) return '••••';
  return `••••${value.slice(-4)}`;
}
