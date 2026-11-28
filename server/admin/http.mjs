/** 后台 HTTP 基础件：响应、请求体、Cookie/Basic、multipart、ZIP 校验。 */
import { timingSafeEqual } from 'node:crypto';

export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
export const MAX_JSON_BYTES = 20 * 1024 * 1024;

export const now = () => Date.now();

export const clampLimit = (value, def = 50, max = 200) => {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return def;
  return Math.min(max, Math.max(1, Math.trunc(n)));
};

export const clampOffset = (value) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
};

export function sendJson(res, status, body, extraHeaders = {}) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'x-frame-options': 'DENY',
    ...extraHeaders,
  });
  res.end(text);
}

export const fail = (res, status, code, message, extraHeaders = {}) =>
  sendJson(res, status, { error: { code, message } }, extraHeaders);

export function html(res, body) {
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'x-frame-options': 'DENY',
    'content-security-policy':
      "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  });
  res.end(body);
}

export function readBody(req, limit) {
  return new Promise((resolvePromise, rejectPromise) => {
    const chunks = [];
    let size = 0;
    let done = false;
    req.on('data', (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > limit) {
        done = true;
        const error = new Error('请求体超过大小限制');
        error.status = 413;
        rejectPromise(error);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      resolvePromise(Buffer.concat(chunks));
    });
    req.on('error', (error) => {
      if (done) return;
      done = true;
      rejectPromise(error);
    });
  });
}

export async function readJson(req, limit = MAX_JSON_BYTES) {
  const buffer = await readBody(req, limit);
  if (!buffer.length) return {};
  try {
    return JSON.parse(buffer.toString('utf8'));
  } catch {
    const error = new Error('请求体不是合法 JSON');
    error.status = 400;
    throw error;
  }
}

export function safeEqual(a, b) {
  const left = Buffer.from(String(a ?? ''));
  const right = Buffer.from(String(b ?? ''));
  return left.length === right.length && timingSafeEqual(left, right);
}

export function getIp(req) {
  const raw = req.socket?.remoteAddress ?? 'unknown';
  return raw.replace(/^::ffff:/, '');
}

export function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie ?? '';
  for (const part of raw.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (key) {
      try {
        out[key] = decodeURIComponent(value);
      } catch {
        out[key] = value;
      }
    }
  }
  return out;
}

export function parseBasic(req) {
  const auth = String(req.headers.authorization ?? '');
  if (!auth.startsWith('Basic ')) return null;
  try {
    const decoded = Buffer.from(auth.slice(6), 'base64').toString('utf8');
    const index = decoded.indexOf(':');
    if (index < 0) return null;
    return { username: decoded.slice(0, index), password: decoded.slice(index + 1) };
  } catch {
    return null;
  }
}

export function parseMultipart(buffer, contentType) {
  const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(String(contentType ?? ''));
  const boundary = match?.[1] ?? match?.[2]?.trim();
  if (!boundary) throw Object.assign(new Error('multipart 缺少 boundary'), { status: 400 });
  const separator = Buffer.from(`--${boundary}`);
  const parts = [];
  let cursor = 0;
  while (cursor < buffer.length) {
    const start = buffer.indexOf(separator, cursor);
    if (start < 0) break;
    let bodyStart = start + separator.length;
    if (buffer[bodyStart] === 0x2d && buffer[bodyStart + 1] === 0x2d) break; // 结束标记
    if (buffer[bodyStart] === 0x0d && buffer[bodyStart + 1] === 0x0a) bodyStart += 2;
    const headerEnd = buffer.indexOf('\r\n\r\n', bodyStart);
    if (headerEnd < 0) break;
    const headerText = buffer.toString('utf8', bodyStart, headerEnd);
    let next = buffer.indexOf(separator, headerEnd + 4);
    if (next < 0) next = buffer.length;
    let dataEnd = next;
    if (buffer[dataEnd - 2] === 0x0d && buffer[dataEnd - 1] === 0x0a) dataEnd -= 2;
    const disposition = /content-disposition:\s*([^\r\n]+)/i.exec(headerText)?.[1] ?? '';
    const name = /name="([^"]*)"/i.exec(disposition)?.[1] ?? '';
    const filename = /filename="([^"]*)"/i.exec(disposition)?.[1] ?? null;
    const contentTypeLine = /content-type:\s*([^\r\n]+)/i.exec(headerText)?.[1] ?? '';
    parts.push({ name, filename, contentType: contentTypeLine, data: buffer.subarray(headerEnd + 4, dataEnd) });
    cursor = next;
  }
  return parts;
}

export function sanitizePluginId(value) {
  const id = String(value ?? '').trim();
  return /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(id) ? id : null;
}

export function isZipBuffer(buffer) {
  return buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && [3, 5, 7].includes(buffer[2]);
}

/**
 * 只读取 ZIP 中央目录里的条目名，不解压，用于拒绝路径穿越条目。
 * 返回 null 表示不是可解析的 ZIP。
 */
export function listZipEntryNames(buffer) {
  try {
    let eocd = -1;
    const start = Math.max(0, buffer.length - 65557);
    for (let i = buffer.length - 22; i >= start; i -= 1) {
      if (buffer.readUInt32LE(i) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) return null;
    const count = buffer.readUInt16LE(eocd + 10);
    if (count > 5000) return null;
    let cursor = buffer.readUInt32LE(eocd + 16);
    const names = [];
    for (let index = 0; index < count; index += 1) {
      if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== 0x02014b50) return null;
      const nameLength = buffer.readUInt16LE(cursor + 28);
      const extraLength = buffer.readUInt16LE(cursor + 30);
      const commentLength = buffer.readUInt16LE(cursor + 32);
      if (nameLength > 1024) return null;
      names.push(buffer.toString('utf8', cursor + 46, cursor + 46 + nameLength));
      cursor += 46 + nameLength + extraLength + commentLength;
    }
    return names;
  } catch {
    return null;
  }
}

export function hasUnsafeZipEntry(names) {
  return names.some((raw) => {
    const name = String(raw).replace(/\\/g, '/');
    if (!name || name.length > 512) return true;
    if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) return true;
    return name.split('/').some((segment) => segment === '..');
  });
}
