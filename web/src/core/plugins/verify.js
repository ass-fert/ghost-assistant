/**
 * 插件签名与信任等级（对应指南第十七步骤）。
 * manifest.json 的签名对象是「去掉 signature 字段后的规范化 JSON」，
 * 使用 ECDSA P-256 + SHA-256，签名值为 base64。
 */

const encoder = new TextEncoder();

export async function sha256Hex(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** 键排序、无空白的 JSON，保证不同实现签名一致。 */
export function canonicalize(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalize(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function stripSignature(manifest) {
  const { signature: _signature, ...rest } = manifest;
  return rest;
}

function pemToDer(pem) {
  const body = String(pem).replace(/-----BEGIN [^-]+-----/g, '').replace(/-----END [^-]+-----/g, '').replace(/\s+/g, '');
  const binary = atob(body);
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

const keyCache = new Map();

export async function importPublicKey(pem) {
  if (keyCache.has(pem)) return keyCache.get(pem);
  const key = await crypto.subtle.importKey(
    'spki',
    pemToDer(pem),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['verify'],
  );
  keyCache.set(pem, key);
  return key;
}

export async function verifyManifestSignature(manifest, pem) {
  if (!manifest.signature) return false;
  try {
    const key = await importPublicKey(pem);
    const data = encoder.encode(canonicalize(stripSignature(manifest)));
    const signature = Uint8Array.from(atob(manifest.signature), (c) => c.charCodeAt(0));
    return await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, signature, data);
  } catch {
    return false;
  }
}

/**
 * @returns {Promise<{trust:'official'|'self_signed'|'unsigned', verified:boolean, reason:string, keyId?:string}>}
 */
export async function evaluateTrust(manifest, trustKeys = {}, { devmode = false } = {}) {
  if (!manifest.signature) {
    return {
      trust: 'unsigned',
      verified: false,
      reason: devmode ? '未签名（开发者模式允许安装）' : '未签名，需开启开发者模式',
    };
  }
  const keyId = manifest.keyId;
  const key = keyId ? trustKeys[keyId] : null;
  if (!key) {
    if (devmode) {
      return { trust: 'self_signed', verified: false, reason: `签名密钥 ${keyId ?? '未知'} 未导入，开发者模式放行`, keyId };
    }
    return { trust: 'unsigned', verified: false, reason: `签名密钥 ${keyId ?? '未知'} 未导入`, keyId };
  }
  const valid = await verifyManifestSignature(manifest, key.pem);
  if (!valid) {
    // 签名无效必须硬失败：不能被降级成 self_signed 继续安装。
    return { trust: 'unsigned', verified: false, reason: '签名校验失败，按未签名插件处理', keyId };
  }
  return {
    trust: key.official ? 'official' : 'self_signed',
    verified: true,
    reason: key.official ? '官方签名有效' : '自签名有效',
    keyId,
  };
}

/** Node/OpenSSL 的 ECDSA 签名是 DER 编码，WebCrypto 需要 r||s 的定长 64 字节。 */
export function derSignatureToP1363(base64) {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  let index = 0;
  if (bytes[index++] !== 0x30) throw new Error('签名不是 DER 编码');
  let length = bytes[index++];
  if (length & 0x80) {
    const count = length & 0x7f;
    length = 0;
    for (let i = 0; i < count; i += 1) length = (length << 8) | bytes[index++];
  }
  if (bytes[index++] !== 0x02) throw new Error('签名 r 段缺失');
  const rLength = bytes[index++];
  let r = bytes.slice(index, index + rLength);
  index += rLength;
  if (bytes[index++] !== 0x02) throw new Error('签名 s 段缺失');
  const sLength = bytes[index++];
  let s = bytes.slice(index, index + sLength);
  const trim = (part) => {
    let start = 0;
    while (start < part.length - 32 && part[start] === 0) start += 1;
    const out = new Uint8Array(32);
    out.set(part.slice(start), 32 - Math.min(32, part.length - start));
    return out;
  };
  r = trim(r);
  s = trim(s);
  const result = new Uint8Array(64);
  result.set(r, 0);
  result.set(s, 32);
  return result;
}

/** 校验「原始字节 + DER/base64 签名」，用于市场清单签名（服务端签的是 manifest 原始字节）。 */
export async function verifyRawSignature(bytes, signatureBase64, pem) {
  try {
    const key = await importPublicKey(pem);
    const signature = derSignatureToP1363(signatureBase64);
    return await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, signature, bytes);
  } catch {
    return false;
  }
}

/** 校验包内每个文件与 manifest.files 中声明的 SHA-256 一致（可选字段）。 */
export async function verifyFileDigests(manifest, entries) {
  const files = manifest.files;
  if (!files || typeof files !== 'object') return { ok: true };
  for (const [name, expected] of Object.entries(files)) {
    const data = entries.get(name);
    if (!data) return { ok: false, reason: `缺少文件 ${name}` };
    const actual = await sha256Hex(data);
    if (actual !== expected) return { ok: false, reason: `文件校验失败 ${name}` };
  }
  return { ok: true };
}

/**
 * 已签名插件必须用 manifest.files 覆盖包内所有文件（manifest 自身除外）。
 * 否则签名只覆盖清单、不覆盖可执行代码，等于没有校验代码来源。
 *
 * @param {object} manifest
 * @param {Map<string, Uint8Array>} entries
 */
export function assertManifestCoverage(manifest, entries) {
  const files = manifest.files;
  if (!files || typeof files !== 'object' || Array.isArray(files) || !Object.keys(files).length) {
    throw new Error('已签名插件必须在 manifest.files 中声明全部文件摘要');
  }
  for (const name of entries.keys()) {
    if (name === 'manifest.json' || name === 'plugin.json') continue;
    if (!Object.hasOwn(files, name)) {
      throw new Error(`manifest.files 未覆盖 ${name}，拒绝安装`);
    }
  }
}
