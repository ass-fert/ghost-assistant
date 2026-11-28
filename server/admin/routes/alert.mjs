/** 告警规则保存 / 删除（本地落库后尽力同步给平板端）。 */
import { fail, readJson, sanitizePluginId, sendJson } from '../http.mjs';

export async function alertRoutes(ctx, req, res, _url, path) {
  const { store } = ctx;

  if (path === '/api/alert/save') {
    const body = await readJson(req, 1024 * 1024);
    let ruleId = null;
    if (body.id !== undefined && body.id !== null && body.id !== '') {
      ruleId = sanitizePluginId(body.id);
      if (!ruleId) {
        fail(res, 400, 'BAD_ID', '告警规则 ID 不合法');
        return true;
      }
    }
    const rule = body.rule ?? body.json ?? body;
    const enabled = body.enabled === undefined ? true : Boolean(body.enabled);
    const savedRule = store.saveAlertRule({ id: ruleId, rule, enabled });
    if (ctx.bridgeOnline()) {
      try {
        await ctx.rpc('alert.save', { id: savedRule.id, rule: savedRule.rule, enabled: savedRule.enabled }, { timeoutMs: 2000 });
      } catch {
        /* 同步失败时仅保留本地规则 */
      }
    }
    sendJson(res, 200, { ok: true, item: savedRule });
    return true;
  }

  if (path === '/api/alert/delete') {
    const body = await readJson(req, 1024 * 1024);
    const removed = store.deleteAlertRule(body.id);
    if (!removed) {
      fail(res, 404, 'RULE_NOT_FOUND', '告警规则不存在');
      return true;
    }
    if (ctx.bridgeOnline()) {
      try {
        await ctx.rpc('alert.delete', { id: body.id }, { timeoutMs: 2000 });
      } catch {
        /* 同步失败时仅删除本地规则 */
      }
    }
    sendJson(res, 200, { ok: true });
    return true;
  }

  return false;
}
