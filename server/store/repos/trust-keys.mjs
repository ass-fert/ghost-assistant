/** trust_keys 表：插件签名公钥。 */
import { norm } from '../helpers.mjs';

export function addTrustKey(store, { keyId, key_id = null, pem, name = '', addedAt = Date.now() } = {}) {
  const id = norm(keyId ?? key_id);
  if (!id) throw new Error('key_id 不能为空');
  const pemText = String(pem ?? '').trim();
  if (!pemText.includes('BEGIN PUBLIC KEY')) throw new Error('仅接受 PEM 公钥');
  const row = { key_id: id, pem: pemText, name: norm(name), added_at: Number(addedAt) || Date.now() };

  if (store.kind === 'sqlite') {
    store.db
      .prepare(
        `INSERT INTO trust_keys (key_id, pem, name, added_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(key_id) DO UPDATE SET pem = excluded.pem, name = excluded.name, added_at = excluded.added_at`,
      )
      .run(row.key_id, row.pem, row.name, row.added_at);
  } else {
    const existing = store.json.tables.trust_keys.find((item) => item.key_id === id);
    if (existing) Object.assign(existing, row);
    else store.json.tables.trust_keys.push(row);
    store.saveJson();
  }
  return { ...row };
}

export function listTrustKeys(store) {
  if (store.kind === 'sqlite') {
    return store.db.prepare('SELECT * FROM trust_keys ORDER BY added_at DESC').all().map((row) => ({ ...row }));
  }
  return store.json.tables.trust_keys
    .slice()
    .sort((a, b) => Number(b.added_at) - Number(a.added_at))
    .map((row) => ({ ...row }));
}

export function getTrustKey(store, keyId) {
  return listTrustKeys(store).find((row) => row.key_id === String(keyId)) ?? null;
}

export function deleteTrustKey(store, keyId) {
  const id = String(keyId);
  if (store.kind === 'sqlite') return store.db.prepare('DELETE FROM trust_keys WHERE key_id = ?').run(id).changes > 0;
  const before = store.json.tables.trust_keys.length;
  store.json.tables.trust_keys = store.json.tables.trust_keys.filter((row) => row.key_id !== id);
  if (store.json.tables.trust_keys.length !== before) store.saveJson();
  return store.json.tables.trust_keys.length !== before;
}
