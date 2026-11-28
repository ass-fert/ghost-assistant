/** 整库恢复。 */
import { readJson, sendJson, MAX_JSON_BYTES } from '../http.mjs';

export async function backupRoutes(ctx, req, res, _url, path) {
  if (path !== '/api/data/restore') return false;
  const body = await readJson(req, MAX_JSON_BYTES);
  const payload = body.data && typeof body.data === 'object' ? body.data : body;
  const result = ctx.store.importAll(payload);
  ctx.logLine('warn', `数据恢复：${JSON.stringify(result.counts)}`);
  sendJson(res, 200, { ok: true, ...result });
  return true;
}
