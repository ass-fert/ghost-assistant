/** 配置保存与开发者模式开关。 */
import { maskConfigObject, isSensitiveKey } from '../../store/index.mjs';
import { fail, readJson, sendJson } from '../http.mjs';

export async function configRoutes(ctx, req, res, url, path) {
  const { store, logLine } = ctx;

  if (path === '/api/config/save') {
    const body = await readJson(req, 1024 * 1024);
    const incoming = body.config && typeof body.config === 'object' ? body.config : body;
    if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) {
      fail(res, 400, 'BAD_CONFIG', '配置必须是对象');
      return true;
    }
    let saved = 0;
    for (const [key, value] of Object.entries(incoming)) {
      if (key === 'admin.password_hash' || key === 'admin.csrf_secret') continue;
      if (value === '******') continue; // 脱敏占位，绝不覆盖真实密钥
      if (isSensitiveKey(key) && (value === null || value === undefined || value === '')) continue;
      store.setConfig(key, value);
      saved += 1;
    }
    logLine('info', `保存配置 ${saved} 项`);
    sendJson(res, 200, { ok: true, saved, config: maskConfigObject(store.getAllConfig()) });
    return true;
  }

  if (path === '/api/system/devmode') {
    const body = await readJson(req, 1024 * 1024);
    const enabled = body.enabled === true || body.enabled === 1 || body.enabled === 'true';
    store.setConfig('system.devmode', enabled);
    logLine(enabled ? 'warn' : 'info', `开发者模式：${enabled ? '开启' : '关闭'}`);
    sendJson(res, 200, { ok: true, enabled });
    return true;
  }

  return false;
}
