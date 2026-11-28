/** memory 表：长期记忆与关键词检索。 */
import { clampLimit, clampOffset, norm } from '../helpers.mjs';

export function addMemory(store, { kind = 'note', text, ts = Date.now() } = {}) {
  const row = { ts: Number(ts) || Date.now(), kind: norm(kind) || 'note', text: String(text ?? '').trim() };
  if (!row.text) throw new Error('记忆内容不能为空');

  if (store.kind === 'sqlite') {
    const info = store.db.prepare('INSERT INTO memory (ts, kind, text) VALUES (?, ?, ?)').run(row.ts, row.kind, row.text);
    return { id: Number(info.lastInsertRowid), ...row };
  }

  const id = store.nextId('memory');
  const full = { id, ...row };
  store.json.tables.memory.push(full);
  store.saveJson();
  return full;
}

export function listMemory(store, { limit = 50, offset = 0, q = null, kind = null } = {}) {
  const lim = clampLimit(limit);
  const off = clampOffset(offset);
  const keyword = norm(q);
  const kindFilter = norm(kind);

  if (store.kind === 'sqlite') {
    const where = [];
    const params = [];
    if (kindFilter) {
      where.push('kind = ?');
      params.push(kindFilter);
    }
    if (keyword) {
      where.push('text LIKE ?');
      params.push(`%${keyword}%`);
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = Number(store.db.prepare(`SELECT COUNT(*) AS c FROM memory ${clause}`).get(...params).c);
    const items = store.db
      .prepare(`SELECT * FROM memory ${clause} ORDER BY id DESC LIMIT ? OFFSET ?`)
      .all(...params, lim, off)
      .map((row) => ({ ...row }));
    return { items, total, limit: lim, offset: off };
  }

  let rows = store.json.tables.memory.slice();
  if (kindFilter) rows = rows.filter((row) => row.kind === kindFilter);
  if (keyword) rows = rows.filter((row) => String(row.text).includes(keyword));
  rows.sort((a, b) => b.id - a.id);
  return { items: rows.slice(off, off + lim), total: rows.length, limit: lim, offset: off };
}

export function deleteMemory(store, id) {
  const key = Number(id);
  if (store.kind === 'sqlite') return store.db.prepare('DELETE FROM memory WHERE id = ?').run(key).changes > 0;
  const before = store.json.tables.memory.length;
  store.json.tables.memory = store.json.tables.memory.filter((row) => Number(row.id) !== key);
  if (store.json.tables.memory.length !== before) store.saveJson();
  return store.json.tables.memory.length !== before;
}

/** 关键词长期记忆检索：中文按整串 + 二元片段召回，按命中数排序。 */
export function searchMemory(store, query, limit = 8, { maxScan = 500 } = {}) {
  const text = norm(query);
  if (!text) return [];
  const tokens = new Set();
  for (const part of text.split(/[\s,，。.;；!！?？、:：/\\|]+/)) {
    const p = part.trim();
    if (p.length >= 2) tokens.add(p);
  }
  if (!tokens.size) tokens.add(text);
  const bare = [...tokens];
  for (const token of bare) {
    if (token.length > 2) {
      for (let i = 0; i + 2 <= token.length && tokens.size < 16; i += 1) tokens.add(token.slice(i, i + 2));
    }
  }
  const candidates = listMemory(store, { limit: maxScan, offset: 0 }).items;
  const scored = [];
  for (const row of candidates) {
    let score = 0;
    for (const token of tokens) if (row.text.includes(token)) score += token.length >= 2 ? 2 : 1;
    if (score > 0) scored.push({ ...row, score });
  }
  scored.sort((a, b) => b.score - a.score || Number(b.ts) - Number(a.ts));
  return scored.slice(0, clampLimit(limit, 8, 50));
}
