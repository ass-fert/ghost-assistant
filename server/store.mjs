/**
 * 数据层（SQLite 优先，JSON 退化）
 *
 * 优先使用 Node 24 内置的 node:sqlite（DatabaseSync）落盘到 data/ghost.db；
 * 运行环境不可用时自动退化为 data/store.json，对外接口保持一致。
 *
 * 约定：
 * - 所有时间戳为毫秒整数；
 * - 复杂字段统一以 JSON 字符串存库，读取时解析；
 * - config.value 也存 JSON 文本，从而保留数字 / 布尔 / 对象类型。
 */
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  existsSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  randomBytes,
  randomUUID,
  scryptSync,
  timingSafeEqual,
} from 'node:crypto';

const HERE = dirname(fileURLToPath(import.meta.url));

export const DEFAULT_DATA_DIR = resolve(HERE, 'data');
export const DAY_MS = 24 * 60 * 60 * 1000;
export const RAW_RETENTION_DAYS = 30;
export const AGGREGATE_RETENTION_DAYS = 365;

const TABLE_SPECS = {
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

const AUTO_TABLES = Object.entries(TABLE_SPECS)
  .filter(([, spec]) => spec.auto)
  .map(([name]) => name);

/* ------------------------------ 密码哈希 ------------------------------ */

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;

/** scrypt 哈希，格式：scrypt$N$r$p$saltB64$hashB64。 */
export function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = scryptSync(String(password ?? ''), salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: 64 * 1024 * 1024,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

/** 校验密码；任何异常都视为不匹配。 */
export function verifyPassword(password, stored) {
  try {
    const parts = String(stored ?? '').split('$');
    if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
    const [, n, r, p, saltB64, hashB64] = parts;
    const expected = Buffer.from(hashB64, 'base64');
    if (!expected.length) return false;
    const actual = scryptSync(String(password ?? ''), Buffer.from(saltB64, 'base64'), expected.length, {
      N: Number(n),
      r: Number(r),
      p: Number(p),
      maxmem: 64 * 1024 * 1024,
    });
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

/* ------------------------------ 敏感字段 ------------------------------ */

const SENSITIVE_RE =
  /(password|passwd|secret|token|api[_-]?key|apikey|private[_-]?key|credential|authorization|cookie|pem)/i;

export function isSensitiveKey(key) {
  return SENSITIVE_RE.test(String(key ?? ''));
}

/** 敏感配置一律脱敏，不回传真实值。 */
export function maskConfigValue(key, value) {
  if (!isSensitiveKey(key)) return value;
  return value === undefined || value === null || value === '' ? value : '******';
}

export function maskConfigObject(config) {
  const out = {};
  for (const [key, value] of Object.entries(config ?? {})) out[key] = maskConfigValue(key, value);
  return out;
}

/* ------------------------------ 小工具 ------------------------------ */

const parseJson = (text, fallback) => {
  if (text === undefined || text === null) return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
};

const toJsonText = (value) => JSON.stringify(value === undefined ? null : value);

const clampLimit = (value, def = 50, max = 500) => {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return def;
  return Math.min(max, Math.max(1, Math.trunc(n)));
};

const clampOffset = (value) => {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.trunc(n);
};

const norm = (value) => String(value ?? '').trim();

const sqlDate = (ts) => new Date(ts).toISOString().slice(0, 10);

/* ------------------------------ Store ------------------------------ */

export class Store {
  constructor({ kind, path, db = null, dataDir }) {
    this.kind = kind; // 'sqlite' | 'json'
    this.path = path;
    this.dataDir = dataDir;
    this.db = db;
    this.json = null;
    this.closed = false;
  }

  /* ---------- 底层持久化 ---------- */

  _loadJson() {
    if (existsSync(this.path)) {
      try {
        const parsed = JSON.parse(readFileSync(this.path, 'utf8'));
        return this._normalizeJson(parsed);
      } catch (error) {
        const backup = `${this.path}.corrupt-${Date.now()}`;
        try {
          renameSync(this.path, backup);
        } catch {
          /* 忽略备份失败 */
        }
        console.warn(`[store] JSON 数据损坏，已备份到 ${backup}：${error.message}`);
      }
    }
    return this._normalizeJson({});
  }

  _normalizeJson(raw) {
    const state = { seq: {}, tables: {} };
    const source = raw?.tables && typeof raw.tables === 'object' ? raw.tables : raw ?? {};
    for (const [table, spec] of Object.entries(TABLE_SPECS)) {
      const value = source[table];
      if (table === 'config') {
        // 兼容导出格式（数组）与内部格式（key -> JSON 文本 对象）。
        if (Array.isArray(value)) {
          const map = {};
          for (const row of value) {
            if (row && typeof row.key === 'string') map[row.key] = typeof row.value === 'string' ? row.value : toJsonText(row.value);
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

  _save() {
    if (this.kind !== 'json') return;
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.json), 'utf8');
    renameSync(tmp, this.path);
  }

  _tableArray(table) {
    return this.json.tables[table];
  }

  _nextId(table) {
    this.json.seq[table] = (this.json.seq[table] || 0) + 1;
    return this.json.seq[table];
  }

  /* ---------- 关闭 / 统计 ---------- */

  close() {
    if (this.closed) return;
    this.closed = true;
    if (this.kind === 'sqlite') {
      try {
        this.db.close();
      } catch {
        /* 忽略重复关闭 */
      }
    } else if (this.json) {
      this._save();
    }
  }

  counts() {
    const out = {};
    for (const table of Object.keys(TABLE_SPECS)) {
      if (this.kind === 'sqlite') {
        out[table] = Number(this.db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get().c);
      } else if (table === 'config' || table === 'devices_mirror' || table === 'plugins_mirror' || table === 'sessions') {
        out[table] = Object.keys(this.json.tables[table]).length;
      } else {
        out[table] = this.json.tables[table].length;
      }
    }
    return out;
  }

  /* ---------- config ---------- */

  getConfig(key, fallback = null) {
    const k = String(key);
    if (this.kind === 'sqlite') {
      const row = this.db.prepare('SELECT value FROM config WHERE key = ?').get(k);
      return row ? parseJson(row.value, fallback) : fallback;
    }
    const raw = this.json.tables.config[k];
    return raw === undefined ? fallback : parseJson(raw, fallback);
  }

  setConfig(key, value) {
    const k = String(key);
    const text = toJsonText(value);
    if (this.kind === 'sqlite') {
      this.db
        .prepare('INSERT INTO config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .run(k, text);
    } else {
      this.json.tables.config[k] = text;
      this._save();
    }
    return value;
  }

  deleteConfig(key) {
    const k = String(key);
    if (this.kind === 'sqlite') {
      return this.db.prepare('DELETE FROM config WHERE key = ?').run(k).changes > 0;
    }
    const existed = Object.prototype.hasOwnProperty.call(this.json.tables.config, k);
    delete this.json.tables.config[k];
    if (existed) this._save();
    return existed;
  }

  getAllConfig() {
    const out = {};
    if (this.kind === 'sqlite') {
      for (const row of this.db.prepare('SELECT key, value FROM config').all()) {
        out[row.key] = parseJson(row.value, null);
      }
    } else {
      for (const [key, raw] of Object.entries(this.json.tables.config)) out[key] = parseJson(raw, null);
    }
    return out;
  }

  /** 管理端专用：脱敏后的配置。 */
  getMaskedConfig() {
    return { config: maskConfigObject(this.getAllConfig()) };
  }

  setAdminPassword(password) {
    const hash = hashPassword(password);
    this.setConfig('admin.password_hash', hash);
    return hash;
  }

  hasAdminPassword() {
    return typeof this.getConfig('admin.password_hash', null) === 'string';
  }

  verifyAdminPassword(password) {
    return verifyPassword(password, this.getConfig('admin.password_hash', ''));
  }

  /* ---------- chat_log ---------- */

  addChat({ role, text, meta = null, ts = Date.now() } = {}) {
    const row = {
      ts: Number(ts) || Date.now(),
      role: norm(role) || 'assistant',
      text: String(text ?? ''),
      meta: meta === null || meta === undefined ? null : typeof meta === 'string' ? meta : toJsonText(meta),
    };
    if (!row.text) throw new Error('text 不能为空');
    if (this.kind === 'sqlite') {
      const result = this.db
        .prepare('INSERT INTO chat_log (ts, role, text, meta) VALUES (?, ?, ?, ?)')
        .run(row.ts, row.role, row.text, row.meta);
      return { id: Number(result.lastInsertRowid), ...row, meta: this._parseMeta(row.meta) };
    }
    const id = this._nextId('chat_log');
    const full = { id, ...row };
    this.json.tables.chat_log.push(full);
    this._save();
    return { ...full, meta: this._parseMeta(full.meta) };
  }

  listChat({ limit = 50, offset = 0, role = null, q = null, since = null, until = null } = {}) {
    const lim = clampLimit(limit);
    const off = clampOffset(offset);
    const keyword = norm(q);
    const roleFilter = norm(role);
    if (this.kind === 'sqlite') {
      const where = [];
      const params = [];
      if (roleFilter) {
        where.push('role = ?');
        params.push(roleFilter);
      }
      if (keyword) {
        where.push('text LIKE ?');
        params.push(`%${keyword}%`);
      }
      if (since) {
        where.push('ts >= ?');
        params.push(Number(since));
      }
      if (until) {
        where.push('ts <= ?');
        params.push(Number(until));
      }
      const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const total = Number(this.db.prepare(`SELECT COUNT(*) AS c FROM chat_log ${clause}`).get(...params).c);
      const items = this.db
        .prepare(`SELECT * FROM chat_log ${clause} ORDER BY id DESC LIMIT ? OFFSET ?`)
        .all(...params, lim, off)
        .map((row) => this._parseChatRow(row));
      return { items, total, limit: lim, offset: off };
    }
    let rows = this.json.tables.chat_log.slice();
    if (roleFilter) rows = rows.filter((row) => row.role === roleFilter);
    if (keyword) rows = rows.filter((row) => String(row.text).includes(keyword));
    if (since) rows = rows.filter((row) => Number(row.ts) >= Number(since));
    if (until) rows = rows.filter((row) => Number(row.ts) <= Number(until));
    rows.sort((a, b) => b.id - a.id);
    return { items: rows.slice(off, off + lim).map((row) => this._parseChatRow(row)), total: rows.length, limit: lim, offset: off };
  }

  _parseChatRow(row) {
    return { ...row, meta: this._parseMeta(row.meta) };
  }

  _parseMeta(meta) {
    if (meta === null || meta === undefined) return null;
    if (typeof meta !== 'string') return meta;
    return parseJson(meta, meta);
  }

  clearChat() {
    if (this.kind === 'sqlite') return this.db.prepare('DELETE FROM chat_log').run().changes;
    const n = this.json.tables.chat_log.length;
    this.json.tables.chat_log = [];
    this._save();
    return n;
  }

  /* ---------- tool_audit ---------- */

  addAudit({ tool, args = null, result = null, source = 'agent', durationMs = 0, ts = Date.now() } = {}) {
    const row = {
      ts: Number(ts) || Date.now(),
      tool: norm(tool) || 'unknown',
      args: args === null || args === undefined ? null : typeof args === 'string' ? args : toJsonText(args),
      result: result === null || result === undefined ? null : typeof result === 'string' ? result : toJsonText(result),
      source: norm(source) || 'agent',
      duration_ms: Math.max(0, Math.trunc(Number(durationMs) || 0)),
    };
    if (this.kind === 'sqlite') {
      const info = this.db
        .prepare('INSERT INTO tool_audit (ts, tool, args, result, source, duration_ms) VALUES (?, ?, ?, ?, ?, ?)')
        .run(row.ts, row.tool, row.args, row.result, row.source, row.duration_ms);
      return { id: Number(info.lastInsertRowid), ...row };
    }
    const id = this._nextId('tool_audit');
    const full = { id, ...row };
    this.json.tables.tool_audit.push(full);
    this._save();
    return full;
  }

  listAudit({ limit = 50, offset = 0, tool = null, source = null, q = null } = {}) {
    const lim = clampLimit(limit);
    const off = clampOffset(offset);
    const keyword = norm(q);
    const toolFilter = norm(tool);
    const sourceFilter = norm(source);
    if (this.kind === 'sqlite') {
      const where = [];
      const params = [];
      if (toolFilter) {
        where.push('tool = ?');
        params.push(toolFilter);
      }
      if (sourceFilter) {
        where.push('source = ?');
        params.push(sourceFilter);
      }
      if (keyword) {
        where.push('(tool LIKE ? OR args LIKE ? OR result LIKE ?)');
        params.push(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`);
      }
      const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const total = Number(this.db.prepare(`SELECT COUNT(*) AS c FROM tool_audit ${clause}`).get(...params).c);
      const items = this.db
        .prepare(`SELECT * FROM tool_audit ${clause} ORDER BY id DESC LIMIT ? OFFSET ?`)
        .all(...params, lim, off)
        .map((row) => ({ ...row, args: parseJson(row.args, row.args), result: parseJson(row.result, row.result) }));
      return { items, total, limit: lim, offset: off };
    }
    let rows = this.json.tables.tool_audit.slice();
    if (toolFilter) rows = rows.filter((row) => row.tool === toolFilter);
    if (sourceFilter) rows = rows.filter((row) => row.source === sourceFilter);
    if (keyword) {
      rows = rows.filter((row) =>
        [row.tool, row.args, row.result].some((v) => String(v ?? '').includes(keyword)),
      );
    }
    rows.sort((a, b) => b.id - a.id);
    return {
      items: rows.slice(off, off + lim).map((row) => ({
        ...row,
        args: parseJson(row.args, row.args),
        result: parseJson(row.result, row.result),
      })),
      total: rows.length,
      limit: lim,
      offset: off,
    };
  }

  /* ---------- memory ---------- */

  addMemory({ kind = 'note', text, ts = Date.now() } = {}) {
    const row = { ts: Number(ts) || Date.now(), kind: norm(kind) || 'note', text: String(text ?? '').trim() };
    if (!row.text) throw new Error('记忆内容不能为空');
    if (this.kind === 'sqlite') {
      const info = this.db.prepare('INSERT INTO memory (ts, kind, text) VALUES (?, ?, ?)').run(row.ts, row.kind, row.text);
      return { id: Number(info.lastInsertRowid), ...row };
    }
    const id = this._nextId('memory');
    const full = { id, ...row };
    this.json.tables.memory.push(full);
    this._save();
    return full;
  }

  listMemory({ limit = 50, offset = 0, q = null, kind = null } = {}) {
    const lim = clampLimit(limit);
    const off = clampOffset(offset);
    const keyword = norm(q);
    const kindFilter = norm(kind);
    if (this.kind === 'sqlite') {
      const where = [];
      const params = [];
      if (kindFilter) {
        where.push('kind = ?');
        params.push(kindFilter);
      }
      if (keyword) {
        where.push('text LIKE ?');
        params.push(`%${keyword}%`);
      }
      const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const total = Number(this.db.prepare(`SELECT COUNT(*) AS c FROM memory ${clause}`).get(...params).c);
      const items = this.db
        .prepare(`SELECT * FROM memory ${clause} ORDER BY id DESC LIMIT ? OFFSET ?`)
        .all(...params, lim, off)
        .map((row) => ({ ...row }));
      return { items, total, limit: lim, offset: off };
    }
    let rows = this.json.tables.memory.slice();
    if (kindFilter) rows = rows.filter((row) => row.kind === kindFilter);
    if (keyword) rows = rows.filter((row) => String(row.text).includes(keyword));
    rows.sort((a, b) => b.id - a.id);
    return { items: rows.slice(off, off + lim), total: rows.length, limit: lim, offset: off };
  }

  deleteMemory(id) {
    const key = Number(id);
    if (this.kind === 'sqlite') return this.db.prepare('DELETE FROM memory WHERE id = ?').run(key).changes > 0;
    const before = this.json.tables.memory.length;
    this.json.tables.memory = this.json.tables.memory.filter((row) => Number(row.id) !== key);
    if (this.json.tables.memory.length !== before) this._save();
    return this.json.tables.memory.length !== before;
  }

  /** 关键词长期记忆检索：中文按整串 + 二元片段召回，按命中数排序。 */
  searchMemory(query, limit = 8, { maxScan = 500 } = {}) {
    const text = norm(query);
    if (!text) return [];
    const tokens = new Set();
    for (const part of text.split(/[\s,，。.;；!！?？、:：/\\|]+/)) {
      const p = part.trim();
      if (p.length >= 2) tokens.add(p);
    }
    if (!tokens.size) tokens.add(text);
    const bare = [...tokens];
    for (const token of bare) {
      if (token.length > 2) {
        for (let i = 0; i + 2 <= token.length && tokens.size < 16; i += 1) tokens.add(token.slice(i, i + 2));
      }
    }
    const candidates = this.listMemory({ limit: maxScan, offset: 0 }).items;
    const scored = [];
    for (const row of candidates) {
      let score = 0;
      for (const token of tokens) if (row.text.includes(token)) score += token.length >= 2 ? 2 : 1;
      if (score > 0) scored.push({ ...row, score });
    }
    scored.sort((a, b) => b.score - a.score || Number(b.ts) - Number(a.ts));
    return scored.slice(0, clampLimit(limit, 8, 50));
  }

  /* ---------- alert_rules / alert_events ---------- */

  saveAlertRule({ id = null, rule = null, json = null, enabled = true } = {}) {
    const ruleId = norm(id) || `rule_${randomUUID().slice(0, 8)}`;
    const payload = rule !== null && rule !== undefined ? rule : json ?? {};
    const text = typeof payload === 'string' ? payload : toJsonText(payload);
    const flag = enabled ? 1 : 0;
    if (this.kind === 'sqlite') {
      this.db
        .prepare(
          `INSERT INTO alert_rules (id, json, enabled) VALUES (?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET json = excluded.json, enabled = excluded.enabled`,
        )
        .run(ruleId, text, flag);
    } else {
      const existing = this.json.tables.alert_rules.find((row) => row.id === ruleId);
      if (existing) {
        existing.json = text;
        existing.enabled = flag;
      } else {
        this.json.tables.alert_rules.push({ id: ruleId, json: text, enabled: flag });
      }
      this._save();
    }
    return { id: ruleId, rule: parseJson(text, payload), enabled: Boolean(flag) };
  }

  listAlertRules() {
    if (this.kind === 'sqlite') {
      return this.db
        .prepare('SELECT * FROM alert_rules ORDER BY id ASC')
        .all()
        .map((row) => ({ id: row.id, rule: parseJson(row.json, {}), enabled: Boolean(row.enabled) }));
    }
    return this.json.tables.alert_rules
      .slice()
      .sort((a, b) => String(a.id).localeCompare(String(b.id)))
      .map((row) => ({ id: row.id, rule: parseJson(row.json, {}), enabled: Boolean(row.enabled) }));
  }

  getAlertRule(id) {
    return this.listAlertRules().find((row) => row.id === String(id)) ?? null;
  }

  deleteAlertRule(id) {
    const key = String(id);
    if (this.kind === 'sqlite') return this.db.prepare('DELETE FROM alert_rules WHERE id = ?').run(key).changes > 0;
    const before = this.json.tables.alert_rules.length;
    this.json.tables.alert_rules = this.json.tables.alert_rules.filter((row) => row.id !== key);
    if (this.json.tables.alert_rules.length !== before) this._save();
    return this.json.tables.alert_rules.length !== before;
  }

  addAlertEvent({ ruleId = null, deviceId = null, msg, severity = 'warning', ts = Date.now() } = {}) {
    const row = {
      ts: Number(ts) || Date.now(),
      rule_id: ruleId === null ? null : String(ruleId),
      device_id: deviceId === null ? null : String(deviceId),
      msg: String(msg ?? '').trim(),
      severity: norm(severity) || 'warning',
    };
    if (!row.msg) throw new Error('告警内容不能为空');
    if (this.kind === 'sqlite') {
      const info = this.db
        .prepare('INSERT INTO alert_events (ts, rule_id, device_id, msg, severity) VALUES (?, ?, ?, ?, ?)')
        .run(row.ts, row.rule_id, row.device_id, row.msg, row.severity);
      return { id: Number(info.lastInsertRowid), ...row };
    }
    const id = this._nextId('alert_events');
    const full = { id, ...row };
    this.json.tables.alert_events.push(full);
    this._save();
    return full;
  }

  listAlertEvents({ limit = 50, offset = 0, severity = null, deviceId = null } = {}) {
    const lim = clampLimit(limit);
    const off = clampOffset(offset);
    const sev = norm(severity);
    const dev = norm(deviceId);
    if (this.kind === 'sqlite') {
      const where = [];
      const params = [];
      if (sev) {
        where.push('severity = ?');
        params.push(sev);
      }
      if (dev) {
        where.push('device_id = ?');
        params.push(dev);
      }
      const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const total = Number(this.db.prepare(`SELECT COUNT(*) AS c FROM alert_events ${clause}`).get(...params).c);
      const items = this.db
        .prepare(`SELECT * FROM alert_events ${clause} ORDER BY id DESC LIMIT ? OFFSET ?`)
        .all(...params, lim, off)
        .map((row) => ({ ...row }));
      return { items, total, limit: lim, offset: off };
    }
    let rows = this.json.tables.alert_events.slice();
    if (sev) rows = rows.filter((row) => row.severity === sev);
    if (dev) rows = rows.filter((row) => row.device_id === dev);
    rows.sort((a, b) => b.id - a.id);
    return { items: rows.slice(off, off + lim), total: rows.length, limit: lim, offset: off };
  }

  /* ---------- trust_keys ---------- */

  addTrustKey({ keyId, key_id = null, pem, name = '', addedAt = Date.now() } = {}) {
    const id = norm(keyId ?? key_id);
    if (!id) throw new Error('key_id 不能为空');
    const pemText = String(pem ?? '').trim();
    if (!pemText.includes('BEGIN PUBLIC KEY')) throw new Error('仅接受 PEM 公钥');
    const row = { key_id: id, pem: pemText, name: norm(name), added_at: Number(addedAt) || Date.now() };
    if (this.kind === 'sqlite') {
      this.db
        .prepare(
          `INSERT INTO trust_keys (key_id, pem, name, added_at) VALUES (?, ?, ?, ?)
           ON CONFLICT(key_id) DO UPDATE SET pem = excluded.pem, name = excluded.name, added_at = excluded.added_at`,
        )
        .run(row.key_id, row.pem, row.name, row.added_at);
    } else {
      const existing = this.json.tables.trust_keys.find((item) => item.key_id === id);
      if (existing) Object.assign(existing, row);
      else this.json.tables.trust_keys.push(row);
      this._save();
    }
    return { ...row };
  }

  listTrustKeys() {
    if (this.kind === 'sqlite') {
      return this.db.prepare('SELECT * FROM trust_keys ORDER BY added_at DESC').all().map((row) => ({ ...row }));
    }
    return this.json.tables.trust_keys
      .slice()
      .sort((a, b) => Number(b.added_at) - Number(a.added_at))
      .map((row) => ({ ...row }));
  }

  getTrustKey(keyId) {
    return this.listTrustKeys().find((row) => row.key_id === String(keyId)) ?? null;
  }

  deleteTrustKey(keyId) {
    const id = String(keyId);
    if (this.kind === 'sqlite') return this.db.prepare('DELETE FROM trust_keys WHERE key_id = ?').run(id).changes > 0;
    const before = this.json.tables.trust_keys.length;
    this.json.tables.trust_keys = this.json.tables.trust_keys.filter((row) => row.key_id !== id);
    if (this.json.tables.trust_keys.length !== before) this._save();
    return this.json.tables.trust_keys.length !== before;
  }

  /* ---------- market_sources ---------- */

  saveMarketSource({ id = null, name = '', url, official = false } = {}) {
    const sourceId = norm(id) || `src_${randomUUID().slice(0, 8)}`;
    const row = {
      id: sourceId,
      name: norm(name) || sourceId,
      url: String(url ?? '').trim(),
      official: official ? 1 : 0,
    };
    if (!/^https?:\/\//i.test(row.url)) throw new Error('市场地址必须是 http(s) URL');
    if (this.kind === 'sqlite') {
      this.db
        .prepare(
          `INSERT INTO market_sources (id, name, url, official) VALUES (?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET name = excluded.name, url = excluded.url, official = excluded.official`,
        )
        .run(row.id, row.name, row.url, row.official);
    } else {
      const existing = this.json.tables.market_sources.find((item) => item.id === sourceId);
      if (existing) Object.assign(existing, row);
      else this.json.tables.market_sources.push(row);
      this._save();
    }
    return { ...row, official: Boolean(row.official) };
  }

  listMarketSources() {
    if (this.kind === 'sqlite') {
      return this.db
        .prepare('SELECT * FROM market_sources ORDER BY official DESC, id ASC')
        .all()
        .map((row) => ({ ...row, official: Boolean(row.official) }));
    }
    return this.json.tables.market_sources
      .slice()
      .sort((a, b) => Number(b.official) - Number(a.official) || String(a.id).localeCompare(String(b.id)))
      .map((row) => ({ ...row, official: Boolean(row.official) }));
  }

  deleteMarketSource(id) {
    const key = String(id);
    if (this.kind === 'sqlite') return this.db.prepare('DELETE FROM market_sources WHERE id = ?').run(key).changes > 0;
    const before = this.json.tables.market_sources.length;
    this.json.tables.market_sources = this.json.tables.market_sources.filter((row) => row.id !== key);
    if (this.json.tables.market_sources.length !== before) this._save();
    return this.json.tables.market_sources.length !== before;
  }

  /* ---------- devices_mirror / plugins_mirror ---------- */

  upsertDevice(deviceId, device, ts = Date.now()) {
    const id = norm(deviceId ?? device?.deviceId);
    if (!id) throw new Error('deviceId 不能为空');
    const json = typeof device === 'string' ? device : toJsonText(device ?? {});
    const stamp = Number(ts) || Date.now();
    if (this.kind === 'sqlite') {
      this.db
        .prepare(
          `INSERT INTO devices_mirror (device_id, json, ts) VALUES (?, ?, ?)
           ON CONFLICT(device_id) DO UPDATE SET json = excluded.json, ts = excluded.ts`,
        )
        .run(id, json, stamp);
    } else {
      this.json.tables.devices_mirror[id] = { device_id: id, json, ts: stamp };
      this._save();
    }
    return { device_id: id, device: parseJson(json, device), ts: stamp };
  }

  listDevices() {
    if (this.kind === 'sqlite') {
      return this.db
        .prepare('SELECT * FROM devices_mirror ORDER BY device_id ASC')
        .all()
        .map((row) => ({ device_id: row.device_id, device: parseJson(row.json, {}), ts: row.ts }));
    }
    return Object.values(this.json.tables.devices_mirror)
      .slice()
      .sort((a, b) => String(a.device_id).localeCompare(String(b.device_id)))
      .map((row) => ({ device_id: row.device_id, device: parseJson(row.json, {}), ts: row.ts }));
  }

  getDevice(deviceId) {
    return this.listDevices().find((row) => row.device_id === String(deviceId)) ?? null;
  }

  deleteDevice(deviceId) {
    const id = String(deviceId);
    if (this.kind === 'sqlite') return this.db.prepare('DELETE FROM devices_mirror WHERE device_id = ?').run(id).changes > 0;
    const existed = Object.prototype.hasOwnProperty.call(this.json.tables.devices_mirror, id);
    delete this.json.tables.devices_mirror[id];
    if (existed) this._save();
    return existed;
  }

  upsertPlugin(id, plugin, ts = Date.now()) {
    const key = norm(id ?? plugin?.id);
    if (!key) throw new Error('plugin id 不能为空');
    const json = typeof plugin === 'string' ? plugin : toJsonText(plugin ?? {});
    const stamp = Number(ts) || Date.now();
    if (this.kind === 'sqlite') {
      this.db
        .prepare(
          `INSERT INTO plugins_mirror (id, json, ts) VALUES (?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET json = excluded.json, ts = excluded.ts`,
        )
        .run(key, json, stamp);
    } else {
      this.json.tables.plugins_mirror[key] = { id: key, json, ts: stamp };
      this._save();
    }
    return { id: key, plugin: parseJson(json, plugin), ts: stamp };
  }

  listPlugins() {
    if (this.kind === 'sqlite') {
      return this.db
        .prepare('SELECT * FROM plugins_mirror ORDER BY id ASC')
        .all()
        .map((row) => ({ id: row.id, plugin: parseJson(row.json, {}), ts: row.ts }));
    }
    return Object.values(this.json.tables.plugins_mirror)
      .slice()
      .sort((a, b) => String(a.id).localeCompare(String(b.id)))
      .map((row) => ({ id: row.id, plugin: parseJson(row.json, {}), ts: row.ts }));
  }

  getPlugin(id) {
    return this.listPlugins().find((row) => row.id === String(id)) ?? null;
  }

  deletePlugin(id) {
    const key = String(id);
    if (this.kind === 'sqlite') return this.db.prepare('DELETE FROM plugins_mirror WHERE id = ?').run(key).changes > 0;
    const existed = Object.prototype.hasOwnProperty.call(this.json.tables.plugins_mirror, key);
    delete this.json.tables.plugins_mirror[key];
    if (existed) this._save();
    return existed;
  }

  /* ---------- sessions ---------- */

  createSession(token = null, { ttlMs = 12 * 60 * 60 * 1000 } = {}) {
    const value = token || randomBytes(24).toString('hex');
    const now = Date.now();
    const expiresAt = now + Math.max(60_000, Number(ttlMs) || 0);
    if (this.kind === 'sqlite') {
      this.db
        .prepare(
          `INSERT INTO sessions (token, created_at, expires_at) VALUES (?, ?, ?)
           ON CONFLICT(token) DO UPDATE SET created_at = excluded.created_at, expires_at = excluded.expires_at`,
        )
        .run(value, now, expiresAt);
    } else {
      this.json.tables.sessions[value] = { token: value, created_at: now, expires_at: expiresAt };
      this._save();
    }
    return { token: value, created_at: now, expires_at: expiresAt };
  }

  getSession(token) {
    const value = String(token ?? '');
    if (!value) return null;
    let row = null;
    if (this.kind === 'sqlite') {
      row = this.db.prepare('SELECT * FROM sessions WHERE token = ?').get(value) ?? null;
    } else {
      row = this.json.tables.sessions[value] ?? null;
    }
    if (!row) return null;
    if (Number(row.expires_at) <= Date.now()) {
      this.deleteSession(value);
      return null;
    }
    return { ...row };
  }

  deleteSession(token) {
    const value = String(token ?? '');
    if (this.kind === 'sqlite') return this.db.prepare('DELETE FROM sessions WHERE token = ?').run(value).changes > 0;
    const existed = Object.prototype.hasOwnProperty.call(this.json.tables.sessions, value);
    delete this.json.tables.sessions[value];
    if (existed) this._save();
    return existed;
  }

  cleanupSessions() {
    const now = Date.now();
    if (this.kind === 'sqlite') return this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now).changes;
    let removed = 0;
    for (const [token, row] of Object.entries(this.json.tables.sessions)) {
      if (Number(row.expires_at) <= now) {
        delete this.json.tables.sessions[token];
        removed += 1;
      }
    }
    if (removed) this._save();
    return removed;
  }

  /* ---------- 保留期清理 ---------- */

  /**
   * 原始数据保留 30 天，按天聚合后删除；聚合统计保留 1 年。
   * 返回清理报告。
   */
  pruneRetention(now = Date.now()) {
    const rawCutoff = now - RAW_RETENTION_DAYS * DAY_MS;
    const aggregateCutoffDate = sqlDate(now - AGGREGATE_RETENTION_DAYS * DAY_MS);
    const daily = this.getConfig('stats.daily', {}) || {};
    const removed = { chat_log: 0, tool_audit: 0, alert_events: 0 };

    const merge = (table, groups) => {
      for (const [date, count] of groups) {
        if (!daily[date]) daily[date] = {};
        daily[date][table] = (Number(daily[date][table]) || 0) + count;
      }
    };

    if (this.kind === 'sqlite') {
      for (const table of Object.keys(removed)) {
        const rows = this.db
          .prepare(`SELECT date(ts / 1000, 'unixepoch') AS d, COUNT(*) AS c FROM ${table} WHERE ts < ? GROUP BY d`)
          .all(rawCutoff);
        merge(table, rows.map((row) => [row.d, Number(row.c)]));
        removed[table] = Number(this.db.prepare(`DELETE FROM ${table} WHERE ts < ?`).run(rawCutoff).changes);
      }
    } else {
      for (const table of Object.keys(removed)) {
        const rows = this.json.tables[table];
        const kept = [];
        const groups = new Map();
        for (const row of rows) {
          if (Number(row.ts) < rawCutoff) {
            const date = sqlDate(Number(row.ts));
            groups.set(date, (groups.get(date) || 0) + 1);
            removed[table] += 1;
          } else {
            kept.push(row);
          }
        }
        merge(table, groups);
        this.json.tables[table] = kept;
      }
    }

    for (const date of Object.keys(daily)) {
      if (date < aggregateCutoffDate) delete daily[date];
    }
    this.setConfig('stats.daily', daily);
    if (this.kind === 'json') this._save();
    const sessionsRemoved = this.cleanupSessions();
    return {
      rawCutoff,
      removed,
      sessionsRemoved,
      aggregateDays: Object.keys(daily).length,
      rawRetentionDays: RAW_RETENTION_DAYS,
      aggregateRetentionDays: AGGREGATE_RETENTION_DAYS,
    };
  }

  /* ---------- 导出 / 导入 ---------- */

  exportAll() {
    const tables = {};
    for (const table of Object.keys(TABLE_SPECS)) {
      if (this.kind === 'sqlite') {
        tables[table] = this.db.prepare(`SELECT * FROM ${table}`).all().map((row) => ({ ...row }));
      } else if (table === 'config') {
        tables.config = Object.entries(this.json.tables.config).map(([key, value]) => ({ key, value }));
      } else if (table === 'devices_mirror' || table === 'plugins_mirror' || table === 'sessions') {
        tables[table] = Object.values(this.json.tables[table]).map((row) => ({ ...row }));
      } else {
        tables[table] = this.json.tables[table].map((row) => ({ ...row }));
      }
    }
    return {
      schema: 'ghost-store',
      version: 1,
      engine: this.kind,
      exportedAt: new Date().toISOString(),
      tables,
    };
  }

  /** 整体替换导入。模式目前支持 replace。 */
  importAll(payload, { mode = 'replace' } = {}) {
    if (mode !== 'replace') throw new Error('仅支持 replace 模式');
    if (!payload || typeof payload !== 'object') throw new Error('导入数据格式不正确');
    const source = payload.tables && typeof payload.tables === 'object' ? payload.tables : payload;
    const normalized = {};
    for (const [table, spec] of Object.entries(TABLE_SPECS)) {
      const rows = source[table];
      if (rows === undefined || rows === null) {
        normalized[table] = [];
        continue;
      }
      if (!Array.isArray(rows)) throw new Error(`表 ${table} 必须是数组`);
      normalized[table] = rows.map((row) => {
        if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error(`表 ${table} 的数据行不合法`);
        const out = {};
        for (const column of spec.columns) {
          if (Object.prototype.hasOwnProperty.call(row, column)) out[column] = row[column];
        }
        if (spec.auto && out.id !== undefined) out.id = Number(out.id);
        if (table === 'config') {
          if (typeof out.key !== 'string' || !out.key) throw new Error('config 行缺少 key');
          if (typeof out.value !== 'string') out.value = toJsonText(out.value);
        }
        return out;
      });
    }

    if (this.kind === 'sqlite') {
      this.db.exec('BEGIN');
      try {
        for (const table of Object.keys(TABLE_SPECS)) {
          this.db.prepare(`DELETE FROM ${table}`).run();
          const spec = TABLE_SPECS[table];
          for (const row of normalized[table]) {
            const columns = spec.columns.filter((column) => row[column] !== undefined);
            if (!columns.length) continue;
            const placeholders = columns.map(() => '?').join(', ');
            this.db
              .prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${placeholders})`)
              .run(...columns.map((column) => row[column]));
          }
        }
        this.db.exec('COMMIT');
      } catch (error) {
        try {
          this.db.exec('ROLLBACK');
        } catch {
          /* 忽略回滚失败 */
        }
        throw error;
      }
    } else {
      this.json = this._normalizeJson({ seq: {}, tables: normalized });
      this._save();
    }
    return { ok: true, engine: this.kind, counts: this.counts() };
  }
}

/* ------------------------------ 打开仓库 ------------------------------ */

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
      const { DatabaseSync } = await import('node:sqlite');
      db = new DatabaseSync(dbPath);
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
  if (kind === 'json') store.json = store._loadJson();
  if (!store.getConfig('stats.daily', null)) {
    store.setConfig('stats.daily', {});
  }
  return store;
}

export default { openStore, hashPassword, verifyPassword, isSensitiveKey, maskConfigValue, maskConfigObject };
