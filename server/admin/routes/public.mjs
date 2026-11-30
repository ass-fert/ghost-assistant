/** 无需登录的入口：后台页面、favicon、健康检查、CSRF 令牌。 */
import { fail, getIp, html, sendJson, now } from '../http.mjs';

export async function publicRoutes(ctx, req, res, url, path) {
  if (path === '/admin' || path === '/') {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      fail(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET');
      return true;
    }
    html(res, ctx.pageHtml);
    return true;
  }

  if (path === '/favicon.ico') {
    res.writeHead(204).end();
    return true;
  }

  if (path === '/health' || path === '/api/health') {
    // 平板端控制台从另一个端口探测状态：这是只读公开信息，允许跨源读取
    sendJson(res, 200, {
      ok: true,
      clients: ctx.bridgeClients(),
      online: ctx.bridgeOnline(),
      uptime: now() - ctx.startedAt,
      engine: ctx.store.kind,
    }, { 'access-control-allow-origin': '*' });
    return true;
  }

  if (path === '/api/csrf') {
    if (req.method !== 'GET') {
      fail(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET');
      return true;
    }
    const auth = ctx.auth.authenticate(req);
    if (!auth) {
      fail(res, 401, 'UNAUTHORIZED', '需要先登录');
      return true;
    }
    if (auth.error) {
      fail(res, auth.error.status, auth.error.code, auth.error.message);
      return true;
    }
    let token;
    if (auth?.kind === 'session') {
      token = auth.token;
      ctx.auth.issuedSessions.set(token, ctx.store.getSession(token)?.expires_at ?? now() + ctx.sessionTtl);
    } else {
      const session = ctx.auth.issueSession(req, res);
      token = session.token;
      ctx.logLine('info', `登录成功：${getIp(req)}`);
    }
    sendJson(res, 200, {
      ok: true,
      csrf: ctx.auth.csrfFor(token),
      expiresAt: ctx.auth.issuedSessions.get(token) ?? now() + ctx.sessionTtl,
    });
    return true;
  }

  return false;
}
