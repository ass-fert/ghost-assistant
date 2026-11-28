/**
 * 本地持久化（对应 :core-storage 原型实现，后续换成 SQLite + 加密存储）。
 *
 * 设计要点：
 * - 主存储 IndexedDB：库名 ghost-db / 版本 1，共 10 个对象仓库；
 * - 全部接口 async，IndexedDB 不可用（隐私模式 / 老 WebView / 配额异常）时
 *   自动退回 localStorage，再不可用退回纯内存，三者对外接口完全一致；
 * - sensor 是「设备 + 字段 + 时间」的时序表，查询走复合索引游标，不整表读取；
 * - appendSensor 自带 1 秒节流：同一设备字段 1 秒内只保留最后一条；
 * - prune 把过期原始点压成 sensor_hourly 小时聚合，长期数据不占原始表。
 *
 * 仓库结构：
 *   config(key)            settings 键值（整体是一个对象，按 key 拆行存）
 *   devices(deviceId)      设备实体快照
 *   chat(id, by_ts)        对话记录
 *   audit(id, by_ts)       操作审计
 *   sensor(id, [deviceId+field+ts], by_ts)   原始时序点
 *   sensor_hourly([deviceId+field+hour], by_hour)  小时聚合
 *   alert_rules(id)        告警规则
 *   alert_events(id, by_ts) 告警事件
 *   plugins(id)            插件登记
 *   kv(key)                通用键值
 */

export const DB_NAME = 'ghost-db';
export const DB_VERSION = 1;
export const FALLBACK_KEY = 'ghost-db.fallback.v1';

export const HOUR_MS = 60 * 60 * 1000;
export const DAY_MS = 24 * HOUR_MS;
export const MAX_TS = Number.MAX_SAFE_INTEGER;
export const MIN_TS = -MAX_TS;

/** 同一设备字段的写入节流窗口（毫秒）。 */
export const SENSOR_THROTTLE_MS = 1000;
/** 原始点查询的默认上限，避免一次把长区间全部读进内存。 */
export const RAW_QUERY_LIMIT = 5000;

export const STORE_NAMES = Object.freeze([
  'config', 'devices', 'chat', 'audit', 'sensor', 'sensor_hourly',
  'alert_rules', 'alert_events', 'plugins', 'kv',
]);

export const STORE_DEFS = [
  { name: 'config', keyPath: 'key', indexes: [] },
  { name: 'devices', keyPath: 'deviceId', indexes: [{ name: 'by_room', keyPath: 'room' }] },
  { name: 'chat', keyPath: 'id', autoIncrement: true, indexes: [{ name: 'by_ts', keyPath: 'ts' }] },
  { name: 'audit', keyPath: 'id', autoIncrement: true, indexes: [{ name: 'by_ts', keyPath: 'ts' }] },
  {
    name: 'sensor',
    keyPath: 'id',
    autoIncrement: true,
    indexes: [
      // 规范要求的复合索引：按设备 + 字段 + 时间范围取点
      { name: 'by_device_field_ts', keyPath: ['deviceId', 'field', 'ts'] },
      // prune 用：按时间淘汰旧点，避免全表扫描
      { name: 'by_ts', keyPath: 'ts' },
    ],
  },
  {
    name: 'sensor_hourly',
    keyPath: ['deviceId', 'field', 'hour'],
    indexes: [
      { name: 'by_device_field_hour', keyPath: ['deviceId', 'field', 'hour'] },
      { name: 'by_hour', keyPath: 'hour' },
    ],
  },
  { name: 'alert_rules', keyPath: 'id', indexes: [] },
  { name: 'alert_events', keyPath: 'id', autoIncrement: true, indexes: [{ name: 'by_ts', keyPath: 'ts' }] },
  { name: 'plugins', keyPath: 'id', indexes: [] },
  { name: 'kv', keyPath: 'key', indexes: [] },
];

export const STORE_BY_NAME = new Map(STORE_DEFS.map((def) => [def.name, def]));
