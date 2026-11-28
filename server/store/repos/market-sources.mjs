/** market_sources 表：自定义插件市场源。 */
import { randomUUID } from 'node:crypto';
import { norm } from '../helpers.mjs';

export function saveMarketSource(store, { id = null, name = '', url, official = false } = {}) {
  const sourceId = norm(id) || `src_${randomUUID().slice(0, 8)}`;
  const row = {
    id: sourceId,
    name: norm(name) || sourceId,
    url: String(url ?? '').trim(),
    official: official ? 1 : 0,
  };
  if (!/^https?:\/\//i.test(row.url)) throw new Error('市场地址必须是 http(s) URL');

  if (store.kind === 'sqlite') {
    store.db
      .prepare(
        `INSERT INTO market_sources (id, name, url, official) VALUES (?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, url = excluded.url, official = excluded.official`,
      )
      .run(row.id, row.name, row.url, row.official);
  } else {
    const existing = store.json.tables.market_sources.find((item) => item.id === sourceId);
    if (existing) Object.assign(existing, row);
    else store.json.tables.market_sources.push(row);
    store.saveJson();
  }
  return { ...row, official: Boolean(row.official) };
}

export function listMarketSources(store) {
  if (store.kind === 'sqlite') {
    return store.db
      .prepare('SELECT * FROM market_sources ORDER BY official DESC, id ASC')
      .all()
      .map((row) => ({ ...row, official: Boolean(row.official) }));
  }
  return store.json.tables.market_sources
    .slice()
    .sort((a, b) => Number(b.official) - Number(a.official) || String(a.id).localeCompare(String(b.id)))
    .map((row) => ({ ...row, official: Boolean(row.official) }));
}

export function deleteMarketSource(store, id) {
  const key = String(id);
  if (store.kind === 'sqlite') return store.db.prepare('DELETE FROM market_sources WHERE id = ?').run(key).changes > 0;
  const before = store.json.tables.market_sources.length;
  store.json.tables.market_sources = store.json.tables.market_sources.filter((row) => row.id !== key);
  if (store.json.tables.market_sources.length !== before) store.saveJson();
  return store.json.tables.market_sources.length !== before;
}
