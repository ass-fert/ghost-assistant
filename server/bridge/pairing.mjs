/**
 * 设备配对：把「一个共享 TOKEN」换成「一机一令牌 + 6 位配对码」。
 *
 * 设计要点：
 *   - 主令牌（TOKEN 环境变量）保留，供后台/运维与老安装使用；
 *   - 平板首次接入时由管理员在后台生成 6 位配对码（5 分钟有效、一次性），
 *     平板用 POST /api/pair 换取自己的设备令牌，之后只用这个令牌连 WS；
 *   - 服务端只存 **sha256 摘要**，不存明文；撤销即删除记录；
 *   - 配对码有尝试上限（见 bridge 的 /api/pair 限流），避免在线爆破。
 *
 * 纯函数 + store 读写，不碰 HTTP/WS；传输层只负责调用。
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const PAIRED_DEVICES_KEY = 'pair.devices';
export const PAIR_CODE_KEY = 'pair.code';
export const PAIR_CODE_TTL_MS = 5 * 60 * 1000;
export const MAX_PAIRED_DEVICES = 16;

const TOKEN_PREFIX = 'ghost_';

export function hashToken(token) {
  return createHash('sha256').update(String(token ?? '')).digest('hex');
}

function safeEqualHex(a, b) {
  const left = Buffer.from(String(a ?? ''), 'hex');
  const right = Buffer.from(String(b ?? ''), 'hex');
  if (left.length !== right.length || left.length === 0) return false;
  return timingSafeEqual(left, right);
}

function normalizeDevice(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id ?? '').trim();
  const tokenHash = String(raw.tokenHash ?? '').trim();
  if (!id || !/^[a-f0-9]{64}$/.test(tokenHash)) return null;
  return {
    id,
    name: String(raw.name ?? '未命名设备').slice(0, 40),
    tokenHash,
    createdAt: Number(raw.createdAt) || 0,
    lastSeenAt: Number(raw.lastSeenAt) || 0,
    lastIp: typeof raw.lastIp === 'string' ? raw.lastIp : '',
    revokedAt: Number(raw.revokedAt) || null,
  };
}

export function listPairedDevices(store) {
  const raw = store?.getConfig?.(PAIRED_DEVICES_KEY, []);
  if (!Array.isArray(raw)) return [];
  return raw.map(normalizeDevice).filter(Boolean);
}

function saveDevices(store, devices) {
  store?.setConfig?.(PAIRED_DEVICES_KEY, devices.slice(-MAX_PAIRED_DEVICES));
}

/** 对外展示用：绝不带 tokenHash。 */
export function publicDevices(store) {
  return listPairedDevices(store).map((device) => ({
    id: device.id,
    name: device.name,
    createdAt: device.createdAt,
    lastSeenAt: device.lastSeenAt,
    lastIp: device.lastIp,
    revoked: Boolean(device.revokedAt),
  }));
}

/**
 * 生成一次性配对码；重复生成会覆盖上一个（旧码立即失效）。
 * @returns {{code: string, expiresAt: number}}
 */
export function createPairingCode({ store, ttlMs = PAIR_CODE_TTL_MS, now = Date.now(), random = randomBytes } = {}) {
  const bytes = random(4);
  const numeric = ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0;
  const code = String(numeric % 1000000).padStart(6, '0');
  const entry = { code, expiresAt: now + Math.max(60_000, Number(ttlMs) || PAIR_CODE_TTL_MS) };
  store?.setConfig?.(PAIR_CODE_KEY, entry);
  return entry;
}

export function readPairingCode(store) {
  const raw = store?.getConfig?.(PAIR_CODE_KEY, null);
  if (!raw || typeof raw !== 'object') return null;
  const code = String(raw.code ?? '');
  const expiresAt = Number(raw.expiresAt) || 0;
  if (!/^\d{6}$/.test(code) || !expiresAt) return null;
  return { code, expiresAt };
}

export function clearPairingCode(store) {
  store?.deleteConfig?.(PAIR_CODE_KEY);
}

/**
 * 校验配对码并签发设备令牌（一次性：成功即作废）。
 * @returns {{device: object, token: string}|null}
 */
export function consumePairingCode({
  store,
  code,
  name = '平板',
  now = Date.now(),
  ip = '',
  random = randomBytes,
} = {}) {
  const entry = readPairingCode(store);
  if (!entry) return null;
  if (now > entry.expiresAt) {
    clearPairingCode(store);
    return null;
  }
  if (String(code ?? '').trim() !== entry.code) return null;

  const token = `${TOKEN_PREFIX}${random(24).toString('hex')}`;
  const device = {
    id: `dev_${random(6).toString('hex')}`,
    name: String(name ?? '平板').trim().slice(0, 40) || '平板',
    tokenHash: hashToken(token),
    createdAt: now,
    lastSeenAt: now,
    lastIp: String(ip ?? '').slice(0, 64),
    revokedAt: null,
  };
  const devices = listPairedDevices(store);
  devices.push(device);
  saveDevices(store, devices);
  clearPairingCode(store);
  return { device, token };
}

/**
 * 校验设备令牌。
 * @returns {object|null} 设备记录（不含 tokenHash 以外字段由调用方决定）
 */
export function verifyDeviceToken(store, token, { now = Date.now(), touch = true } = {}) {
  const value = String(token ?? '');
  if (!value.startsWith(TOKEN_PREFIX)) return null;
  const digest = hashToken(value);
  const devices = listPairedDevices(store);
  const index = devices.findIndex((device) => safeEqualHex(device.tokenHash, digest));
  if (index < 0) return null;
  const device = devices[index];
  if (device.revokedAt) return null;
  if (touch) {
    devices[index] = { ...device, lastSeenAt: now };
    saveDevices(store, devices);
  }
  return device;
}

export function revokePairedDevice(store, id) {
  const devices = listPairedDevices(store);
  const index = devices.findIndex((device) => device.id === String(id ?? ''));
  if (index < 0) return false;
  devices[index] = { ...devices[index], revokedAt: Date.now() };
  saveDevices(store, devices);
  return true;
}

export default {
  PAIRED_DEVICES_KEY,
  PAIR_CODE_KEY,
  PAIR_CODE_TTL_MS,
  MAX_PAIRED_DEVICES,
  hashToken,
  listPairedDevices,
  publicDevices,
  createPairingCode,
  readPairingCode,
  clearPairingCode,
  consumePairingCode,
  verifyDeviceToken,
  revokePairedDevice,
};
