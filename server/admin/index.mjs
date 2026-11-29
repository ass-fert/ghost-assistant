/**
 * 局域网后台：装配鉴权、HTTP 基础件与按资源拆分的路由。
 *
 * 请求流程保持集中（便于审计）：
 *   公共入口 → /api 前缀校验 → 方法校验 → 鉴权/CSRF → 只读或写入路由 → 404
 */
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { maskConfigObject } from '../store/index.mjs';
import { createAuth, SESSION_TTL_MS } from './auth.mjs';
import { fail, sendJson, now } from './http.mjs';
import { listLive2dModels } from './live2d.mjs';
import { publicRoutes } from './routes/public.mjs';
import { readRoutes } from './routes/read.mjs';
import { pluginRoutes } from './routes/plugin.mjs';
import { deviceRoutes } from './routes/device.mjs';
import { configRoutes } from './routes/config.mjs';
import { live2dRoutes } from './routes/live2d.mjs';
import { alertRoutes } from './routes/alert.mjs';
import { memoryRoutes } from './routes/memory.mjs';
import { backupRoutes } from './routes/backup.mjs';
import { trustRoutes } from './routes/trust.mjs';
import { marketRoutes } from './routes/market.mjs';
import { astrbotRoutes } from './routes/astrbot.mjs';
import { pairRoutes } from './routes/pair.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ADMIN_PORT = 8090;

const POST_ROUTES = [
  pluginRoutes,
  deviceRoutes,
  configRoutes,
  live2dRoutes,
  alertRoutes,
  memoryRoutes,
  backupRoutes,
  trustRoutes,
  marketRoutes,
  astrbotRoutes,
  pairRoutes,
];

function loadAdminHtml() {
  const file = join(HERE, '..', 'admin-page.html');
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return '<!doctype html><meta charset="utf-8"><h1>后台页面缺失</h1><p>请检查 server/admin-page.html。</p>';
  }
}

export async function startAdmin(options = {}) {
  if (!options.store) throw new Error('startAdmin 必须注入 store（资源生命周期由组合根负责）');
  if (!options.password) throw new Error('startAdmin 必须显式提供后台密码');
  const port = Number(options.port ?? DEFAULT_ADMIN_PORT);
  const host = String(options.host ?? '0.0.0.0');
  const store = options.store;
  const bridge = options.bridge ?? null;
  const astrbot = options.astrbot ?? null;
  const agent = options.agent ?? null;
  const bridgeOnline = () => bridge?.isClientOnline?.() ?? false;
  const bridgeClients = () => bridge?.getClientCount?.() ?? 0;
  const rpc = (method, params, opts) => {
    if (!bridge) {
      return Promise.reject(Object.assign(new Error('平板端未连接，无法执行该操作'), { code: 'NO_CLIENT', status: 503 }));
    }
    return bridge.sendRpc(method, params, opts);
  };
  const password = String(options.password);
  const marketUrl = String(options.marketUrl ?? 'http://127.0.0.1:8091');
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
        url: marketUrl,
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

  const serverLogs = [];
  const logLine = (level, message) => {
    serverLogs.push({ ts: now(), level, message: String(message) });
    if (serverLogs.length > 300) serverLogs.splice(0, serverLogs.length - 300);
  };

  const auth = createAuth({ store, logLine });

  async function rpcRoute(res, method, params = {}) {
    try {
      const data = await rpc(method, params);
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

  const ctx = {
    store,
    bridge,
    astrbot,
    agent,
    bridgeOnline,
    bridgeClients,
    rpc,
    rpcRoute,
    logLine,
    pageHtml,
    startedAt,
    auth,
    serverLogs,
    sessionTtl: SESSION_TTL_MS,
    listLive2dModels,
    maskConfigObject,
  };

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

    try {
      if (await publicRoutes(ctx, req, res, url, path)) return;

      if (!path.startsWith('/api/')) {
        fail(res, 404, 'NOT_FOUND', '接口不存在');
        return;
      }

      const isPost = req.method === 'POST';
      if (!isPost && req.method !== 'GET') {
        fail(res, 405, 'METHOD_NOT_ALLOWED', '不支持的请求方法');
        return;
      }
      const identity = await auth.requireApi(req, res, { post: isPost });
      if (!identity) return;

      if (!isPost) {
        if (await readRoutes(ctx, req, res, url, path)) return;
        fail(res, 404, 'NOT_FOUND', '接口不存在');
        return;
      }

      for (const route of POST_ROUTES) {
        if (await route(ctx, req, res, url, path)) return;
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
    http.listen(port, host);
  });

  console.log(`[admin] http://${host}:${port}/admin（局域网后台，默认密码由 ADMIN_PASSWORD 控制）`);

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
