/** db 内部工具：克隆、时间、主键、事务、索引范围。 */

export const cloneValue = (value) => {
  if (value === null || typeof value !== 'object') return value;
  try {
    if (typeof structuredClone === 'function') return structuredClone(value);
  } catch {
    /* 含函数等不可克隆字段时退回 JSON */
  }
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return value;
  }
};

/** 时间戳归一：非正数 / NaN / 空值一律取当前时间。 */
export function toTs(value, fallback = Date.now()) {
  const numeric = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : fallback;
}

export function toLimit(value, fallback, max = 5000) {
  const numeric = Math.floor(Number(value));
  if (!Number.isFinite(numeric) || numeric <= 0) return fallback;
  return Math.min(numeric, max);
}

export const round3 = (value) => (Number.isFinite(value) ? Math.round(value * 1000) / 1000 : null);

export function makeId(prefix) {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

export function pickKey(record, keyPath) {
  if (Array.isArray(keyPath)) return keyPath.map((name) => record?.[name]);
  return record?.[keyPath];
}

export function keyId(key) {
  return Array.isArray(key) ? JSON.stringify(key) : String(key);
}

export function compareScalar(a, b) {
  if (a === b) return 0;
  if (a === undefined || a === null) return -1;
  if (b === undefined || b === null) return 1;
  if (typeof a === 'number' && typeof b === 'number') return a < b ? -1 : 1;
  const left = String(a);
  const right = String(b);
  return left < right ? -1 : left > right ? 1 : 0;
}

/** 索引键比较：组合键逐段比较，供回退实现过滤与排序。 */
export function compareKeys(a, b) {
  if (Array.isArray(a) || Array.isArray(b)) {
    const left = Array.isArray(a) ? a : [a];
    const right = Array.isArray(b) ? b : [b];
    const length = Math.max(left.length, right.length);
    for (let i = 0; i < length; i += 1) {
      const result = compareScalar(left[i], right[i]);
      if (result !== 0) return result;
    }
    return 0;
  }
  return compareScalar(a, b);
}

export function hasIndexedDb() {
  try {
    return typeof indexedDB !== 'undefined' && indexedDB !== null;
  } catch {
    return false;
  }
}

export function hasLocalStorage() {
  try {
    if (typeof localStorage === 'undefined' || !localStorage) return false;
    const probe = '__ghost_db_probe__';
    localStorage.setItem(probe, '1');
    localStorage.removeItem(probe);
    return true;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* IndexedDB 驱动                                                      */
/* ------------------------------------------------------------------ */

export function reqOf(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB 请求失败'));
  });
}

/**
 * 事务包装：等待 fn 里的请求全部成功「且」事务提交后才 resolve。
 * 两个条件都要等，避免事务提前提交导致结果丢失。
 */
export function runTx(database, names, mode, fn) {
  return new Promise((resolve, reject) => {
    let tx;
    try {
      tx = database.transaction(names, mode);
    } catch (error) {
      reject(error);
      return;
    }
    let txDone = false;
    let fnDone = false;
    let value;
    let failed = null;

    const settle = () => {
      if (failed) {
        reject(failed);
        return;
      }
      if (txDone && fnDone) resolve(value);
    };

    tx.oncomplete = () => {
      txDone = true;
      settle();
    };
    tx.onerror = () => {
      failed = failed ?? tx.error ?? new Error('数据库事务失败');
    };
    tx.onabort = () => {
      failed = failed ?? tx.error ?? new Error('数据库事务被中止');
      txDone = true;
      settle();
    };

    Promise.resolve()
      .then(() => fn(tx))
      .then((result) => {
        value = result;
        fnDone = true;
        settle();
      })
      .catch((error) => {
        failed = failed ?? error;
        try {
          tx.abort();
        } catch {
          /* 事务可能已结束 */
        }
      });
  });
}

export function buildIdbRange(lower, upper) {
  const hasLower = lower !== undefined && lower !== null;
  const hasUpper = upper !== undefined && upper !== null;
  if (hasLower && hasUpper) return IDBKeyRange.bound(lower, upper);
  if (hasLower) return IDBKeyRange.lowerBound(lower);
  if (hasUpper) return IDBKeyRange.upperBound(upper);
  return null;
}

