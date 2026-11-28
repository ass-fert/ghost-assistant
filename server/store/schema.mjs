/** 数据表结构单一事实源：SQLite DDL、JSON 归一化、导入导出都引用这里。 */
export const TABLE_SPECS = {
  config: { columns: ['key', 'value'], pk: 'key', auto: false },
  chat_log: { columns: ['id', 'ts', 'role', 'text', 'meta'], pk: 'id', auto: true },
  tool_audit: {
    columns: ['id', 'ts', 'tool', 'args', 'result', 'source', 'duration_ms'],
    pk: 'id',
    auto: true,
  },
  memory: { columns: ['id', 'ts', 'kind', 'text'], pk: 'id', auto: true },
  alert_rules: { columns: ['id', 'json', 'enabled'], pk: 'id', auto: false },
  alert_events: {
    columns: ['id', 'ts', 'rule_id', 'device_id', 'msg', 'severity'],
    pk: 'id',
    auto: true,
  },
  trust_keys: { columns: ['key_id', 'pem', 'name', 'added_at'], pk: 'key_id', auto: false },
  market_sources: { columns: ['id', 'name', 'url', 'official'], pk: 'id', auto: false },
  devices_mirror: { columns: ['device_id', 'json', 'ts'], pk: 'device_id', auto: false },
  plugins_mirror: { columns: ['id', 'json', 'ts'], pk: 'id', auto: false },
  sessions: { columns: ['token', 'created_at', 'expires_at'], pk: 'token', auto: false },
};

export const AUTO_TABLES = Object.entries(TABLE_SPECS)
  .filter(([, spec]) => spec.auto)
  .map(([name]) => name);

export const DAY_MS = 24 * 60 * 60 * 1000;
export const RAW_RETENTION_DAYS = 30;
export const AGGREGATE_RETENTION_DAYS = 365;
