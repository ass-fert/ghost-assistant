/** 数据层门面：驱动选择与对外 API。 */
import { DB_VERSION, DAY_MS, HOUR_MS, MAX_TS, MIN_TS, RAW_QUERY_LIMIT, SENSOR_THROTTLE_MS, STORE_NAMES } from './schema.js';
import { cloneValue, hasIndexedDb, keyId, makeId, round3, toLimit, toTs } from './helpers.js';
import { IdbDriver, openIdb, probeIdb } from './idb-driver.js';
import { FallbackDriver } from './fallback-driver.js';

/* ------------------------------------------------------------------ */
/* 驱动选择                                                            */
/* ------------------------------------------------------------------ */

let driver = null;
let initPromise = null;

/** 把索引游标结果收集成数组（内存上限由 limit 控制）。 */
async function collect(database, name, indexName, lower, upper, options) {
  const rows = [];
  await database.each(name, indexName, lower, upper, options, (record) => {
    rows.push(record);
  });
  return rows;
}

async function ensureDriver() {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    if (hasIndexedDb()) {
      try {
        const database = await openIdb();
        await probeIdb(database);
        database.onversionchange = () => database.close();
        driver = new IdbDriver(database);
        return driver;
      } catch (error) {
        console.warn('[db] IndexedDB 不可用，回退到本地存储：', error?.message ?? error);
      }
    }
    driver = new FallbackDriver();
    return driver.init();
  })().catch((error) => {
    // 连回退初始化都失败时退为纯内存，保证接口始终可用
    console.warn('[db] 存储初始化失败，改用内存：', error?.message ?? error);
    driver = new FallbackDriver({ persist: false });
    return driver.init();
  });
  return initPromise;
}

/** 同一设备字段最近一次的写入，用于 1 秒节流（进程内）。 */
const sensorThrottle = new Map();

async function readConfigObject(database) {
  const rows = await database.getAll('config');
  const config = {};
  for (const row of rows) {
    if (row && typeof row === 'object' && row.key !== undefined) config[row.key] = row.value;
  }
  return config;
}

async function readKvObject(database) {
  const rows = await database.getAll('kv');
  const values = {};
  for (const row of rows) {
    if (row && typeof row === 'object' && row.key !== undefined) values[row.key] = row.value;
  }
  return values;
}

/* ------------------------------------------------------------------ */
/* 对外接口                                                            */
/* ------------------------------------------------------------------ */

