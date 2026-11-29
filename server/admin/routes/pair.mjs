/**
 * 后台设备配对接口：签发一次性配对码、列出已配对设备、撤销。
 *
 * 数据与校验都在 bridge/pairing.mjs；这里只做 HTTP 形状与审计日志。
 */
import { fail, readJson, sendJson } from '../http.mjs';
import { createPairingCode, publicDevices, revokePairedDevice } from '../../bridge/index.mjs';

export async function pairRoutes(ctx, req, res, url, path) {
  if (!path.startsWith('/api/pair/')) return false;
  const { store, logLine } = ctx;

  if (path === '/api/pair/code') {
    if (req.method !== 'POST') {
      fail(res, 405, 'METHOD_NOT_ALLOWED', '只支持 POST');
      return true;
    }
    const entry = createPairingCode({ store });
    logLine('info', `已生成设备配对码，${Math.round((entry.expiresAt - Date.now()) / 1000)} 秒内有效`);
    sendJson(res, 200, { ok: true, code: entry.code, expiresAt: entry.expiresAt });
    return true;
  }

  if (path === '/api/pair/revoke') {
    if (req.method !== 'POST') {
      fail(res, 405, 'METHOD_NOT_ALLOWED', '只支持 POST');
      return true;
    }
    const body = await readJson(req, 8 * 1024);
    const id = String(body?.id ?? '').trim();
    if (!id) {
      fail(res, 400, 'BAD_ID', '需要设备 ID');
      return true;
    }
    const removed = revokePairedDevice(store, id);
    if (!removed) {
      fail(res, 404, 'NOT_FOUND', '设备不存在');
      return true;
    }
    logLine('warn', `设备配对已撤销：${id}`);
    sendJson(res, 200, { ok: true, items: publicDevices(store) });
    return true;
  }

  return false;
}

export default pairRoutes;
