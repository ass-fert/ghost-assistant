/** devices_mirror 表：平板端设备快照。 */
import { norm, parseJson, toJsonText } from '../helpers.mjs';

export function upsertDevice(store, deviceId, device, ts = Date.now()) {
  const id = norm(deviceId ?? device?.deviceId);
  if (!id) throw new Error('deviceId 不能为空');
  const json = typeof device === 'string' ? device : toJsonText(device ?? {});
  const stamp = Number(ts) || Date.now();

  if (store.kind === 'sqlite') {
    store.db
      .prepare(
        `INSERT INTO devices_mirror (device_id, json, ts) VALUES (?, ?, ?)
         ON CONFLICT(device_id) DO UPDATE SET json = excluded.json, ts = excluded.ts`,
      )
      .run(id, json, stamp);
  } else {
    store.json.tables.devices_mirror[id] = { device_id: id, json, ts: stamp };
    store.saveJson();
  }
  return { device_id: id, device: parseJson(json, device), ts: stamp };
}

export function listDevices(store) {
  if (store.kind === 'sqlite') {
    return store.db
      .prepare('SELECT * FROM devices_mirror ORDER BY device_id ASC')
      .all()
      .map((row) => ({ device_id: row.device_id, device: parseJson(row.json, {}), ts: row.ts }));
  }
  return Object.values(store.json.tables.devices_mirror)
    .slice()
    .sort((a, b) => String(a.device_id).localeCompare(String(b.device_id)))
    .map((row) => ({ device_id: row.device_id, device: parseJson(row.json, {}), ts: row.ts }));
}

export function getDevice(store, deviceId) {
  return listDevices(store).find((row) => row.device_id === String(deviceId)) ?? null;
}

export function deleteDevice(store, deviceId) {
  const id = String(deviceId);
  if (store.kind === 'sqlite') return store.db.prepare('DELETE FROM devices_mirror WHERE device_id = ?').run(id).changes > 0;
  const existed = Object.prototype.hasOwnProperty.call(store.json.tables.devices_mirror, id);
  delete store.json.tables.devices_mirror[id];
  if (existed) store.saveJson();
  return existed;
}
