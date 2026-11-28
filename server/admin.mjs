/**
 * 局域网 Web 后台（默认端口 8090）
 *
 * 鉴权：HTTP Basic 密码（env ADMIN_PASSWORD，默认 ghost-admin）+ 会话 Cookie（HttpOnly）；
 * 失败 5 次锁定 5 分钟；所有 POST 校验 X-Ghost-CSRF 与 Origin/Host。
 * 平板端状态通过 bridge.sendRpc() 经 WebSocket 转发，没有客户端在线返回 503。
 */
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createHash,
  createHmac,
  createPublicKey,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { openStore, isSensitiveKey, maskConfigObject } from './store.mjs';
import { getClientCount, isClientOnline, sendRpc } from './bridge.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = resolve(HERE, '..', 'web');
const DEFAULT_ADMIN_PORT = 8090;
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const MAX_JSON_BYTES = 20 * 1024 * 1024;
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const COOKIE_NAME = 'ghost_admin';
const LOGIN_FAIL_LIMIT = 5;
const LOCK_MS = 5 * 60 * 1000;

/* ------------------------------ 小工具 ------------------------------ */

const now = () => Date.now();
const clampLimit = (value, def = 50, max = 200) => {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return def;
  return Math.min(max, Math.max(1, Math.trunc(n)));
};
const clampOffset = (value) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
};

