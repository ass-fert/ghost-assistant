/** 已登录的只读接口：统计、插件、设备、历史、配置、告警、日志、导出等。 */
import { sendJson, clampLimit, clampOffset } from '../http.mjs';
import { publicDevices, readPairingCode } from '../../bridge/index.mjs';

export async function readRoutes(ctx, req, res, url, path) {
  const { store, rpcRoute } = ctx;

  if (path === '/api/pair/list') {
    sendJson(res, 200, { ok: true, items: publicDevices(store) });
    return true;
  }

  if (path === '/api/pair/pending') {
    const entry = readPairingCode(store);
    const active = Boolean(entry && entry.expiresAt > Date.now());
    sendJson(res, 200, { ok: true, active, expiresAt: active ? entry.expiresAt : 0 });
    return true;
  }

  if (path === '/api/stats') {
    sendJson(res, 200, {
      ok: true,
      counts: store.counts(),
      devmode: Boolean(store.getConfig('system.devmode', false)),
      engine: store.kind,
      clients: ctx.bridgeClients(),
      online: ctx.bridgeOnline(),
      uptime: Date.now() - ctx.startedAt,
      logs: ctx.serverLogs.slice(-20),
      skills: ctx.agent?.skillMetrics?.() ?? null,
    });
    return true;
  }

  if (path === '/api/astrbot/status') {
    if (!ctx.astrbot) {
      sendJson(res, 200, { ok: true, available: false, state: 'unavailable', message: 'AstrBot 运行时未装配' });
      return true;
    }
    sendJson(res, 200, {
      ok: true,
      available: true,
      ...ctx.astrbot.status(),
      logs: ctx.astrbot.logs(80),
    });
    return true;
  }

  if (path === '/api/plugin/list') {
    await rpcRoute(res, 'plugin.list', {});
    return true;
  }

  if (path === '/api/plugin/permissions') {
    await rpcRoute(res, 'plugin.permissions', { id: url.searchParams.get('id') ?? undefined });
    return true;
  }

  if (path === '/api/device/list') {
    await rpcRoute(res, 'device.list', {});
    return true;
  }

  if (path === '/api/sensor/history') {
    await rpcRoute(res, 'sensor.history', {
      deviceId: url.searchParams.get('deviceId') ?? 'sensor_living_01',
      metric: url.searchParams.get('metric') ?? 'temperature',
      hours: clampLimit(url.searchParams.get('hours'), 6, 24),
    });
    return true;
  }

  if (path === '/api/live2d/list') {
    sendJson(res, 200, { ok: true, items: ctx.listLive2dModels() });
    return true;
  }

  if (path === '/api/panel/preview') {
    await rpcRoute(res, 'panel.preview', {});
    return true;
  }

  if (path === '/api/config/get') {
    const config = ctx.maskConfigObject(store.getAllConfig());
    // AstrBot 配置由专用 /api/astrbot/* 接口管理，避免通用配置页误覆盖嵌套对象。
    delete config['astrbot.config'];
    sendJson(res, 200, { ok: true, config });
    return true;
  }

  if (path === '/api/alert/list') {
    sendJson(res, 200, {
      ok: true,
      items: store.listAlertRules(),
      events: store.listAlertEvents({ limit: 30 }).items,
    });
    return true;
  }

  if (path === '/api/memory/list') {
    const page = store.listMemory({
      limit: clampLimit(url.searchParams.get('limit')),
      offset: clampOffset(url.searchParams.get('offset')),
      q: url.searchParams.get('q'),
    });
    sendJson(res, 200, { ok: true, ...page });
    return true;
  }

  if (path === '/api/chat/log') {
    const page = store.listChat({
      limit: clampLimit(url.searchParams.get('limit')),
      offset: clampOffset(url.searchParams.get('offset')),
      q: url.searchParams.get('q'),
      role: url.searchParams.get('role'),
    });
    sendJson(res, 200, { ok: true, ...page });
    return true;
  }

  if (path === '/api/tool/audit') {
    const page = store.listAudit({
      limit: clampLimit(url.searchParams.get('limit')),
      offset: clampOffset(url.searchParams.get('offset')),
      tool: url.searchParams.get('tool'),
      source: url.searchParams.get('source'),
    });
    sendJson(res, 200, { ok: true, ...page });
    return true;
  }

  if (path === '/api/log') {
    const page = store.listChat({ limit: clampLimit(url.searchParams.get('limit'), 80) });
    sendJson(res, 200, {
      ok: true,
      items: page.items,
      total: page.total,
      alerts: store.listAlertEvents({ limit: 30 }).items,
      serverLogs: ctx.serverLogs.slice(-150),
    });
    return true;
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
    return true;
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
    return true;
  }

  if (path === '/api/market/source/list') {
    sendJson(res, 200, { ok: true, items: store.listMarketSources() });
    return true;
  }

  if (path === '/api/system/devmode') {
    sendJson(res, 200, { ok: true, enabled: Boolean(store.getConfig('system.devmode', false)) });
    return true;
  }

  return false;
}
