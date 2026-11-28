/**
 * Store 门面：保留原有对外 API（store.getConfig / store.addChat ...），
 * 内部按领域委派给 repos/*；底层持久化与统计留在这里。
 */
import { TABLE_SPECS } from './schema.mjs';
import { saveJson as writeJson } from './json-store.mjs';
import * as chat from './repos/chat.mjs';
import * as audit from './repos/audit.mjs';
import * as memory from './repos/memory.mjs';
import * as alerts from './repos/alerts.mjs';
import * as trustKeys from './repos/trust-keys.mjs';
import * as marketSources from './repos/market-sources.mjs';
import * as devices from './repos/devices.mjs';
import * as plugins from './repos/plugins.mjs';
import * as sessions from './repos/sessions.mjs';
import * as config from './repos/config.mjs';
import * as maintenance from './repos/maintenance.mjs';
import * as backup from './repos/backup.mjs';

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

  saveJson() {
    if (this.kind !== 'json') return;
    writeJson(this.path, this.json);
  }

  nextId(table) {
    this.json.seq[table] = (this.json.seq[table] || 0) + 1;
    return this.json.seq[table];
  }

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
      this.saveJson();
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

  getConfig(key, fallback = null) { return config.getConfig(this, key, fallback); }

  setConfig(key, value) { return config.setConfig(this, key, value); }

  deleteConfig(key) { return config.deleteConfig(this, key); }

  getAllConfig() { return config.getAllConfig(this); }

  getMaskedConfig() { return config.getMaskedConfig(this); }

  setAdminPassword(password) { return config.setAdminPassword(this, password); }

  hasAdminPassword() { return config.hasAdminPassword(this); }

  verifyAdminPassword(password) { return config.verifyAdminPassword(this, password); }

  /* ---------- chat_log ---------- */

  addChat(options) { return chat.addChat(this, options); }

  listChat(options) { return chat.listChat(this, options); }

  clearChat() { return chat.clearChat(this); }

  /* ---------- tool_audit ---------- */

  addAudit(options) { return audit.addAudit(this, options); }

  listAudit(options) { return audit.listAudit(this, options); }

  /* ---------- memory ---------- */

  addMemory(options) { return memory.addMemory(this, options); }

  listMemory(options) { return memory.listMemory(this, options); }

  deleteMemory(id) { return memory.deleteMemory(this, id); }

  searchMemory(query, limit, options) { return memory.searchMemory(this, query, limit, options); }

  /* ---------- alert_rules / alert_events ---------- */

  saveAlertRule(options) { return alerts.saveAlertRule(this, options); }

  listAlertRules() { return alerts.listAlertRules(this); }

  getAlertRule(id) { return alerts.getAlertRule(this, id); }

  deleteAlertRule(id) { return alerts.deleteAlertRule(this, id); }

  addAlertEvent(options) { return alerts.addAlertEvent(this, options); }

  listAlertEvents(options) { return alerts.listAlertEvents(this, options); }

  /* ---------- trust_keys ---------- */

  addTrustKey(options) { return trustKeys.addTrustKey(this, options); }

  listTrustKeys() { return trustKeys.listTrustKeys(this); }

  getTrustKey(keyId) { return trustKeys.getTrustKey(this, keyId); }

  deleteTrustKey(keyId) { return trustKeys.deleteTrustKey(this, keyId); }

  /* ---------- market_sources ---------- */

  saveMarketSource(options) { return marketSources.saveMarketSource(this, options); }

  listMarketSources() { return marketSources.listMarketSources(this); }

  deleteMarketSource(id) { return marketSources.deleteMarketSource(this, id); }

  /* ---------- devices_mirror ---------- */

  upsertDevice(deviceId, device, ts) { return devices.upsertDevice(this, deviceId, device, ts); }

  listDevices() { return devices.listDevices(this); }

  getDevice(deviceId) { return devices.getDevice(this, deviceId); }

  deleteDevice(deviceId) { return devices.deleteDevice(this, deviceId); }

  /* ---------- plugins_mirror ---------- */

  upsertPlugin(id, plugin, ts) { return plugins.upsertPlugin(this, id, plugin, ts); }

  listPlugins() { return plugins.listPlugins(this); }

  getPlugin(id) { return plugins.getPlugin(this, id); }

  deletePlugin(id) { return plugins.deletePlugin(this, id); }

  /* ---------- sessions ---------- */

  createSession(token, options) { return sessions.createSession(this, token, options); }

  getSession(token) { return sessions.getSession(this, token); }

  deleteSession(token) { return sessions.deleteSession(this, token); }

  cleanupSessions() { return sessions.cleanupSessions(this); }

  /* ---------- 保留期 / 备份 ---------- */

  pruneRetention(now) { return maintenance.pruneRetention(this, now); }

  exportAll() { return backup.exportAll(this); }

  importAll(payload, options) { return backup.importAll(this, payload, options); }
}
