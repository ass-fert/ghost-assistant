/** 整库导出 / 导入（后台备份与恢复）。 */
import { TABLE_SPECS } from '../schema.mjs';
import { toJsonText } from '../helpers.mjs';
import { normalizeJson } from '../json-store.mjs';

export function exportAll(store) {
  const tables = {};
  for (const table of Object.keys(TABLE_SPECS)) {
    if (store.kind === 'sqlite') {
      tables[table] = store.db.prepare(`SELECT * FROM ${table}`).all().map((row) => ({ ...row }));
    } else if (table === 'config') {
      tables.config = Object.entries(store.json.tables.config).map(([key, value]) => ({ key, value }));
    } else if (table === 'devices_mirror' || table === 'plugins_mirror' || table === 'sessions') {
      tables[table] = Object.values(store.json.tables[table]).map((row) => ({ ...row }));
    } else {
      tables[table] = store.json.tables[table].map((row) => ({ ...row }));
    }
  }
  return {
    schema: 'ghost-store',
    version: 1,
    engine: store.kind,
    exportedAt: new Date().toISOString(),
    tables,
  };
}

/** 整体替换导入。模式目前支持 replace。 */
export function importAll(store, payload, { mode = 'replace' } = {}) {
  if (mode !== 'replace') throw new Error('仅支持 replace 模式');
  if (!payload || typeof payload !== 'object') throw new Error('导入数据格式不正确');
  const source = payload.tables && typeof payload.tables === 'object' ? payload.tables : payload;
  const normalized = {};
  for (const [table, spec] of Object.entries(TABLE_SPECS)) {
    const rows = source[table];
    if (rows === undefined || rows === null) {
      normalized[table] = [];
      continue;
    }
    if (!Array.isArray(rows)) throw new Error(`表 ${table} 必须是数组`);
    normalized[table] = rows.map((row) => {
      if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error(`表 ${table} 的数据行不合法`);
      const out = {};
      for (const column of spec.columns) {
        if (Object.prototype.hasOwnProperty.call(row, column)) out[column] = row[column];
      }
      if (spec.auto && out.id !== undefined) out.id = Number(out.id);
      if (table === 'config') {
        if (typeof out.key !== 'string' || !out.key) throw new Error('config 行缺少 key');
        if (typeof out.value !== 'string') out.value = toJsonText(out.value);
      }
      return out;
    });
  }

  if (store.kind === 'sqlite') {
    store.db.exec('BEGIN');
    try {
      for (const table of Object.keys(TABLE_SPECS)) {
        store.db.prepare(`DELETE FROM ${table}`).run();
        const spec = TABLE_SPECS[table];
        for (const row of normalized[table]) {
          const columns = spec.columns.filter((column) => row[column] !== undefined);
          if (!columns.length) continue;
          const placeholders = columns.map(() => '?').join(', ');
          store.db
            .prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${placeholders})`)
            .run(...columns.map((column) => row[column]));
        }
      }
      store.db.exec('COMMIT');
    } catch (error) {
      try {
        store.db.exec('ROLLBACK');
      } catch {
        /* 忽略回滚失败 */
      }
      throw error;
    }
  } else {
    store.json = normalizeJson({ seq: {}, tables: normalized });
    store.saveJson();
  }
  return { ok: true, engine: store.kind, counts: store.counts() };
}
