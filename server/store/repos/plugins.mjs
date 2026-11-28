/** plugins_mirror 表：平板端已安装插件快照。 */
import { norm, parseJson, toJsonText } from '../helpers.mjs';

export function upsertPlugin(store, id, plugin, ts = Date.now()) {
  const key = norm(id ?? plugin?.id);
  if (!key) throw new Error('plugin id 不能为空');
  const json = typeof plugin === 'string' ? plugin : toJsonText(plugin ?? {});
  const stamp = Number(ts) || Date.now();

  if (store.kind === 'sqlite') {
    store.db
      .prepare(
        `INSERT INTO plugins_mirror (id, json, ts) VALUES (?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET json = excluded.json, ts = excluded.ts`,
      )
      .run(key, json, stamp);
  } else {
    store.json.tables.plugins_mirror[key] = { id: key, json, ts: stamp };
    store.saveJson();
  }
  return { id: key, plugin: parseJson(json, plugin), ts: stamp };
}

export function listPlugins(store) {
  if (store.kind === 'sqlite') {
    return store.db
      .prepare('SELECT * FROM plugins_mirror ORDER BY id ASC')
      .all()
      .map((row) => ({ id: row.id, plugin: parseJson(row.json, {}), ts: row.ts }));
  }
  return Object.values(store.json.tables.plugins_mirror)
    .slice()
    .sort((a, b) => String(a.id).localeCompare(String(b.id)))
    .map((row) => ({ id: row.id, plugin: parseJson(row.json, {}), ts: row.ts }));
}

export function getPlugin(store, id) {
  return listPlugins(store).find((row) => row.id === String(id)) ?? null;
}

export function deletePlugin(store, id) {
  const key = String(id);
  if (store.kind === 'sqlite') return store.db.prepare('DELETE FROM plugins_mirror WHERE id = ?').run(key).changes > 0;
  const existed = Object.prototype.hasOwnProperty.call(store.json.tables.plugins_mirror, key);
  delete store.json.tables.plugins_mirror[key];
  if (existed) store.saveJson();
  return existed;
}
