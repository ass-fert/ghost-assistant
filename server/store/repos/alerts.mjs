/** alert_rules / alert_events 表：告警规则与触发记录。 */
import { randomUUID } from 'node:crypto';
import { clampLimit, clampOffset, norm, parseJson, toJsonText } from '../helpers.mjs';

export function saveAlertRule(store, { id = null, rule = null, json = null, enabled = true } = {}) {
  const ruleId = norm(id) || `rule_${randomUUID().slice(0, 8)}`;
  const payload = rule !== null && rule !== undefined ? rule : json ?? {};
  const text = typeof payload === 'string' ? payload : toJsonText(payload);
  const flag = enabled ? 1 : 0;

  if (store.kind === 'sqlite') {
    store.db
      .prepare(
        `INSERT INTO alert_rules (id, json, enabled) VALUES (?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET json = excluded.json, enabled = excluded.enabled`,
      )
      .run(ruleId, text, flag);
  } else {
    const existing = store.json.tables.alert_rules.find((row) => row.id === ruleId);
    if (existing) {
      existing.json = text;
      existing.enabled = flag;
    } else {
      store.json.tables.alert_rules.push({ id: ruleId, json: text, enabled: flag });
    }
    store.saveJson();
  }
  return { id: ruleId, rule: parseJson(text, payload), enabled: Boolean(flag) };
}

export function listAlertRules(store) {
  if (store.kind === 'sqlite') {
    return store.db
      .prepare('SELECT * FROM alert_rules ORDER BY id ASC')
      .all()
      .map((row) => ({ id: row.id, rule: parseJson(row.json, {}), enabled: Boolean(row.enabled) }));
  }
  return store.json.tables.alert_rules
    .slice()
    .sort((a, b) => String(a.id).localeCompare(String(b.id)))
    .map((row) => ({ id: row.id, rule: parseJson(row.json, {}), enabled: Boolean(row.enabled) }));
}

export function getAlertRule(store, id) {
  return listAlertRules(store).find((row) => row.id === String(id)) ?? null;
}

export function deleteAlertRule(store, id) {
  const key = String(id);
  if (store.kind === 'sqlite') return store.db.prepare('DELETE FROM alert_rules WHERE id = ?').run(key).changes > 0;
  const before = store.json.tables.alert_rules.length;
  store.json.tables.alert_rules = store.json.tables.alert_rules.filter((row) => row.id !== key);
  if (store.json.tables.alert_rules.length !== before) store.saveJson();
  return store.json.tables.alert_rules.length !== before;
}

export function addAlertEvent(store, { ruleId = null, deviceId = null, msg, severity = 'warning', ts = Date.now() } = {}) {
  const row = {
    ts: Number(ts) || Date.now(),
    rule_id: ruleId === null ? null : String(ruleId),
    device_id: deviceId === null ? null : String(deviceId),
    msg: String(msg ?? '').trim(),
    severity: norm(severity) || 'warning',
  };
  if (!row.msg) throw new Error('告警内容不能为空');

  if (store.kind === 'sqlite') {
    const info = store.db
      .prepare('INSERT INTO alert_events (ts, rule_id, device_id, msg, severity) VALUES (?, ?, ?, ?, ?)')
      .run(row.ts, row.rule_id, row.device_id, row.msg, row.severity);
    return { id: Number(info.lastInsertRowid), ...row };
  }

  const id = store.nextId('alert_events');
  const full = { id, ...row };
  store.json.tables.alert_events.push(full);
  store.saveJson();
  return full;
}

export function listAlertEvents(store, { limit = 50, offset = 0, severity = null, deviceId = null } = {}) {
  const lim = clampLimit(limit);
  const off = clampOffset(offset);
  const sev = norm(severity);
  const dev = norm(deviceId);

  if (store.kind === 'sqlite') {
    const where = [];
    const params = [];
    if (sev) {
      where.push('severity = ?');
      params.push(sev);
    }
    if (dev) {
      where.push('device_id = ?');
      params.push(dev);
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = Number(store.db.prepare(`SELECT COUNT(*) AS c FROM alert_events ${clause}`).get(...params).c);
    const items = store.db
      .prepare(`SELECT * FROM alert_events ${clause} ORDER BY id DESC LIMIT ? OFFSET ?`)
      .all(...params, lim, off)
      .map((row) => ({ ...row }));
    return { items, total, limit: lim, offset: off };
  }

  let rows = store.json.tables.alert_events.slice();
  if (sev) rows = rows.filter((row) => row.severity === sev);
  if (dev) rows = rows.filter((row) => row.device_id === dev);
  rows.sort((a, b) => b.id - a.id);
  return { items: rows.slice(off, off + lim), total: rows.length, limit: lim, offset: off };
}
