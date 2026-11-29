/**
 * 后台鉴权：Basic / 会话 Cookie、CSRF、Origin 校验、失败锁定。
 * 每个 startAdmin 创建一个实例，状态（锁定表、已签发会话）都在实例上。
 */
import { createHmac, randomBytes } from 'node:crypto';
import { fail, getIp, parseBasic, parseCookies, safeEqual, now } from './http.mjs';

export const COOKIE_NAME = 'ghost_admin';
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const LOGIN_FAIL_LIMIT = 5;
const LOCK_MS = 5 * 60 * 1000;
/** Basic 认证会为每次 /api/csrf 签发一条会话：只保留最近 50 条，避免只增不删。 */
const MAX_TRACKED_SESSIONS = 50;

export function createAuth({ store, logLine = () => {} }) {
  const csrfSecret = String(store.getConfig('admin.csrf_secret', randomBytes(32).toString('hex')));
  const locks = new Map(); // ip -> { count, lockedUntil }
  const issuedSessions = new Map(); // token -> expiresAt

  function pruneSessions(at = now()) {
    for (const [token, expiresAt] of issuedSessions) {
      if (expiresAt <= at) issuedSessions.delete(token);
    }
    while (issuedSessions.size > MAX_TRACKED_SESSIONS) {
      const oldest = issuedSessions.keys().next().value;
      issuedSessions.delete(oldest);
    }
  }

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
        pruneSessions();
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
    pruneSessions();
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
    // Basic 显式认证（非浏览器环境）：校验任一仍有效、且被追踪的会话 CSRF。
    pruneSessions();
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

  return {
    authenticate,
    requireApi,
    issueSession,
    validateCsrf,
    checkOrigin,
    csrfFor,
    issuedSessions,
    logLine,
  };
}
