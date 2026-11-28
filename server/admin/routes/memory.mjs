/** 记忆保存 / 删除。 */
import { fail, readJson, sendJson } from '../http.mjs';

export async function memoryRoutes(ctx, req, res, _url, path) {
  const { store } = ctx;

  if (path === '/api/memory/save') {
    const body = await readJson(req, 1024 * 1024);
    const text = String(body.text ?? '').trim();
    if (!text) {
      fail(res, 400, 'EMPTY_MEMORY', '记忆内容不能为空');
      return true;
    }
    const item = store.addMemory({
      kind: String(body.kind ?? 'note').trim() || 'note',
      text: text.slice(0, 2000),
    });
    sendJson(res, 200, { ok: true, item });
    return true;
  }

  if (path === '/api/memory/delete') {
    const body = await readJson(req, 1024 * 1024);
    if (!store.deleteMemory(body.id)) {
      fail(res, 404, 'MEMORY_NOT_FOUND', '记忆不存在');
      return true;
    }
    sendJson(res, 200, { ok: true });
    return true;
  }

  return false;
}
