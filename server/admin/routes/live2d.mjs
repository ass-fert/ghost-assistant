/** Live2D 模型切换。 */
import { fail, readJson } from '../http.mjs';

export async function live2dRoutes(ctx, req, res, _url, path) {
  if (path !== '/api/live2d/switch') return false;
  const body = await readJson(req, 1024 * 1024);
  const models = ctx.listLive2dModels();
  const model = models.find((item) => item.id === body.id || item.name === body.id);
  if (!model) {
    fail(res, 404, 'MODEL_NOT_FOUND', 'Live2D 模型不存在');
    return true;
  }
  const ok = await ctx.rpcRoute(res, 'live2d.switch', { id: model.id, url: model.url });
  if (ok) ctx.logLine('info', `切换 Live2D：${model.id}`);
  return true;
}
