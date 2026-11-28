/** sessions 表：后台登录会话。 */
import { randomBytes } from 'node:crypto';

export function createSession(store, token = null, { ttlMs = 12 * 60 * 60 * 1000 } = {}) {
  const value = token || randomBytes(24).toString('hex');
  const now = Date.now();
  const expiresAt = now + Math.max(60_000, Number(ttlMs) || 0);

  if (store.kind === 'sqlite') {
    store.db
      .prepare(
        `INSERT INTO sessions (token, created_at, expires_at) VALUES (?, ?, ?)
         ON CONFLICT(token) DO UPDATE SET created_at = excluded.created_at, expires_at = excluded.expires_at`,
      )
      .run(value, now, expiresAt);
  } else {
    store.json.tables.sessions[value] = { token: value, created_at: now, expires_at: expiresAt };
    store.saveJson();
  }
  return { token: value, created_at: now, expires_at: expiresAt };
}

export function getSession(store, token) {
  const value = String(token ?? '');
  if (!value) return null;
  let row = null;
  if (store.kind === 'sqlite') {
    row = store.db.prepare('SELECT * FROM sessions WHERE token = ?').get(value) ?? null;
  } else {
    row = store.json.tables.sessions[value] ?? null;
  }
  if (!row) return null;
  if (Number(row.expires_at) <= Date.now()) {
    deleteSession(store, value);
    return null;
  }
  return { ...row };
}

export function deleteSession(store, token) {
  const value = String(token ?? '');
  if (store.kind === 'sqlite') return store.db.prepare('DELETE FROM sessions WHERE token = ?').run(value).changes > 0;
  const existed = Object.prototype.hasOwnProperty.call(store.json.tables.sessions, value);
  delete store.json.tables.sessions[value];
  if (existed) store.saveJson();
  return existed;
}

export function cleanupSessions(store) {
  const now = Date.now();
  if (store.kind === 'sqlite') return store.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now).changes;
  let removed = 0;
  for (const [token, row] of Object.entries(store.json.tables.sessions)) {
    if (Number(row.expires_at) <= now) {
      delete store.json.tables.sessions[token];
      removed += 1;
    }
  }
  if (removed) store.saveJson();
  return removed;
}