function sendJson(res, status, body, extraHeaders = {}) {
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

const fail = (res, status, code, message, extraHeaders = {}) =>
  sendJson(res, status, { error: { code, message } }, extraHeaders);

function html(res, body) {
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

function readBody(req, limit) {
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

async function readJson(req, limit = MAX_JSON_BYTES) {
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

function safeEqual(a, b) {
  const left = Buffer.from(String(a ?? ''));
  const right = Buffer.from(String(b ?? ''));
  return left.length === right.length && timingSafeEqual(left, right);
}

function getIp(req) {
  const raw = req.socket?.remoteAddress ?? 'unknown';
  return raw.replace(/^::ffff:/, '');
}

function parseCookies(req) {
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

function parseBasic(req) {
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

function parseMultipart(buffer, contentType) {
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

function sanitizePluginId(value) {
  const id = String(value ?? '').trim();
  return /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(id) ? id : null;
}

function isZipBuffer(buffer) {
  return buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && [3, 5, 7].includes(buffer[2]);
}

/**
 * 只读取 ZIP 中央目录里的条目名，不解压，用于拒绝路径穿越条目。
 * 返回 null 表示不是可解析的 ZIP。
 */
function listZipEntryNames(buffer) {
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

function hasUnsafeZipEntry(names) {
  return names.some((raw) => {
    const name = String(raw).replace(/\\/g, '/');
    if (!name || name.length > 512) return true;
    if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) return true;
    return name.split('/').some((segment) => segment === '..');
  });
}

/* ------------------------------ 后台页面 ------------------------------ */

function loadAdminHtml() {
  const file = join(HERE, 'admin-page.html');
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return '<!doctype html><meta charset="utf-8"><h1>后台页面缺失</h1><p>请检查 server/admin-page.html。</p>';
  }
}

/* ------------------------------ 启动 ------------------------------ */

export async function startAdmin(options = {}) {
  const port = Number(options.port ?? process.env.ADMIN_PORT ?? DEFAULT_ADMIN_PORT);
  const store = options.store ?? (await openStore());
  const password = String(options.password ?? process.env.ADMIN_PASSWORD ?? 'ghost-admin');
  const pageHtml = loadAdminHtml();
  const startedAt = now();

  if (!store.hasAdminPassword() || !store.verifyAdminPassword(password)) {
    store.setAdminPassword(password);
  }
  if (!store.getConfig('admin.csrf_secret', null)) {
    store.setConfig('admin.csrf_secret', randomBytes(32).toString('hex'));
  }
  if (store.getConfig('system.devmode', undefined) === undefined) store.setConfig('system.devmode', false);
  if (!store.listMarketSources().length) {
    try {
      store.saveMarketSource({
        id: 'official',
        name: '官方插件市场',
        url: `http://127.0.0.1:${process.env.MARKET_PORT ?? 8091}`,
        official: true,
      });
    } catch {
      /* 忽略 */
    }
  }
  try {
    store.pruneRetention();
  } catch (error) {
    console.warn('[admin] 保留期清理失败', error.message);
  }

  const csrfSecret = String(store.getConfig('admin.csrf_secret', randomBytes(32).toString('hex')));
  const locks = new Map(); // ip -> { count, lockedUntil }
  const issuedSessions = new Map(); // token -> expiresAt
  const serverLogs = [];
  const logLine = (level, message) => {
    serverLogs.push({ ts: now(), level, message: String(message) });
    if (serverLogs.length > 300) serverLogs.splice(0, serverLogs.length - 300);
  };

  const csrfFor = (token) => createHmac('sha256', csrfSecret).update(String(token)).digest('hex');

  function lockRemaining(ip) {
    const record = locks.get(ip);
    if (!record) return 0;
    if (record.lockedUntil && record.lockedUntil > now()) return record.lockedUntil - now();
    if (record.lockedUntil && record.lockedUntil <= now()) locks.delete(ip);
    return 0;
  }

  function recordFailure(ip) {
    const record = locks.get(ip) ?? { count: 0, lockedUntil: 0 };
    if (record.lockedUntil && record.lockedUntil <= now()) {
      record.count = 0;
      record.lockedUntil = 0;
    }
    record.count += 1;
    if (record.count >= LOGIN_FAIL_LIMIT) record.lockedUntil = now() + LOCK_MS;
    locks.set(ip, record);
    return record;
  }

  function checkOrigin(req) {
    if (String(req.headers['sec-fetch-site'] ?? '') === 'cross-site') {
      return { ok: false, message: '拒绝跨站请求' };
    }
    const origin = req.headers.origin;
    if (!origin) return { ok: true };
    if (origin === 'null') return { ok: false, message: 'Origin 不合法' };
    let host;
    try {
      host = new URL(origin).host;
    } catch {
      return { ok: false, message: 'Origin 不合法' };
    }
    const expected = String(req.headers.host ?? '');
    if (!expected || host !== expected) return { ok: false, message: 'Origin 与 Host 不一致' };
    return { ok: true };
  }

  function authenticate(req, { allowBasic = true } = {}) {
    const cookies = parseCookies(req);
    const token = cookies[COOKIE_NAME];
    if (token) {
      const session = store.getSession(token);
      if (session) {
        issuedSessions.set(session.token, session.expires_at);
        return { kind: 'session', token: session.token };
      }
    }
    if (!allowBasic) return null;
    const ip = getIp(req);
    const remaining = lockRemaining(ip);
    if (remaining > 0) {
      return { error: { status: 429, code: 'LOCKED', message: `尝试次数过多，请 ${Math.ceil(remaining / 1000)} 秒后再试` } };
    }
    const basic = parseBasic(req);
    if (!basic) return null;
    if (store.verifyAdminPassword(basic.password)) {
      locks.delete(ip);
      return { kind: 'basic' };
    }
    const record = recordFailure(ip);
    if (record.lockedUntil > now()) {
      return { error: { status: 429, code: 'LOCKED', message: '密码错误次数过多，已锁定 5 分钟' } };
    }
    return { error: { status: 401, code: 'UNAUTHORIZED', message: '密码错误' } };
  }

  function issueSession(req, res) {
    const session = store.createSession(null, { ttlMs: SESSION_TTL_MS });
    issuedSessions.set(session.token, session.expires_at);
    const cookie = `${COOKIE_NAME}=${encodeURIComponent(session.token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(
      SESSION_TTL_MS / 1000,
    )}`;
    res.setHeader('set-cookie', cookie);
    return session;
  }

  function validateCsrf(req, auth) {
    const header = String(req.headers['x-ghost-csrf'] ?? '');
    if (!header) return false;
    if (auth.kind === 'session') return safeEqual(header, csrfFor(auth.token));
    // Basic 显式认证（非浏览器环境）：校验任一已签发会话的 CSRF。
    for (const [token, expiresAt] of issuedSessions) {
      if (expiresAt > now() && safeEqual(header, csrfFor(token))) return true;
    }
    return false;
  }

  async function requireApi(req, res, { post = false } = {}) {
    const auth = authenticate(req);
    if (!auth) {
      fail(res, 401, 'UNAUTHORIZED', '需要先登录');
      return null;
    }
    if (auth.error) {
      fail(res, auth.error.status, auth.error.code, auth.error.message);
      return null;
    }
    if (post) {
      const origin = checkOrigin(req);
      if (!origin.ok) {
        fail(res, 403, 'FORBIDDEN_ORIGIN', origin.message);
        return null;
      }
      if (!validateCsrf(req, auth)) {
        fail(res, 403, 'CSRF_INVALID', '缺少或无效的 X-Ghost-CSRF 请求头');
        return null;
      }
    }
    return auth;
  }

  async function rpcRoute(res, method, params = {}) {
    try {
      const data = await sendRpc(method, params);
      if (Array.isArray(data)) {
        sendJson(res, 200, { ok: true, items: data });
      } else if (data && typeof data === 'object') {
        sendJson(res, 200, { ok: true, ...data });
      } else {
        sendJson(res, 200, { ok: true, data });
      }
      logLine('info', `RPC ${method}`);
      return true;
    } catch (error) {
      const status = Number(error.status) || 502;
      fail(res, status, error.code ?? 'RPC_FAILED', error.message);
      logLine('warn', `RPC ${method} 失败：${error.message}`);
      return false;
    }
  }

  function listLive2dModels() {
    const root = join(WEB_ROOT, 'live2d');
    if (!existsSync(root)) return [];
    const items = [];
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dir = join(root, entry.name);
      const modelFile = readdirSync(dir).find((name) => name.endsWith('.model3.json'));
      if (!modelFile) continue;
      let displayName = entry.name;
      try {
        const parsed = JSON.parse(readFileSync(join(dir, modelFile), 'utf8'));
        displayName = parsed?.name ?? parsed?.FileReferences?.Moc ?? entry.name;
      } catch {
        /* 使用目录名 */
      }
      items.push({
        id: entry.name,
        name: displayName,
        file: modelFile,
        url: `/live2d/${encodeURIComponent(entry.name)}/${encodeURIComponent(modelFile)}`,
      });
    }
    return items;
  }

  const http = createServer(async (req, res) => {
    const requestStart = now();
    let url;
    try {
      url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    } catch {
      fail(res, 400, 'BAD_URL', '请求地址不合法');
      return;
    }
    const path = url.pathname;
    const ip = getIp(req);

    try {
      if (path === '/admin' || path === '/') {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          fail(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET');
          return;
        }
        html(res, pageHtml);
        return;
      }
      if (path === '/favicon.ico') {
        res.writeHead(204).end();
        return;
      }
      if (path === '/health' || path === '/api/health') {
        sendJson(res, 200, {
          ok: true,
          clients: getClientCount(),
          online: isClientOnline(),
          uptime: now() - startedAt,
          engine: store.kind,
        });
        return;
      }

      /* ---------- CSRF 令牌 ---------- */
      if (path === '/api/csrf') {
        if (req.method !== 'GET') {
          fail(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET');
          return;
        }
        const auth = authenticate(req);
        if (!auth) {
          fail(res, 401, 'UNAUTHORIZED', '需要先登录');
          return;
        }
        if (auth.error) {
          fail(res, auth.error.status, auth.error.code, auth.error.message);
          return;
        }
        let token;
        if (auth?.kind === 'session') {
          token = auth.token;
          issuedSessions.set(token, store.getSession(token)?.expires_at ?? now() + SESSION_TTL_MS);
        } else {
          const session = issueSession(req, res);
          token = session.token;
          logLine('info', `登录成功：${ip}`);
        }
        sendJson(res, 200, {
          ok: true,
          csrf: csrfFor(token),
          expiresAt: issuedSessions.get(token) ?? now() + SESSION_TTL_MS,
        });
        return;
      }

      if (!path.startsWith('/api/')) {
        fail(res, 404, 'NOT_FOUND', '接口不存在');
        return;
      }

      const isPost = req.method === 'POST';
      if (!isPost && req.method !== 'GET') {
        fail(res, 405, 'METHOD_NOT_ALLOWED', '不支持的请求方法');
        return;
      }
      const auth = await requireApi(req, res, { post: isPost });
      if (!auth) return;

      /* ---------- 只读接口 ---------- */
      if (!isPost) {
        if (path === '/api/stats') {
          sendJson(res, 200, {
            ok: true,
            counts: store.counts(),
            devmode: Boolean(store.getConfig('system.devmode', false)),
            engine: store.kind,
            clients: getClientCount(),
            online: isClientOnline(),
            uptime: now() - startedAt,
            logs: serverLogs.slice(-20),
          });
          return;
        }
        if (path === '/api/plugin/list') {
          await rpcRoute(res, 'plugin.list', {});
          return;
        }
        if (path === '/api/plugin/permissions') {
          await rpcRoute(res, 'plugin.permissions', { id: url.searchParams.get('id') ?? undefined });
          return;
        }
        if (path === '/api/device/list') {
          await rpcRoute(res, 'device.list', {});
          return;
        }
        if (path === '/api/sensor/history') {
          await rpcRoute(res, 'sensor.history', {
            deviceId: url.searchParams.get('deviceId') ?? 'sensor_living_01',
            metric: url.searchParams.get('metric') ?? 'temperature',
            hours: clampLimit(url.searchParams.get('hours'), 6, 24),
          });
          return;
        }
        if (path === '/api/live2d/list') {
          sendJson(res, 200, { ok: true, items: listLive2dModels() });
          return;
        }
        if (path === '/api/panel/preview') {
          await rpcRoute(res, 'panel.preview', {});
          return;
        }
        if (path === '/api/config/get') {
          sendJson(res, 200, { ok: true, config: maskConfigObject(store.getAllConfig()) });
          return;
        }
        if (path === '/api/alert/list') {
          sendJson(res, 200, {
            ok: true,
            items: store.listAlertRules(),
            events: store.listAlertEvents({ limit: 30 }).items,
          });
          return;
        }
        if (path === '/api/memory/list') {
          const page = store.listMemory({
            limit: clampLimit(url.searchParams.get('limit')),
            offset: clampOffset(url.searchParams.get('offset')),
            q: url.searchParams.get('q'),
          });
          sendJson(res, 200, { ok: true, ...page });
          return;
        }
        if (path === '/api/chat/log') {
          const page = store.listChat({
            limit: clampLimit(url.searchParams.get('limit')),
            offset: clampOffset(url.searchParams.get('offset')),
            q: url.searchParams.get('q'),
            role: url.searchParams.get('role'),
          });
          sendJson(res, 200, { ok: true, ...page });
          return;
        }
        if (path === '/api/tool/audit') {
          const page = store.listAudit({
            limit: clampLimit(url.searchParams.get('limit')),
            offset: clampOffset(url.searchParams.get('offset')),
            tool: url.searchParams.get('tool'),
            source: url.searchParams.get('source'),
          });
          sendJson(res, 200, { ok: true, ...page });
          return;
        }
        if (path === '/api/log') {
          const page = store.listChat({ limit: clampLimit(url.searchParams.get('limit'), 80) });
          sendJson(res, 200, {
            ok: true,
            items: page.items,
            total: page.total,
            alerts: store.listAlertEvents({ limit: 30 }).items,
            serverLogs: serverLogs.slice(-150),
          });
          return;
        }
        if (path === '/api/data/export') {
          const data = store.exportAll();
          const text = JSON.stringify(data, null, 2);
          res.writeHead(200, {
            'content-type': 'application/json; charset=utf-8',
            'content-length': Buffer.byteLength(text),
            'content-disposition': `attachment; filename="ghost-backup-${new Date().toISOString().slice(0, 10)}.json"`,
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
          });
          res.end(text);
          return;
        }
        if (path === '/api/trust/keys') {
          sendJson(res, 200, {
            ok: true,
            items: store.listTrustKeys().map((row) => ({
              key_id: row.key_id,
              name: row.name,
              added_at: row.added_at,
              pem: row.pem,
            })),
          });
          return;
        }
        if (path === '/api/market/source/list') {
          sendJson(res, 200, { ok: true, items: store.listMarketSources() });
          return;
        }
        if (path === '/api/system/devmode') {
          sendJson(res, 200, { ok: true, enabled: Boolean(store.getConfig('system.devmode', false)) });
          return;
        }
        fail(res, 404, 'NOT_FOUND', '接口不存在');
        return;
      }

      /* ---------- POST 接口 ---------- */
      if (path === '/api/plugin/upload') {
        const declaredLength = Number(req.headers['content-length']);
        if (Number.isFinite(declaredLength) && declaredLength > MAX_UPLOAD_BYTES + 2 * 1024 * 1024) {
          fail(res, 413, 'TOO_LARGE', '插件包不能超过 50MB');
          return;
        }
        const upload = await readBody(req, MAX_UPLOAD_BYTES + 2 * 1024 * 1024);
        let fileBuffer = upload;
        let filename =
          url.searchParams.get('filename') ??
          url.searchParams.get('name') ??
          req.headers['x-filename'] ??
          '';
        let requestedId = url.searchParams.get('id') ?? '';
        const contentType = String(req.headers['content-type'] ?? '');
        if (contentType.toLowerCase().startsWith('multipart/form-data')) {
          const parts = parseMultipart(upload, contentType);
          const filePart = parts.find((part) => part.filename) ?? parts.find((part) => part.name === 'file');
          if (!filePart) {
            fail(res, 400, 'NO_FILE', '没有找到上传文件');
            return;
          }
          fileBuffer = filePart.data;
          filename = filePart.filename ?? filename;
          requestedId = parts.find((part) => part.name === 'id')?.data?.toString('utf8').trim() || requestedId;
        }
        if (!filename) {
          fail(res, 400, 'NO_FILENAME', '缺少文件名');
          return;
        }
        const safeName = basename(filename);
        if (extname(safeName).toLowerCase() !== '.zip') {
          fail(res, 400, 'BAD_EXTENSION', '只允许上传 .zip 插件包');
          return;
        }
        if (fileBuffer.length > MAX_UPLOAD_BYTES) {
          fail(res, 413, 'TOO_LARGE', '插件包不能超过 50MB');
          return;
        }
        if (!isZipBuffer(fileBuffer)) {
          fail(res, 400, 'BAD_ZIP', '文件不是合法的 ZIP 包');
          return;
        }
        const entryNames = listZipEntryNames(fileBuffer);
        if (!entryNames) {
          fail(res, 400, 'BAD_ZIP', 'ZIP 中央目录无法解析');
          return;
        }
        if (hasUnsafeZipEntry(entryNames)) {
          fail(res, 400, 'UNSAFE_ZIP_ENTRY', 'ZIP 内包含非法路径条目');
          return;
        }
        const id = sanitizePluginId(requestedId || safeName.replace(/\.zip$/i, ''));
        if (!id) {
          fail(res, 400, 'BAD_ID', '插件 ID 不合法');
          return;
        }
        const pluginsDir = join(store.dataDir, 'plugins');
        mkdirSync(pluginsDir, { recursive: true });
        const target = resolve(pluginsDir, `${id}.zip`);
        if (!target.startsWith(pluginsDir + sep)) {
          fail(res, 403, 'FORBIDDEN_PATH', '目标路径不合法');
          return;
        }
        writeFileSync(target, fileBuffer);
        const sha256 = createHash('sha256').update(fileBuffer).digest('hex');
        logLine('info', `插件包上传：${id} (${fileBuffer.length} 字节)`);
        sendJson(res, 200, { ok: true, id, file: target, size: fileBuffer.length, sha256 });
        return;
      }

      if (path === '/api/device/control') {
        const body = await readJson(req, 1024 * 1024);
        const deviceId = String(body.deviceId ?? '').trim();
        if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(deviceId)) {
          fail(res, 400, 'BAD_DEVICE_ID', '设备 ID 不合法');
          return;
        }
        const cmd = body.cmd && typeof body.cmd === 'object' ? { ...body.cmd } : { state: body.state };
        const allowedStates = ['on', 'off', 'open', 'closed', 'locked', 'unlocked'];
        if (!allowedStates.includes(String(cmd.state))) {
          fail(res, 400, 'BAD_CMD', '目标状态不合法');
          return;
        }
        if (cmd.value !== undefined && cmd.value !== null && cmd.value !== '') {
          const value = Number(cmd.value);
          if (!Number.isFinite(value) || value < 0 || value > 100) {
            fail(res, 400, 'BAD_VALUE', '数值必须在 0-100 之间');
            return;
          }
          cmd.value = value;
        } else {
          delete cmd.value;
        }
        await rpcRoute(res, 'device.control', { deviceId, cmd });
        return;
      }

      if (path === '/api/plugin/install' || path === '/api/plugin/uninstall' || path === '/api/plugin/enable' || path === '/api/plugin/disable') {
        const body = await readJson(req, 1024 * 1024);
        const id = sanitizePluginId(body.id ?? body.pluginId);
        if (!id) {
          fail(res, 400, 'BAD_ID', '插件 ID 不合法');
          return;
        }
        const method = path.split('/').pop();
        const params = { id };
        if (method === 'install') {
          const file = resolve(join(store.dataDir, 'plugins', `${id}.zip`));
          if (existsSync(file)) {
            // 平板端无法读取主机路径，直接把 ZIP 以 base64 经 RPC 下发
            params.fileBase64 = readFileSync(file).toString('base64');
          }
        }
        await rpcRoute(res, `plugin.${method}`, params);
        return;
      }

      if (path === '/api/plugin/permissions/revoke') {
        const body = await readJson(req, 1024 * 1024);
        const id = sanitizePluginId(body.id ?? body.pluginId);
        if (!id) {
          fail(res, 400, 'BAD_ID', '插件 ID 不合法');
          return;
        }
        const permissions = Array.isArray(body.permissions) ? body.permissions.map(String) : [];
        if (!permissions.length) {
          fail(res, 400, 'NO_PERMISSIONS', '需要指定要撤销的权限');
          return;
        }
        await rpcRoute(res, 'plugin.permissions.revoke', { id, permissions });
        return;
      }

      if (path === '/api/config/save') {
        const body = await readJson(req, 1024 * 1024);
        const incoming = body.config && typeof body.config === 'object' ? body.config : body;
        if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) {
          fail(res, 400, 'BAD_CONFIG', '配置必须是对象');
          return;
        }
        let saved = 0;
        for (const [key, value] of Object.entries(incoming)) {
          if (key === 'admin.password_hash' || key === 'admin.csrf_secret') continue;
          if (value === '******') continue; // 脱敏占位，绝不覆盖真实密钥
          if (isSensitiveKey(key) && (value === null || value === undefined || value === '')) continue;
          store.setConfig(key, value);
          saved += 1;
        }
        logLine('info', `保存配置 ${saved} 项`);
        sendJson(res, 200, { ok: true, saved, config: maskConfigObject(store.getAllConfig()) });
        return;
      }

      if (path === '/api/live2d/switch') {
        const body = await readJson(req, 1024 * 1024);
        const models = listLive2dModels();
        const model = models.find((item) => item.id === body.id || item.name === body.id);
        if (!model) {
          fail(res, 404, 'MODEL_NOT_FOUND', 'Live2D 模型不存在');
          return;
        }
        const ok = await rpcRoute(res, 'live2d.switch', { id: model.id, url: model.url });
        if (ok) logLine('info', `切换 Live2D：${model.id}`);
        return;
      }

      if (path === '/api/alert/save') {
        const body = await readJson(req, 1024 * 1024);
        let ruleId = null;
        if (body.id !== undefined && body.id !== null && body.id !== '') {
          ruleId = sanitizePluginId(body.id);
          if (!ruleId) {
            fail(res, 400, 'BAD_ID', '告警规则 ID 不合法');
            return;
          }
        }
        const rule = body.rule ?? body.json ?? body;
        const enabled = body.enabled === undefined ? true : Boolean(body.enabled);
        const savedRule = store.saveAlertRule({ id: ruleId, rule, enabled });
        if (isClientOnline()) {
          try {
            await sendRpc('alert.save', { id: savedRule.id, rule: savedRule.rule, enabled: savedRule.enabled }, { timeoutMs: 2000 });
          } catch {
            /* 同步失败时仅保留本地规则 */
          }
        }
        sendJson(res, 200, { ok: true, item: savedRule });
        return;
      }

      if (path === '/api/alert/delete') {
        const body = await readJson(req, 1024 * 1024);
        const removed = store.deleteAlertRule(body.id);
        if (!removed) {
          fail(res, 404, 'RULE_NOT_FOUND', '告警规则不存在');
          return;
        }
        if (isClientOnline()) {
          try {
            await sendRpc('alert.delete', { id: body.id }, { timeoutMs: 2000 });
          } catch {
            /* 同步失败时仅删除本地规则 */
          }
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      if (path === '/api/memory/save') {
        const body = await readJson(req, 1024 * 1024);
        const text = String(body.text ?? '').trim();
        if (!text) {
          fail(res, 400, 'EMPTY_MEMORY', '记忆内容不能为空');
          return;
        }
        const item = store.addMemory({
          kind: String(body.kind ?? 'note').trim() || 'note',
          text: text.slice(0, 2000),
        });
        sendJson(res, 200, { ok: true, item });
        return;
      }

      if (path === '/api/memory/delete') {
        const body = await readJson(req, 1024 * 1024);
        if (!store.deleteMemory(body.id)) {
          fail(res, 404, 'MEMORY_NOT_FOUND', '记忆不存在');
          return;
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      if (path === '/api/data/restore') {
        const body = await readJson(req, MAX_JSON_BYTES);
        const payload = body.data && typeof body.data === 'object' ? body.data : body;
        const result = store.importAll(payload);
        logLine('warn', `数据恢复：${JSON.stringify(result.counts)}`);
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      if (path === '/api/trust/keys/add') {
        const body = await readJson(req, 1024 * 1024);
        const keyId = String(body.key_id ?? body.keyId ?? '').trim();
        if (!/^[A-Za-z0-9._:-]{1,64}$/.test(keyId)) {
          fail(res, 400, 'BAD_KEY_ID', 'key_id 不合法');
          return;
        }
        const pem = String(body.pem ?? '').trim();
        if (!pem.includes('BEGIN PUBLIC KEY') || /PRIVATE KEY/.test(pem)) {
          fail(res, 400, 'BAD_PEM', '只接受 PEM 公钥');
          return;
        }
        try {
          createPublicKey(pem);
        } catch {
          fail(res, 400, 'BAD_PEM', '公钥格式不正确');
          return;
        }
        const item = store.addTrustKey({ keyId, pem, name: body.name });
        sendJson(res, 200, { ok: true, item });
        return;
      }

      if (path === '/api/trust/keys/delete') {
        const body = await readJson(req, 1024 * 1024);
        if (!store.deleteTrustKey(body.key_id ?? body.keyId)) {
          fail(res, 404, 'KEY_NOT_FOUND', '信任公钥不存在');
          return;
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      if (path === '/api/market/source/save') {
        const body = await readJson(req, 1024 * 1024);
        try {
          const item = store.saveMarketSource({
            id: body.id,
            name: body.name,
            url: body.url,
            official: Boolean(body.official),
          });
          sendJson(res, 200, { ok: true, item });
        } catch (error) {
          fail(res, 400, 'BAD_SOURCE', error.message);
        }
        return;
      }

      if (path === '/api/market/source/delete') {
        const body = await readJson(req, 1024 * 1024);
        if (!store.deleteMarketSource(body.id)) {
          fail(res, 404, 'SOURCE_NOT_FOUND', '市场源不存在');
          return;
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      if (path === '/api/system/devmode') {
        const body = await readJson(req, 1024 * 1024);
        const enabled = body.enabled === true || body.enabled === 1 || body.enabled === 'true';
        store.setConfig('system.devmode', enabled);
        logLine(enabled ? 'warn' : 'info', `开发者模式：${enabled ? '开启' : '关闭'}`);
        sendJson(res, 200, { ok: true, enabled });
        return;
      }

      fail(res, 404, 'NOT_FOUND', '接口不存在');
    } catch (error) {
      const status = Number(error.status) || 500;
      if (status >= 500) logLine('error', `${req.method} ${path} -> ${error.message}`);
      if (!res.headersSent) fail(res, status, status === 413 ? 'TOO_LARGE' : 'BAD_REQUEST', error.message);
      else res.end();
    } finally {
      const elapsed = now() - requestStart;
      if (elapsed > 2000) logLine('warn', `慢请求 ${req.method} ${path} ${elapsed}ms`);
    }
  });

  await new Promise((resolvePromise, rejectPromise) => {
    const onError = (error) => {
      http.removeListener('listening', onListening);
      rejectPromise(error);
    };
    const onListening = () => {
      http.removeListener('error', onError);
      resolvePromise();
    };
    http.once('error', onError);
    http.once('listening', onListening);
    http.listen(port, '0.0.0.0');
  });

  console.log(`[admin] http://0.0.0.0:${port}/admin（局域网后台，默认密码由 ADMIN_PASSWORD 控制）`);

  return {
    port,
    http,
    store,
    close: async () => {
      await new Promise((resolvePromise) => {
        http.close(() => resolvePromise());
        setTimeout(resolvePromise, 500).unref?.();
      });
      try {
        store.cleanupSessions();
      } catch {
        /* 忽略 */
      }
    },
  };
}

export default { startAdmin };
