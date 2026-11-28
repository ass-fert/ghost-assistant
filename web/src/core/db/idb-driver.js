/** IndexedDB 驱动：对象仓库定义来自 ./schema.js。 */
import { DB_NAME, DB_VERSION, STORE_DEFS, STORE_NAMES } from './schema.js';
import { buildIdbRange, cloneValue, compareKeys, keyId, pickKey, reqOf, runTx } from './helpers.js';

export class IdbDriver {
  constructor(database) {
    this.kind = 'idb';
    this.database = database;
  }

  async getAll(name) {
    return runTx(this.database, name, 'readonly', (tx) => reqOf(tx.objectStore(name).getAll()));
  }

  async get(name, key) {
    return runTx(this.database, name, 'readonly', (tx) => reqOf(tx.objectStore(name).get(key)));
  }

  async put(name, record) {
    return runTx(this.database, name, 'readwrite', (tx) => reqOf(tx.objectStore(name).put(record)));
  }

  async putMany(name, records) {
    if (!Array.isArray(records) || records.length === 0) return 0;
    return runTx(this.database, name, 'readwrite', (tx) => {
      const store = tx.objectStore(name);
      for (const record of records) store.put(record);
      return records.length;
    });
  }

  async add(name, record) {
    return runTx(this.database, name, 'readwrite', (tx) => reqOf(tx.objectStore(name).add(record)));
  }

  async remove(name, key) {
    return runTx(this.database, name, 'readwrite', (tx) => reqOf(tx.objectStore(name).delete(key)));
  }

  async removeMany(name, keys) {
    if (!Array.isArray(keys) || keys.length === 0) return 0;
    return runTx(this.database, name, 'readwrite', (tx) => {
      const store = tx.objectStore(name);
      for (const key of keys) store.delete(key);
      return keys.length;
    });
  }

  async clear(name) {
    return runTx(this.database, name, 'readwrite', (tx) => reqOf(tx.objectStore(name).clear()));
  }

  async clearAll() {
    return runTx(this.database, STORE_NAMES, 'readwrite', (tx) => {
      for (const name of STORE_NAMES) tx.objectStore(name).clear();
    });
  }

  /** 打开索引游标逐条读，visitor 返回 false 提前结束；返回实际走访条数。 */
  async each(name, indexName, lower, upper, options, visitor) {
    const { direction = 'next', limit = Infinity } = options ?? {};
    if (lower !== undefined && lower !== null && upper !== undefined && upper !== null && compareKeys(lower, upper) > 0) {
      return 0;
    }
    return runTx(this.database, name, 'readonly', (tx) => new Promise((resolve, reject) => {
      const store = tx.objectStore(name);
      const source = indexName ? store.index(indexName) : store;
      const range = buildIdbRange(lower, upper);
      let visited = 0;
      let request;
      try {
        request = source.openCursor(range, direction);
      } catch (error) {
        reject(error);
        return;
      }
      request.onerror = () => reject(request.error ?? new Error('索引游标读取失败'));
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor || visited >= limit) {
          resolve(visited);
          return;
        }
        visited += 1;
        let stop = false;
        try {
          stop = visitor(cursor.value) === false;
        } catch (error) {
          reject(error);
          return;
        }
        if (stop || visited >= limit) {
          resolve(visited);
          return;
        }
        cursor.continue();
      };
    }));
  }
}

export function openIdb() {
  return new Promise((resolve, reject) => {
    let request;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (error) {
      reject(error);
      return;
    }

    request.onupgradeneeded = () => {
      const database = request.result;
      for (const def of STORE_DEFS) {
        let store;
        if (!database.objectStoreNames.contains(def.name)) {
          store = database.createObjectStore(def.name, {
            keyPath: def.keyPath,
            autoIncrement: Boolean(def.autoIncrement),
          });
        } else {
          store = request.transaction.objectStore(def.name);
        }
        for (const index of def.indexes ?? []) {
          if (!store.indexNames.contains(index.name)) {
            store.createIndex(index.name, index.keyPath, { unique: false });
          }
        }
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('无法打开 IndexedDB'));
    request.onblocked = () => reject(new Error('IndexedDB 升级被其他标签页阻塞'));
  });
}

/** 隐私模式下 open 成功但写入会抛：先做一次写读删自检，失败就回退。 */
export function probeIdb(database) {
  return new Promise((resolve, reject) => {
    let tx;
    try {
      tx = database.transaction('kv', 'readwrite');
    } catch (error) {
      reject(error);
      return;
    }
    const store = tx.objectStore('kv');
    store.put({ key: '__probe__', value: 1 });
    store.delete('__probe__');
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB 写入自检失败'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB 写入自检被中止'));
  });
}

/* ------------------------------------------------------------------ */
/* 回退驱动（localStorage / 纯内存），接口与 IdbDriver 一致             */
/* ------------------------------------------------------------------ */
