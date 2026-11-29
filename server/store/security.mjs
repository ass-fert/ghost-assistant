/** 密码哈希与敏感配置脱敏。 */
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;

/** scrypt 哈希，格式：scrypt$N$r$p$saltB64$hashB64。 */
export function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = scryptSync(String(password ?? ''), salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: 64 * 1024 * 1024,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

/** 校验密码；任何异常都视为不匹配。 */
export function verifyPassword(password, stored) {
  try {
    const parts = String(stored ?? '').split('$');
    if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
    const [, n, r, p, saltB64, hashB64] = parts;
    const expected = Buffer.from(hashB64, 'base64');
    if (!expected.length) return false;
    const actual = scryptSync(String(password ?? ''), Buffer.from(saltB64, 'base64'), expected.length, {
      N: Number(n),
      r: Number(r),
      p: Number(p),
      maxmem: 64 * 1024 * 1024,
    });
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

const SENSITIVE_RE =
  /(password|passwd|secret|token|api[_-]?key|apikey|private[_-]?key|credential|authorization|cookie|pem)/i;

export function isSensitiveKey(key) {
  return SENSITIVE_RE.test(String(key ?? ''));
}

/** 敏感配置一律脱敏，不回传真实值；对象/数组递归处理嵌套密钥。 */
export function maskConfigValue(key, value, depth = 0) {
  if (isSensitiveKey(key)) return value === undefined || value === null || value === '' ? value : '******';
  if (depth < 4 && value && typeof value === 'object') {
    if (Array.isArray(value)) return value.map((item) => maskConfigValue('', item, depth + 1));
    const out = {};
    for (const [childKey, childValue] of Object.entries(value)) {
      out[childKey] = maskConfigValue(childKey, childValue, depth + 1);
    }
    return out;
  }
  return value;
}

export function maskConfigObject(config) {
  const out = {};
  for (const [key, value] of Object.entries(config ?? {})) out[key] = maskConfigValue(key, value);
  return out;
}
