/** chat_log 表：对话记录。 */
import { clampLimit, clampOffset, norm, parseJson, toJsonText } from '../helpers.mjs';

function parseMeta(meta) {
  if (meta === null || meta === undefined) return null;
  if (typeof meta !== 'string') return meta;
  return parseJson(meta, meta);
}

function parseRow(row) {
  return { ...row, meta: parseMeta(row.meta) };
}

export function addChat(store, { role, text, meta = null, ts = Date.now() } = {}) {
  const row = {
    ts: Number(ts) || Date.now(),
    role: norm(role) || 'assistant',
    text: String(text ?? ''),
    meta: meta === null || meta === undefined ? null : typeof meta === 'string' ? meta : toJsonText(meta),
  };
  if (!row.text) throw new Error('text 不能为空');

  if (store.kind === 'sqlite') {
    const result = store.db
      .prepare('INSERT INTO chat_log (ts, role, text, meta) VALUES (?, ?, ?, ?)')
      .run(row.ts, row.role, row.text, row.meta);
    return { id: Number(result.lastInsertRowid), ...row, meta: parseMeta(row.meta) };
  }

  const id = store.nextId('chat_log');
  const full = { id, ...row };
  store.json.tables.chat_log.push(full);
  store.saveJson();
  return { ...full, meta: parseMeta(full.meta) };
}

export function listChat(store, { limit = 50, offset = 0, role = null, q = null, since = null, until = null } = {}) {
  const lim = clampLimit(limit);
  const off = clampOffset(offset);
  const keyword = norm(q);
  const roleFilter = norm(role);

  if (store.kind === 'sqlite') {
    const where = [];
    const params = [];
    if (roleFilter) {
      where.push('role = ?');
      params.push(roleFilter);
    }
    if (keyword) {
      where.push('text LIKE ?');
      params.push(`%${keyword}%`);
    }
    if (since) {
      where.push('ts >= ?');
      params.push(Number(since));
    }
    if (until) {
      where.push('ts <= ?');
      params.push(Number(until));
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = Number(store.db.prepare(`SELECT COUNT(*) AS c FROM chat_log ${clause}`).get(...params).c);
    const items = store.db
      .prepare(`SELECT * FROM chat_log ${clause} ORDER BY id DESC LIMIT ? OFFSET ?`)
      .all(...params, lim, off)
      .map(parseRow);
    return { items, total, limit: lim, offset: off };
  }

  let rows = store.json.tables.chat_log.slice();
  if (roleFilter) rows = rows.filter((row) => row.role === roleFilter);
  if (keyword) rows = rows.filter((row) => String(row.text).includes(keyword));
  if (since) rows = rows.filter((row) => Number(row.ts) >= Number(since));
  if (until) rows = rows.filter((row) => Number(row.ts) <= Number(until));
  rows.sort((a, b) => b.id - a.id);
  return { items: rows.slice(off, off + lim).map(parseRow), total: rows.length, limit: lim, offset: off };
}

export function clearChat(store) {
  if (store.kind === 'sqlite') return store.db.prepare('DELETE FROM chat_log').run().changes;
  const n = store.json.tables.chat_log.length;
  store.json.tables.chat_log = [];
  store.saveJson();
  return n;
}
