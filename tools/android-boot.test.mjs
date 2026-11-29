/**
 * Android 内置服务入口：启动参数校验 + 真实起一套回环服务。
 *
 * 这里不 mock `createApp`：跑的就是设备上那一个组合根，只是把端口换成随机可用端口、
 * 把数据目录换成临时目录，以此证明「同一份服务端代码可以在 App 内以 127.0.0.1 起起来」。
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../server/config.mjs';
import { launchEnv, parseLaunch, startAndroidServer } from '../server/android-main.mjs';

const TOKEN = 'f'.repeat(32);
const PASSWORD = 'p'.repeat(20);

function baseLaunch(overrides = {}) {
  return {
    dataDir: join(tmpdir(), 'ghost-android-test'),
    token: TOKEN,
    adminPassword: PASSWORD,
    ...overrides,
  };
}

async function freePort() {
  return new Promise((resolvePort, rejectPort) => {
    const server = createServer();
    server.once('error', rejectPort);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolvePort(port));
    });
  });
}

const silent = { log() {}, warn() {}, error() {}, info() {} };

test('android: 启动参数拒绝相对 dataDir 与演示凭据', () => {
  assert.throws(() => parseLaunch(baseLaunch({ dataDir: 'server/data' })), /绝对路径/);
  assert.throws(() => parseLaunch(baseLaunch({ token: 'ghost-demo' })), /演示值/);
  assert.throws(() => parseLaunch(baseLaunch({ token: 'short' })), /至少 16 位/);
  assert.throws(() => parseLaunch(baseLaunch({ adminPassword: 'admin123' })), /至少 12 位/);
  assert.throws(() => parseLaunch('not-json'), /合法 JSON/);
});

test('android: 端口重复与非法 LLM 地址被拒绝', () => {
  assert.throws(() => parseLaunch(baseLaunch({ bridgePort: 9000, adminPort: 9000 })), /不能重复/);
  assert.throws(() => parseLaunch(baseLaunch({ bridgePort: 70000 })), /1-65535/);
  assert.throws(() => parseLaunch(baseLaunch({ llm: { baseUrl: 'ftp://x' } })), /http/);
});

test('android: 启动参数映射到生产模式 + 回环监听', () => {
  const launch = parseLaunch(baseLaunch());
  const env = launchEnv(launch);
  assert.equal(env.GHOST_ENV, 'production');
  assert.equal(env.BIND_HOST, '127.0.0.1');
  assert.equal(env.TOKEN, TOKEN);
  assert.equal(env.LLM_BASE_URL, undefined);

  const config = loadConfig(env);
  assert.equal(config.bindHost, '127.0.0.1');
  assert.equal(config.production, true);
  assert.equal(config.bridgePort, 8899);
  assert.equal(config.astrbot.enabled, false);
  assert.deepEqual(config.warnings, []);
});

test('android: 进程内起服务，健康检查与桥鉴权都走回环', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'ghost-android-'));
  const bridgePort = await freePort();
  const adminPort = await freePort();
  const marketPort = await freePort();
  const launch = baseLaunch({ dataDir, bridgePort, adminPort, marketPort });

  const { app, ready } = await startAndroidServer(launch, { logger: silent });
  t.after(async () => {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  });

  assert.equal(ready.bridgePort, bridgePort);
  assert.equal(ready.adminPort, adminPort);
  assert.ok(['sqlite', 'json'].includes(ready.store));

  const health = await fetch(`http://127.0.0.1:${adminPort}/health`);
  assert.equal(health.status, 200);
  const healthBody = await health.json();
  assert.equal(healthBody.ok, true);

  const unauthorized = await fetch(`http://127.0.0.1:${bridgePort}/api/health`);
  assert.equal(unauthorized.status, 401);

  const authorized = await fetch(`http://127.0.0.1:${bridgePort}/api/health?token=${TOKEN}`);
  assert.equal(authorized.status, 200);
  assert.equal((await authorized.json()).ok, true);
});
