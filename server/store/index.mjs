/** 数据层入口：打开 SQLite（优先）或 JSON（退化），并装配 Store 门面。 */
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from './facade.mjs';
import { loadJson } from './json-store.mjs';
import { openSqlite } from './sqlite.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

export const DEFAULT_DATA_DIR = resolve(HERE, '..', 'data');

/**
 * 打开数据层。
 * @param {object} options
 * @param {string} [options.dataDir] 数据目录，默认 server/data
 * @param {string} [options.engine]  'sqlite' | 'json'，用于测试或强制退化
 */
export async function openStore(options = {}) {
  const dataDir = resolve(options.dataDir ?? process.env.GHOST_DATA_DIR ?? DEFAULT_DATA_DIR);
  mkdirSync(dataDir, { recursive: true });

  let db = null;
  let kind = 'json';
  let path = resolve(options.jsonPath ?? join(dataDir, 'store.json'));

  if (options.engine !== 'json') {
    const dbPath = resolve(options.dbPath ?? join(dataDir, 'ghost.db'));
    try {
      db = await openSqlite(dbPath);
      kind = 'sqlite';
      path = dbPath;
    } catch (error) {
      if (db) {
        try {
          db.close();
        } catch {
          /* 忽略 */
        }
        db = null;
      }
      console.warn(`[store] node:sqlite 不可用，退化为 JSON：${error.message}`);
      kind = 'json';
      path = resolve(options.jsonPath ?? join(dataDir, 'store.json'));
    }
  }

  const store = new Store({ kind, path, db, dataDir });
  if (kind === 'json') store.json = loadJson(path);
  if (!store.getConfig('stats.daily', null)) {
    store.setConfig('stats.daily', {});
  }
  return store;
}

export { Store };
export {
  DAY_MS,
  RAW_RETENTION_DAYS,
  AGGREGATE_RETENTION_DAYS,
} from './schema.mjs';
export {
  hashPassword,
  verifyPassword,
  isSensitiveKey,
  maskConfigValue,
  maskConfigObject,
} from './security.mjs';
