/** 市场源保存 / 删除。 */
import { fail, readJson, sendJson } from '../http.mjs';

export async function marketRoutes(ctx, req, res, _url, path) {
  const { store } = ctx;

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
    return true;
  }

  if (path === '/api/market/source/delete') {
    const body = await readJson(req, 1024 * 1024);
    if (!store.deleteMarketSource(body.id)) {
      fail(res, 404, 'SOURCE_NOT_FOUND', '市场源不存在');
      return true;
    }
    sendJson(res, 200, { ok: true });
    return true;
  }

  return false;
}
