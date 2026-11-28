/** 保留期清理：原始数据 30 天 → 按天聚合，聚合统计保留 1 年。 */
import { AGGREGATE_RETENTION_DAYS, DAY_MS, RAW_RETENTION_DAYS } from '../schema.mjs';
import { sqlDate } from '../helpers.mjs';

/**
 * 原始数据保留 30 天，按天聚合后删除；聚合统计保留 1 年。
 * 返回清理报告。
 */
export function pruneRetention(store, now = Date.now()) {
  const rawCutoff = now - RAW_RETENTION_DAYS * DAY_MS;
  const aggregateCutoffDate = sqlDate(now - AGGREGATE_RETENTION_DAYS * DAY_MS);
  const daily = store.getConfig('stats.daily', {}) || {};
  const removed = { chat_log: 0, tool_audit: 0, alert_events: 0 };

  const merge = (table, groups) => {
    for (const [date, count] of groups) {
      if (!daily[date]) daily[date] = {};
      daily[date][table] = (Number(daily[date][table]) || 0) + count;
    }
  };

  if (store.kind === 'sqlite') {
    for (const table of Object.keys(removed)) {
      const rows = store.db
        .prepare(`SELECT date(ts / 1000, 'unixepoch') AS d, COUNT(*) AS c FROM ${table} WHERE ts < ? GROUP BY d`)
        .all(rawCutoff);
      merge(table, rows.map((row) => [row.d, Number(row.c)]));
      removed[table] = Number(store.db.prepare(`DELETE FROM ${table} WHERE ts < ?`).run(rawCutoff).changes);
    }
  } else {
    for (const table of Object.keys(removed)) {
      const rows = store.json.tables[table];
      const kept = [];
      const groups = new Map();
      for (const row of rows) {
        if (Number(row.ts) < rawCutoff) {
          const date = sqlDate(Number(row.ts));
          groups.set(date, (groups.get(date) || 0) + 1);
          removed[table] += 1;
        } else {
          kept.push(row);
        }
      }
      merge(table, groups);
      store.json.tables[table] = kept;
    }
  }

  for (const date of Object.keys(daily)) {
    if (date < aggregateCutoffDate) delete daily[date];
  }
  store.setConfig('stats.daily', daily);
  if (store.kind === 'json') store.saveJson();
  const sessionsRemoved = store.cleanupSessions();
  return {
    rawCutoff,
    removed,
    sessionsRemoved,
    aggregateDays: Object.keys(daily).length,
    rawRetentionDays: RAW_RETENTION_DAYS,
    aggregateRetentionDays: AGGREGATE_RETENTION_DAYS,
  };
}
