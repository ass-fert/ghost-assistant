/** localStorage / 内存退化驱动。 */
import { DB_VERSION, FALLBACK_KEY, STORE_BY_NAME, STORE_DEFS } from './schema.js';
import { cloneValue, compareKeys, hasLocalStorage, keyId, pickKey } from './helpers.js';

export class FallbackDriver {
  constructor({ persist = true } = {}) {
    this.persist = Boolean(persist) && hasLocalStorage();
    this.kind = this.persist ? 'localStorage' : 'memory';
    this.data = new Map(STORE_DEFS.map((def) => [def.name, new Map()]));
    this.seq = new Map();
    this.saveTimer = null;
    if (typeof window !== 'undefined') {
      // 关页面前把节流中的写入落盘，避免最后一条配置丢失
      window.addEventListener('pagehide', () => this.flush());
    }
  }

  async init() {
    if (this.persist) this.#load();
    return this;
  }

  #map(name) {
    const map = this.data.get(name);
    if (!map) throw new Error(`未知仓库：${name}`);
    return map;
  }

  #load() {
    try {
      const raw = localStorage.getItem(FALLBACK_KEY);
      if (!raw) return;
      const snapshot = JSON.parse(raw);
      for (const def of STORE_DEFS) {
        const rows = Array.isArray(snapshot?.[def.name]) ? snapshot[def.name] : [];
        const map = this.#map(def.name);
        for (const row of rows) {
          if (!row || typeof row !== 'object') continue;
          const key = pickKey(row, def.keyPath);
          if (key === undefined || key === null) continue;
          map.set(keyId(key), row);
        }
      }
      if (snapshot?.seq && typeof snapshot.seq === 'object') {
        for (const [name, value] of Object.entries(snapshot.seq)) {
          if (Number.isFinite(Number(value))) this.seq.set(name, Number(value));
        }
      }
    } catch (error) {
      console.warn('[db] 本地快照损坏，已按空库处理：', error?.message ?? error);
    }
  }

  #scheduleSave() {
    if (!this.persist || this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flush();
    }, 120);
  }

  flush() {
    this.saveTimer = null;
    if (!this.persist) return;
    try {
      const snapshot = { format: 'ghost-db', version: DB_VERSION, seq: Object.fromEntries(this.seq) };
      for (const def of STORE_DEFS) snapshot[def.name] = [...this.#map(def.name).values()];
      localStorage.setItem(FALLBACK_KEY, JSON.stringify(snapshot));
    } catch (error) {
      this.persist = false;
      this.kind = 'memory';
      console.warn('[db] localStorage 写入失败，已切换为内存存储：', error?.message ?? error);
    }
  }

  #bumpSeq(name, key) {
    const def = STORE_BY_NAME.get(name);
    if (!def?.autoIncrement || Array.isArray(key)) return;
    const numeric = Number(key);
    if (!Number.isFinite(numeric)) return;
    this.seq.set(name, Math.max(this.seq.get(name) ?? 0, numeric));
  }

  async getAll(name) {
    return [...this.#map(name).values()].map(cloneValue);
  }

  async get(name, key) {
    return cloneValue(this.#map(name).get(keyId(key)));
  }

  async put(name, record) {
    const def = STORE_BY_NAME.get(name);
    if (!def) throw new Error(`未知仓库：${name}`);
    const key = pickKey(record, def.keyPath);
    if (key === undefined || key === null) throw new Error(`写入失败：${name} 记录缺少主键 ${def.keyPath}`);
    this.#map(name).set(keyId(key), cloneValue(record));
    this.#bumpSeq(name, key);
    this.#scheduleSave();
    return key;
  }

  async putMany(name, records) {
    if (!Array.isArray(records) || records.length === 0) return 0;
    for (const record of records) await this.put(name, record);
    return records.length;
  }

  async add(name, record) {
    const def = STORE_BY_NAME.get(name);
    if (!def) throw new Error(`未知仓库：${name}`);
    const next = cloneValue(record);
    let key = pickKey(next, def.keyPath);
    if (def.autoIncrement && (key === undefined || key === null)) {
      if (Array.isArray(def.keyPath)) throw new Error(`写入失败：${name} 组合主键不支持自增`);
      key = (this.seq.get(name) ?? 0) + 1;
      next[def.keyPath] = key;
    }
    if (key === undefined || key === null) throw new Error(`写入失败：${name} 记录缺少主键 ${def.keyPath}`);
    this.#map(name).set(keyId(key), next);
    this.#bumpSeq(name, key);
    this.#scheduleSave();
    return key;
  }

  async remove(name, key) {
    this.#map(name).delete(keyId(key));
    this.#scheduleSave();
  }

  async removeMany(name, keys) {
    if (!Array.isArray(keys) || keys.length === 0) return 0;
    const map = this.#map(name);
    for (const key of keys) map.delete(keyId(key));
    this.#scheduleSave();
    return keys.length;
  }

  async clear(name) {
    this.#map(name).clear();
    this.seq.set(name, 0);
    this.#scheduleSave();
  }

  async clearAll() {
    for (const def of STORE_DEFS) {
      this.#map(def.name).clear();
      this.seq.set(def.name, 0);
    }
    this.#scheduleSave();
  }

  async each(name, indexName, lower, upper, options, visitor) {
    const { direction = 'next', limit = Infinity } = options ?? {};
    const def = STORE_BY_NAME.get(name);
    if (!def) throw new Error(`未知仓库：${name}`);
    const index = indexName ? (def.indexes ?? []).find((item) => item.name === indexName) : null;
    if (indexName && !index) throw new Error(`未知索引：${name}.${indexName}`);
    const keyPath = index ? index.keyPath : def.keyPath;
    if (lower !== undefined && lower !== null && upper !== undefined && upper !== null && compareKeys(lower, upper) > 0) {
      return 0;
    }

    const rows = [];
    for (const record of this.#map(name).values()) {
      const key = pickKey(record, keyPath);
      if (lower !== undefined && lower !== null && compareKeys(key, lower) < 0) continue;
      if (upper !== undefined && upper !== null && compareKeys(key, upper) > 0) continue;
      rows.push({ record, key });
    }
    rows.sort((a, b) => compareKeys(a.key, b.key));
    if (direction === 'prev') rows.reverse();

    let visited = 0;
    for (const item of rows) {
      if (visited >= limit) break;
      visited += 1;
      if (visitor(cloneValue(item.record)) === false) break;
    }
    return visited;
  }
}
