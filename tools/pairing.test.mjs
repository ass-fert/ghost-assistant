/**
 * 设备配对：一次性配对码 → 一机一令牌 → 可撤销。
 *
 * 单元部分验证码的生命周期与令牌摘要；集成部分真起一个桥，
 * 走 HTTP 配对 + WS 鉴权，证明「平板拿到的令牌能连、撤销后连不上」。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import WebSocket from 'ws';

import { createBridge, publicDevices, revokePairedDevice } from '../server/bridge/index.mjs';
import {
  consumePairingCode,
  createPairingCode,
  listPairedDevices,
  readPairingCode,
  verifyDeviceToken,
} from '../server/bridge/pairing.mjs';

const quiet = { log() {}, warn() {}, error() {} };

function fakeStore() {
  const data = new Map();
  return {
    data,
    getConfig: (key, fallback) => (data.has(key) ? data.get(key) : fallback),
    setConfig: (key, value) => data.set(key, value),
    deleteConfig: (key) => data.delete(key),
  };
}

test('配对码：6 位、一次性、可过期，令牌只存摘要', () => {
  const store = fakeStore();
  const now = 1_700_000_000_000;
  const { code, expiresAt } = createPairingCode({ store, now, ttlMs: 60_000 });
  assert.match(code, /^\d{6}$/);
  assert.equal(expiresAt, now + 60_000);
  assert.deepEqual(readPairingCode(store), { code, expiresAt });

  // 错误令牌不匹配任何设备
  assert.equal(verifyDeviceToken(store, 'ghost_nope'), null);

  // 错误配对码不消耗真码
  assert.equal(consumePairingCode({ store, code: '000000', now }), null);
  assert.ok(readPairingCode(store), '错误尝试不应消耗配对码');

  const paired = consumePairingCode({ store, code, name: '客厅平板', now, ip: '127.0.0.1' });
  assert.ok(paired?.token?.startsWith('ghost_'));
  assert.equal(readPairingCode(store), null, '配对码必须一次性');
  assert.equal(consumePairingCode({ store, code, now }), null, '已用过的码不能再用');

  const saved = listPairedDevices(store);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].name, '客厅平板');
  assert.match(saved[0].tokenHash, /^[a-f0-9]{64}$/);
  assert.ok(!JSON.stringify(publicDevices(store)).includes(paired.token), '对外列表不得泄漏令牌');
  assert.equal(verifyDeviceToken(store, paired.token)?.id, saved[0].id);
  assert.equal(verifyDeviceToken(store, `ghost_${'0'.repeat(48)}`), null);

  // 过期后不可用
  const expiredStore = fakeStore();
  const expired = createPairingCode({ store: expiredStore, now, ttlMs: 60_000 });
  assert.equal(consumePairingCode({ store: expiredStore, code: expired.code, now: now + 120_000 }), null);

  assert.equal(revokePairedDevice(store, saved[0].id), true);
  assert.equal(verifyDeviceToken(store, paired.token), null, '撤销后令牌立即失效');
  assert.equal(revokePairedDevice(store, 'dev_missing'), false);
});

function connectWs(port, token) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(token)}`);
    socket.on('open', () => resolve(socket));
    socket.on('unexpected-response', (_request, response) => reject(new Error(`HTTP ${response.statusCode}`)));
    socket.on('error', reject);
  });
}

test('桥：配对码换令牌 → HTTP/WS 均可用 → 撤销后拒绝', async (t) => {
  const store = fakeStore();
  const bridge = createBridge({ port: 0, host: '127.0.0.1', token: 'master-token-1234', store, logger: quiet });
  await bridge.start();
  t.after(() => bridge.close());
  const port = bridge.http.address().port;
  const base = `http://127.0.0.1:${port}`;

  assert.equal((await fetch(`${base}/api/health`)).status, 401, '未带令牌应 401');

  const { code } = createPairingCode({ store });
  const pairResponse = await fetch(`${base}/api/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code, name: '书房平板' }),
  });
  assert.equal(pairResponse.status, 200);
  const paired = await pairResponse.json();
  assert.ok(paired.token?.startsWith('ghost_'));

  const health = await fetch(`${base}/api/health?token=${encodeURIComponent(paired.token)}`);
  assert.equal(health.status, 200, '设备令牌应能访问 HTTP 接口');

  const socket = await connectWs(port, paired.token);
  assert.equal(socket.readyState, WebSocket.OPEN);
  socket.close();

  // 主令牌仍然可用（运维/后台兼容）
  assert.equal((await fetch(`${base}/api/health?token=master-token-1234`)).status, 200);

  // 撤销后同一令牌在 HTTP 与 WS 两个入口都失效
  revokePairedDevice(store, publicDevices(store)[0].id);
  assert.equal((await fetch(`${base}/api/health?token=${encodeURIComponent(paired.token)}`)).status, 401);
  await assert.rejects(() => connectWs(port, paired.token), /HTTP 401/);

  // 错误配对码：400；连续尝试后限流 429
  let limited = false;
  for (let i = 0; i < 15; i += 1) {
    const response = await fetch(`${base}/api/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: '000000' }),
    });
    if (response.status === 429) {
      limited = true;
      break;
    }
    assert.equal(response.status, 400);
  }
  assert.equal(limited, true, '同一 IP 连续尝试应触发限流');
});
