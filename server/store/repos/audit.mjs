/** tool_audit 表：Agent 工具调用审计。 */
import { clampLimit, clampOffset, norm, parseJson, toJsonText } from '../helpers.mjs';

export function addAudit(store, { tool, args = null, result = null, source = 'agent', durationMs = 0, ts = Date.now() } = {}) {
  const row = {
    ts: Number(ts) || Date.now(),
    tool: norm(tool) || 'unknown',
    args: args === null || args === undefined ? null : typeof args === 'string' ? args : toJsonText(args),
    result: result === null || result === undefined ? null : typeof result === 'string' ? result : toJsonText(result),
    source: norm(source) || 'agent',
    duration_ms: Math.max(0, Math.trunc(Number(durationMs) || 0)),
  };

  if (store.kind === 'sqlite') {
    const info = store.db
      .prepare('INSERT INTO tool_audit (ts, tool, args, result, source, duration_ms) VALUES (?, ?, ?, ?, ?, ?)')
      .run(row.ts, row.tool, row.args, row.result, row.source, row.duration_ms);
    return { id: Number(info.lastInsertRowid), ...row };
  }

  const id = store.nextId('tool_audit');
  const full = { id, ...row };
  store.json.tables.tool_audit.push(full);
  store.saveJson();
  return full;
}

export function listAudit(store, { limit = 50, offset = 0, tool = null, source = null, q = null } = {}) {
  const lim = clampLimit(limit);
  const off = clampOffset(offset);
  const keyword = norm(q);
  const toolFilter = norm(tool);
  const sourceFilter = norm(source);

  if (store.kind === 'sqlite') {
    const where = [];
    const params = [];
    if (toolFilter) {
      where.push('tool = ?');
      params.push(toolFilter);
    }
    if (sourceFilter) {
      where.push('source = ?');
      params.push(sourceFilter);
    }
    if (keyword) {
      where.push('(tool LIKE ? OR args LIKE ? OR result LIKE ?)');
      params.push(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`);
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = Number(store.db.prepare(`SELECT COUNT(*) AS c FROM tool_audit ${clause}`).get(...params).c);
    const items = store.db
      .prepare(`SELECT * FROM tool_audit ${clause} ORDER BY id DESC LIMIT ? OFFSET ?`)
      .all(...params, lim, off)
      .map((row) => ({ ...row, args: parseJson(row.args, row.args), result: parseJson(row.result, row.result) }));
    return { items, total, limit: lim, offset: off };
  }

  let rows = store.json.tables.tool_audit.slice();
  if (toolFilter) rows = rows.filter((row) => row.tool === toolFilter);
  if (sourceFilter) rows = rows.filter((row) => row.source === sourceFilter);
  if (keyword) {
    rows = rows.filter((row) =>
      [row.tool, row.args, row.result].some((v) => String(v ?? '').includes(keyword)),
    );
  }
  rows.sort((a, b) => b.id - a.id);
  return {
    items: rows.slice(off, off + lim).map((row) => ({
      ...row,
      args: parseJson(row.args, row.args),
      result: parseJson(row.result, row.result),
    })),
    total: rows.length,
    limit: lim,
    offset: off,
  };
}
