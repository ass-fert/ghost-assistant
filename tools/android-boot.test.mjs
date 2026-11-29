/**
 * Android 内置服务入口：启动参数校验 + 真实起一套回环服务。
 *
 * 这里不 mock `createApp`：跑的就是设备上那一个组合根，只是把端口换成随机可用端口、
 * 把数据目录换成临时目录，以此证明「同一份服务端代码可以在 App 内以 127.0.0.1 起起来」。
 */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../server/config.mjs';
import {
  BUNDLED_ASTRBOT_VERSION,
  launchEnv,
  parseLaunch,
  startAndroidServer,
} from '../server/android-main.mjs';
import { startFakePythonBridge } from './fake-python-bridge.mjs';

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

test('android: 进程内 AstrBot 版本常量不漂移', async () => {
  const version = (await readFile(new URL('../vendor/astrbot/VERSION', import.meta.url), 'utf8')).trim();
  assert.equal(BUNDLED_ASTRBOT_VERSION, version, 'BUNDLED_ASTRBOT_VERSION 必须与 vendor/astrbot/VERSION 一致');
});

test('android: Python 桥参数校验与 AstrBot 开关联动', () => {
  const token = 'c'.repeat(32);
  const launch = parseLaunch(baseLaunch({ pythonBridge: { port: 18899, token } }));
  assert.deepEqual(launch.pythonBridge, { port: 18899, token });
  assert.equal(launch.astrbot, true);
  assert.equal(launchEnv(launch).ASTRBOT_ENABLED, '1');
  assert.equal(launchEnv(launch).ASTRBOT_AUTO_START, '1');
  assert.equal(launchEnv(launch).ASTRBOT_HOME, join(launch.dataDir, 'astrbot'));

  assert.equal(parseLaunch(baseLaunch()).astrbot, false);
  assert.equal(parseLaunch(baseLaunch()).pythonBridge, null);

  assert.throws(() => parseLaunch(baseLaunch({ pythonBridge: { token } })), /pythonBridge\.port 必填/);
  assert.throws(() => parseLaunch(baseLaunch({ pythonBridge: { port: 18899, token: 'short' } })), /token 至少/);
  assert.throws(() => parseLaunch(baseLaunch({ pythonBridge: { port: 70000, token } })), /1-65535/);
});

test('android: 进程内起服务，健康检查与桥鉴权都走回环', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'ghost-android-'));  const bridgePort = await freePort();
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

test('android: 有 Python 桥时 AstrBot 以进程内宿主自动启动并可直连对话', async (t) => {
  const fake = await startFakePythonBridge({ token: TOKEN });
  t.after(() => fake.close());
  const dataDir = await mkdtemp(join(tmpdir(), 'ghost-android-astrbot-'));
  const launch = baseLaunch({
    dataDir,
    bridgePort: await freePort(),
    adminPort: await freePort(),
    marketPort: await freePort(),
    pythonBridge: { port: fake.port, token: TOKEN },
  });

  const { app, ready } = await startAndroidServer(launch, { logger: silent });
  t.after(async () => {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  });

  assert.equal(ready.astrbot, 'enabled');
  assert.equal(ready.astrbotHost, 'inprocess');
  assert.equal(app.astrbot.status().host.kind, 'inprocess');

  for (let i = 0; i < 80 && !app.astrbot.isReady(); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.equal(app.astrbot.isReady(), true, '进程内 AstrBot 应在自动启动后就绪');

  const reply = await app.astrbot.chat('你好');
  assert.equal(reply.text, '桥回复：你好');
  assert.ok(fake.calls.some((call) => call.op === 'start' && call.params.rootDir.includes('astrbot')));
});