export const db = {
  /** 当前实际使用的后端：idb / localStorage / memory（init 之前为 null）。 */
  get backend() {
    return driver?.kind ?? null;
  },

  async init() {
    const active = await ensureDriver();
    return { backend: active.kind, version: DB_VERSION, stores: [...STORE_NAMES] };
  },

  /* ---------------- 配置 ---------------- */

  async getConfig(key, fallback) {
    const active = await ensureDriver();
    const row = await active.get('config', String(key));
    return row ? cloneValue(row.value) : fallback;
  },

  /** 浅合并写入，整体持久化；返回合并后的完整配置。 */
  async setConfig(patch) {
    const active = await ensureDriver();
    if (!patch || typeof patch !== 'object') throw new Error('setConfig 需要一个对象');
    const current = await readConfigObject(active);
    const merged = { ...current, ...patch };
    const rows = Object.entries(merged)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => ({ key, value }));
    await active.putMany('config', rows);
    const removed = Object.keys(current).filter((key) => merged[key] === undefined);
    if (removed.length) await active.removeMany('config', removed);
    return merged;
  },

  /* ---------------- 设备 ---------------- */

  async listDevices() {
    const active = await ensureDriver();
    const rows = await active.getAll('devices');
    return rows.sort((a, b) => String(a?.deviceId ?? '').localeCompare(String(b?.deviceId ?? '')));
  },

  async putDevice(device) {
    const active = await ensureDriver();
    if (!device || typeof device !== 'object' || !device.deviceId) {
      throw new Error('putDevice 需要带 deviceId 的设备对象');
    }
    const record = { ...cloneValue(device), deviceId: String(device.deviceId), updatedAt: Date.now() };
    await active.put('devices', record);
    return record;
  },

  async replaceDevices(devices) {
    const active = await ensureDriver();
    const list = (Array.isArray(devices) ? devices : [])
      .filter((device) => device && typeof device === 'object' && device.deviceId)
      .map((device) => ({ ...cloneValue(device), deviceId: String(device.deviceId), updatedAt: Date.now() }));
    await active.clear('devices');
    await active.putMany('devices', list);
    return list.length;
  },

  /* ---------------- 对话 ---------------- */

  async appendChat({ role, text, ts, meta } = {}) {
    const active = await ensureDriver();
    const record = {
      role: String(role ?? 'user'),
      text: String(text ?? ''),
      ts: toTs(ts),
      meta: meta ?? null,
    };
    const id = await active.add('chat', record);
    return { id, ...record };
  },

  /** 合并流式句子时更新同一条记录，避免历史里出现重复行。 */
  async updateChat(id, text) {
    const active = await ensureDriver();
    if (id === undefined || id === null) return false;
    const record = await active.get('chat', id);
    if (!record) return false;
    record.text = String(text ?? '');
    await active.put('chat', record);
    return true;
  },

  /** 最近 limit 条，返回按时间升序（老 → 新）；before 为时间戳上界（不含）。 */
  async listChat({ limit = 200, before } = {}) {
    const active = await ensureDriver();
    const cap = toLimit(limit, 200, 5000);
    const beforeTs = Number(before);
    const upper = Number.isFinite(beforeTs) ? beforeTs - 1 : null;
    const rows = await collect(active, 'chat', 'by_ts', null, upper, { direction: 'prev', limit: cap });
    return rows.reverse();
  },

  /* ---------------- 审计 ---------------- */

  async appendAudit(entry) {
    const active = await ensureDriver();
    const record = { ...(entry && typeof entry === 'object' ? cloneValue(entry) : {}), ts: toTs(entry?.ts) };
    delete record.id;
    const id = await active.add('audit', record);
    return { id, ...record };
  },

  /** 审计列表按时间倒序（新 → 老）。 */
  async listAudit({ limit = 200 } = {}) {
    const active = await ensureDriver();
    return collect(active, 'audit', 'by_ts', null, null, { direction: 'prev', limit: toLimit(limit, 200, 2000) });
  },

  /* ---------------- 时序 ---------------- */

  /**
   * 写一个时序点。同一设备字段 1 秒内只保留最后一条：
   * 命中节流窗口时覆盖上一条，而不是新增一行。
   */
  async appendSensor({ deviceId, field, value, ts } = {}) {
    const active = await ensureDriver();
    if (!deviceId || !field) throw new Error('appendSensor 需要 deviceId 与 field');
    const at = toTs(ts);
    const key = `${deviceId}|${field}`;
    const last = sensorThrottle.get(key);

    if (last && at >= last.ts && at - last.ts < SENSOR_THROTTLE_MS) {
      const record = { id: last.id, deviceId: String(deviceId), field: String(field), value, ts: at };
      await active.put('sensor', record);
      sensorThrottle.set(key, { id: last.id, ts: at });
      return record;
    }

    const record = { deviceId: String(deviceId), field: String(field), value, ts: at };
    const id = await active.add('sensor', record);
    sensorThrottle.set(key, { id, ts: at });
    if (sensorThrottle.size > 2000) {
      for (const [entryKey, entry] of sensorThrottle) {
        if (at - entry.ts > 5000) sensorThrottle.delete(entryKey);
      }
    }
    return { id, ...record };
  },

  /**
   * 按时间范围查时序点。
   * agg='raw' 返回原始点 [{ts,value}]；
   * agg='avg'|'max'|'min' 按 bucketMs 聚合为 [{ts,value,min,max,count}]。
   * 聚合时若桶内没有原始点，会用 sensor_hourly 的旧数据补（仅 bucketMs ≥ 1 小时）。
   */
  async querySensor({ deviceId, field, from, to, agg = 'raw', bucketMs, limit } = {}) {
    const active = await ensureDriver();
    if (!deviceId || !field) throw new Error('querySensor 需要 deviceId 与 field');
    const start = Number.isFinite(Number(from)) ? Number(from) : MIN_TS;
    const end = Number.isFinite(Number(to)) ? Number(to) : MAX_TS;
    const mode = ['raw', 'avg', 'max', 'min'].includes(agg) ? agg : 'raw';
    const bucket = Math.max(0, Math.floor(Number(bucketMs) || 0));

    if (mode === 'raw' || bucket <= 0) {
      if (mode !== 'raw') console.warn('[db] querySensor 缺少 bucketMs，按原始点返回');
      const cap = toLimit(limit, RAW_QUERY_LIMIT, 50000);
      const rows = await collect(active, 'sensor', 'by_device_field_ts',
        [String(deviceId), String(field), start], [String(deviceId), String(field), end], { limit: cap });
      return rows.map((row) => ({ ts: row.ts, value: row.value }));
    }

    const capBuckets = toLimit(limit, 2000, 5000);
    const buckets = new Map();

    // 索引游标边扫边聚合，内存里只留桶，不把原始点全部读进来
    await active.each('sensor', 'by_device_field_ts',
      [String(deviceId), String(field), start], [String(deviceId), String(field), end], {}, (row) => {
        const numeric = Number(row.value);
        if (!Number.isFinite(numeric)) return undefined;
        const index = Math.floor(row.ts / bucket);
        const slot = buckets.get(index)
          ?? { ts: index * bucket, sum: 0, count: 0, min: Infinity, max: -Infinity };
        slot.sum += numeric;
        slot.count += 1;
        if (numeric < slot.min) slot.min = numeric;
        if (numeric > slot.max) slot.max = numeric;
        buckets.set(index, slot);
        return buckets.size > capBuckets ? false : undefined;
      });

    // 旧数据已被 prune 压成小时聚合，桶内没有原始点时用小时均值补位
    if (bucket >= HOUR_MS) {
      const hourFrom = Math.floor(start / HOUR_MS) * HOUR_MS;
      const hourTo = Math.floor(end / HOUR_MS) * HOUR_MS;
      await active.each('sensor_hourly', 'by_device_field_hour',
        [String(deviceId), String(field), hourFrom], [String(deviceId), String(field), hourTo], {}, (row) => {
          const hour = Number(row.hour);
          if (!Number.isFinite(hour)) return undefined;
          const index = Math.floor(hour / bucket);
          if (buckets.has(index)) return undefined;
          const count = Number(row.count) || 0;
          const avg = Number(row.avg);
          if (!count || !Number.isFinite(avg)) return undefined;
          buckets.set(index, {
            ts: index * bucket,
            sum: avg * count,
            count,
            min: Number.isFinite(Number(row.min)) ? Number(row.min) : avg,
            max: Number.isFinite(Number(row.max)) ? Number(row.max) : avg,
          });
          return undefined;
        });
    }

    return [...buckets.values()]
      .sort((a, b) => a.ts - b.ts)
      .map((slot) => ({
        ts: slot.ts,
        value: round3(mode === 'max' ? slot.max : mode === 'min' ? slot.min : slot.sum / slot.count),
        min: round3(slot.min),
        max: round3(slot.max),
        count: slot.count,
      }));
  },

  /* ---------------- 告警规则与事件 ---------------- */

  async listAlertRules() {
    const active = await ensureDriver();
    return active.getAll('alert_rules');
  },

  async saveAlertRule(rule) {
    const active = await ensureDriver();
    if (!rule || typeof rule !== 'object') throw new Error('saveAlertRule 需要规则对象');
    const id = rule.id ? String(rule.id) : makeId('rule');
    const record = { ...cloneValue(rule), id };
    await active.put('alert_rules', record);
    return record;
  },

  async deleteAlertRule(id) {
    const active = await ensureDriver();
    await active.remove('alert_rules', String(id));
    return true;
  },

  async appendAlertEvent(event) {
    const active = await ensureDriver();
    const record = { ...(event && typeof event === 'object' ? cloneValue(event) : {}), ts: toTs(event?.ts) };
    delete record.id;
    const id = await active.add('alert_events', record);
    return { id, ...record };
  },

  /** 告警事件按时间倒序（新 → 老）。 */
  async listAlertEvents(limit = 100) {
    const active = await ensureDriver();
    return collect(active, 'alert_events', 'by_ts', null, null, { direction: 'prev', limit: toLimit(limit, 100, 1000) });
  },

  /* ---------------- 插件 ---------------- */

  async listPlugins() {
    const active = await ensureDriver();
    return active.getAll('plugins');
  },

  async savePlugin(record) {
    const active = await ensureDriver();
    if (!record || typeof record !== 'object') throw new Error('savePlugin 需要插件记录对象');
    const id = record.id ? String(record.id) : (record.pluginId ? String(record.pluginId) : makeId('plugin'));
    const saved = { ...cloneValue(record), id, updatedAt: Date.now() };
    await active.put('plugins', saved);
    return saved;
  },

  async deletePlugin(id) {
    const active = await ensureDriver();
    await active.remove('plugins', String(id));
    return true;
  },

  /* ---------------- 通用键值 ---------------- */

  async getKv(key, fallback) {
    const active = await ensureDriver();
    const row = await active.get('kv', String(key));
    return row ? cloneValue(row.value) : fallback;
  },

  /** value 传 undefined 视为删除该键。 */
  async setKv(key, value) {
    const active = await ensureDriver();
    const name = String(key);
    if (value === undefined) {
      await active.remove('kv', name);
      return undefined;
    }
    await active.put('kv', { key: name, value: cloneValue(value) });
    return value;
  },

  /* ---------------- 导入导出 ---------------- */

  /** 导出全量快照；sensor 原始点可能很大，可用 { includeSensor:false } 跳过。 */
  async exportAll({ includeSensor = true } = {}) {
    const active = await ensureDriver();
    const [config, kv, devices, chat, audit, sensorHourly, alertRules, alertEvents, plugins] = await Promise.all([
      readConfigObject(active),
      readKvObject(active),
      collect(active, 'devices', null, null, null, {}),
      collect(active, 'chat', 'by_ts', null, null, {}),
      collect(active, 'audit', 'by_ts', null, null, {}),
      collect(active, 'sensor_hourly', 'by_hour', null, null, {}),
      collect(active, 'alert_rules', null, null, null, {}),
      collect(active, 'alert_events', 'by_ts', null, null, {}),
      collect(active, 'plugins', null, null, null, {}),
    ]);
    const sensor = includeSensor ? await collect(active, 'sensor', 'by_ts', null, null, {}) : [];
    return {
      format: 'ghost-db',
      version: DB_VERSION,
      exportedAt: Date.now(),
      config,
      kv,
      devices,
      chat,
      audit,
      sensor,
      sensor_hourly: sensorHourly,
      alert_rules: alertRules,
      alert_events: alertEvents,
      plugins,
    };
  },

  /** 用快照整体替换本地数据；字段缺失的仓库会被清空。 */
  async importAll(snapshot) {
    const active = await ensureDriver();
    if (!snapshot || typeof snapshot !== 'object') throw new Error('导入失败：快照必须是对象');
    const version = Number(snapshot.version);
    if (Number.isFinite(version) && version > DB_VERSION) {
      console.warn(`[db] 快照版本 ${version} 高于当前库版本 ${DB_VERSION}，尽力导入`);
    }

    const pick = (...names) => {
      for (const name of names) {
        if (snapshot[name] !== undefined) return snapshot[name];
      }
      return undefined;
    };
    const rowsOf = (value) => (Array.isArray(value) ? value.filter((row) => row && typeof row === 'object') : []);
    const objectRows = (value) => (value && typeof value === 'object' && !Array.isArray(value)
      ? Object.entries(value).map(([key, item]) => ({ key, value: item }))
      : rowsOf(value));

    const payload = {
      config: objectRows(pick('config')),
      kv: objectRows(pick('kv')),
      devices: rowsOf(pick('devices')),
      chat: rowsOf(pick('chat')),
      audit: rowsOf(pick('audit')),
      sensor: rowsOf(pick('sensor')),
      sensor_hourly: rowsOf(pick('sensor_hourly', 'sensorHourly')),
      alert_rules: rowsOf(pick('alert_rules', 'alertRules')),
      alert_events: rowsOf(pick('alert_events', 'alertEvents')),
      plugins: rowsOf(pick('plugins')),
    };

    await active.clearAll();
    sensorThrottle.clear();
    const imported = {};
    for (const [name, rows] of Object.entries(payload)) {
      if (!rows.length) {
        imported[name] = 0;
        continue;
      }
      try {
        imported[name] = await active.putMany(name, rows);
      } catch (error) {
        console.warn(`[db] 导入 ${name} 失败：`, error?.message ?? error);
        imported[name] = 0;
      }
    }
    return imported;
  },

  async clearAll() {
    const active = await ensureDriver();
    await active.clearAll();
    sensorThrottle.clear();
  },

  /**
   * 清理过期数据：
   * - 原始点早于 rawDays 的：按「设备 + 字段 + 小时」压成 sensor_hourly 后删除；
   * - 小时聚合早于 aggregateDays 的：直接删除。
   * 分批处理（每批 500 条），避免一次事务读写过多。
   */
  async prune({ rawDays = 30, aggregateDays = 365 } = {}) {
    const active = await ensureDriver();
    const now = Date.now();
    const rawCutoff = now - Math.max(0, Number(rawDays) || 0) * DAY_MS;
    const aggCutoff = now - Math.max(0, Number(aggregateDays) || 0) * DAY_MS;
    const batch = 500;

    let rawRemoved = 0;
    let hourlyWritten = 0;
    let hourlyRemoved = 0;

    while (true) {
      const rows = await collect(active, 'sensor', 'by_ts', null, rawCutoff, { limit: batch });
      if (rows.length === 0) break;

      const aggregates = new Map();
      for (const row of rows) {
        const ts = Number(row.ts);
        if (!row.deviceId || !row.field || !Number.isFinite(ts)) continue;
        const hour = Math.floor(ts / HOUR_MS) * HOUR_MS;
        const key = keyId([row.deviceId, row.field, hour]);
        const slot = aggregates.get(key)
          ?? { deviceId: row.deviceId, field: row.field, hour, sum: 0, count: 0, min: Infinity, max: -Infinity };
        const numeric = Number(row.value);
        if (Number.isFinite(numeric)) {
          slot.sum += numeric;
          slot.count += 1;
          if (numeric < slot.min) slot.min = numeric;
          if (numeric > slot.max) slot.max = numeric;
        }
        aggregates.set(key, slot);
      }

      const merged = [];
      for (const slot of aggregates.values()) {
        const existing = await active.get('sensor_hourly', [slot.deviceId, slot.field, slot.hour]);
        let sum = slot.sum;
        let count = slot.count;
        let min = slot.min;
        let max = slot.max;
        if (existing) {
          const prevCount = Number(existing.count) || 0;
          const prevAvg = Number(existing.avg);
          if (prevCount > 0 && Number.isFinite(prevAvg)) {
            sum += prevAvg * prevCount;
            count += prevCount;
          }
          if (Number.isFinite(Number(existing.min))) min = Math.min(min, Number(existing.min));
          if (Number.isFinite(Number(existing.max))) max = Math.max(max, Number(existing.max));
        }
        if (count <= 0) continue; // 全是非数值点（如 state 字符串），聚合无意义，直接丢弃
        merged.push({
          deviceId: slot.deviceId,
          field: slot.field,
          hour: slot.hour,
          avg: round3(sum / count),
          min: round3(min),
          max: round3(max),
          count,
          updatedAt: now,
        });
      }
      if (merged.length) {
        await active.putMany('sensor_hourly', merged);
        hourlyWritten += merged.length;
      }

      const ids = rows.map((row) => row.id).filter((id) => id !== undefined && id !== null);
      if (ids.length) await active.removeMany('sensor', ids);
      rawRemoved += ids.length;
      if (rows.length < batch) break;
    }

    while (true) {
      const old = await collect(active, 'sensor_hourly', 'by_hour', null, aggCutoff, { limit: 1000 });
      if (old.length === 0) break;
      const keys = old
        .filter((row) => row.deviceId && row.field && Number.isFinite(Number(row.hour)))
        .map((row) => [row.deviceId, row.field, Number(row.hour)]);
      if (keys.length) await active.removeMany('sensor_hourly', keys);
      hourlyRemoved += keys.length;
      if (old.length < 1000) break;
    }

    sensorThrottle.clear();
    return { rawRemoved, hourlyRemoved, hourlyWritten, rawCutoff, aggCutoff };
  },
};
