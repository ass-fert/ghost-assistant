/** config 表：键值配置、管理员口令。 */
import { maskConfigObject, hashPassword, verifyPassword } from '../security.mjs';
import { parseJson, toJsonText } from '../helpers.mjs';

export function getConfig(store, key, fallback = null) {
  const k = String(key);
  if (store.kind === 'sqlite') {
    const row = store.db.prepare('SELECT value FROM config WHERE key = ?').get(k);
    return row ? parseJson(row.value, fallback) : fallback;
  }
  const raw = store.json.tables.config[k];
  return raw === undefined ? fallback : parseJson(raw, fallback);
}

export function setConfig(store, key, value) {
  const k = String(key);
  const text = toJsonText(value);
  if (store.kind === 'sqlite') {
    store.db
      .prepare('INSERT INTO config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(k, text);
  } else {
    store.json.tables.config[k] = text;
    store.saveJson();
  }
  return value;
}

export function deleteConfig(store, key) {
  const k = String(key);
  if (store.kind === 'sqlite') {
    return store.db.prepare('DELETE FROM config WHERE key = ?').run(k).changes > 0;
  }
  const existed = Object.prototype.hasOwnProperty.call(store.json.tables.config, k);
  delete store.json.tables.config[k];
  if (existed) store.saveJson();
  return existed;
}

export function getAllConfig(store) {
  const out = {};
  if (store.kind === 'sqlite') {
    for (const row of store.db.prepare('SELECT key, value FROM config').all()) {
      out[row.key] = parseJson(row.value, null);
    }
  } else {
    for (const [key, raw] of Object.entries(store.json.tables.config)) out[key] = parseJson(raw, null);
  }
  return out;
}

/** 管理端专用：脱敏后的配置。 */
export function getMaskedConfig(store) {
  return { config: maskConfigObject(getAllConfig(store)) };
}

export function setAdminPassword(store, password) {
  const hash = hashPassword(password);
  setConfig(store, 'admin.password_hash', hash);
  return hash;
}

export function hasAdminPassword(store) {
  return typeof getConfig(store, 'admin.password_hash', null) === 'string';
}

export function verifyAdminPassword(store, password) {
  return verifyPassword(password, getConfig(store, 'admin.password_hash', ''));
}
