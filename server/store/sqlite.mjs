/** SQLite 后端：打开连接并建表（不可用时由 openStore 退化到 JSON）。 */
export async function openSqlite(dbPath) {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS config (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS chat_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts INTEGER NOT NULL,
      role TEXT NOT NULL,
      text TEXT NOT NULL,
      meta TEXT
    );
    CREATE TABLE IF NOT EXISTS tool_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts INTEGER NOT NULL,
      tool TEXT NOT NULL,
      args TEXT,
      result TEXT,
      source TEXT,
      duration_ms INTEGER
    );
    CREATE TABLE IF NOT EXISTS memory (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts INTEGER NOT NULL,
      kind TEXT NOT NULL,
      text TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS alert_rules (
      id TEXT PRIMARY KEY,
      json TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS alert_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts INTEGER NOT NULL,
      rule_id TEXT,
      device_id TEXT,
      msg TEXT NOT NULL,
      severity TEXT
    );
    CREATE TABLE IF NOT EXISTS trust_keys (
      key_id TEXT PRIMARY KEY,
      pem TEXT NOT NULL,
      name TEXT,
      added_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS market_sources (
      id TEXT PRIMARY KEY,
      name TEXT,
      url TEXT,
      official INTEGER
    );
    CREATE TABLE IF NOT EXISTS devices_mirror (
      device_id TEXT PRIMARY KEY,
      json TEXT,
      ts INTEGER
    );
    CREATE TABLE IF NOT EXISTS plugins_mirror (
      id TEXT PRIMARY KEY,
      json TEXT,
      ts INTEGER
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_chat_ts ON chat_log(ts);
    CREATE INDEX IF NOT EXISTS idx_audit_ts ON tool_audit(ts);
    CREATE INDEX IF NOT EXISTS idx_alert_ts ON alert_events(ts);
  `);
  return db;
}
