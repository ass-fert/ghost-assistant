/**
 * 本地持久化公共入口。
 * 实现拆分在 db/ 下：schema（对象仓库定义）、helpers（通用工具）、
 * idb-driver（IndexedDB）、fallback-driver（localStorage/内存）、index（对外 API）。
 */
export { db } from './db/index.js';
export { STORE_NAMES } from './db/schema.js';
