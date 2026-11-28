/** 信任公钥导入 / 删除。 */
import { createPublicKey } from 'node:crypto';
import { fail, readJson, sendJson } from '../http.mjs';

export async function trustRoutes(ctx, req, res, _url, path) {
  const { store } = ctx;

  if (path === '/api/trust/keys/add') {
    const body = await readJson(req, 1024 * 1024);
    const keyId = String(body.key_id ?? body.keyId ?? '').trim();
    if (!/^[A-Za-z0-9._:-]{1,64}$/.test(keyId)) {
      fail(res, 400, 'BAD_KEY_ID', 'key_id 不合法');
      return true;
    }
    const pem = String(body.pem ?? '').trim();
    if (!pem.includes('BEGIN PUBLIC KEY') || /PRIVATE KEY/.test(pem)) {
      fail(res, 400, 'BAD_PEM', '只接受 PEM 公钥');
      return true;
    }
    try {
      createPublicKey(pem);
    } catch {
      fail(res, 400, 'BAD_PEM', '公钥格式不正确');
      return true;
    }
    const item = store.addTrustKey({ keyId, pem, name: body.name });
    sendJson(res, 200, { ok: true, item });
    return true;
  }

  if (path === '/api/trust/keys/delete') {
    const body = await readJson(req, 1024 * 1024);
    if (!store.deleteTrustKey(body.key_id ?? body.keyId)) {
      fail(res, 404, 'KEY_NOT_FOUND', '信任公钥不存在');
      return true;
    }
    sendJson(res, 200, { ok: true });
    return true;
  }

  return false;
}
