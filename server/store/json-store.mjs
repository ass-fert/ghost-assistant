/** JSON 退化后端的加载/归一化/落盘。 */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { AUTO_TABLES, TABLE_SPECS } from './schema.mjs';
import { toJsonText } from './helpers.mjs';

/**
 * 把任意历史格式（数组/对象/导出快照）归一化为内部结构：
 * { seq: {table: number}, tables: {table: array|map} }
 */
export function normalizeJson(raw) {
  const state = { seq: {}, tables: {} };
  const source = raw?.tables && typeof raw.tables === 'object' ? raw.tables : raw ?? {};

  for (const [table, spec] of Object.entries(TABLE_SPECS)) {
    const value = source[table];
    if (table === 'config') {
      // 兼容导出格式（数组）与内部格式（key -> JSON 文本 对象）。
      if (Array.isArray(value)) {
        const map = {};
        for (const row of value) {
          if (row && typeof row.key === 'string') {
            map[row.key] = typeof row.value === 'string' ? row.value : toJsonText(row.value);
          }
        }
        state.tables.config = map;
      } else if (value && typeof value === 'object') {
        state.tables.config = { ...value };
      } else {
        state.tables.config = {};
      }
    } else if (table === 'devices_mirror' || table === 'plugins_mirror' || table === 'sessions') {
      if (Array.isArray(value)) {
        const map = {};
        for (const row of value) if (row && typeof row === 'object') map[row[spec.pk]] = { ...row };
        state.tables[table] = map;
      } else if (value && typeof value === 'object') {
        state.tables[table] = { ...value };
      } else {
        state.tables[table] = {};
      }
    } else {
      state.tables[table] = Array.isArray(value) ? value.map((row) => ({ ...row })) : [];
    }
    state.seq[table] = Number(raw?.seq?.[table]) || 0;
  }

  for (const table of AUTO_TABLES) {
    const rows = state.tables[table];
    const maxId = rows.reduce((max, row) => Math.max(max, Number(row.id) || 0), 0);
    state.seq[table] = Math.max(state.seq[table], maxId);
  }
  return state;
}

/** 读取 JSON 库；损坏文件会重命名备份后返回空库。 */
export function loadJson(path) {
  if (existsSync(path)) {
    try {
      return normalizeJson(JSON.parse(readFileSync(path, 'utf8')));
    } catch (error) {
      const backup = `${path}.corrupt-${Date.now()}`;
      try {
        renameSync(path, backup);
      } catch {
        /* 忽略备份失败 */
      }
      console.warn(`[store] JSON 数据损坏，已备份到 ${backup}：${error.message}`);
    }
  }
  return normalizeJson({});
}

/** 原子写：先写 .tmp 再 rename。 */
export function saveJson(path, state) {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(state), 'utf8');
  renameSync(tmp, path);
}
