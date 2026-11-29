/**
 * 平台 Python 桥（Android / Chaquopy）的协议与适配测试。
 *
 * 伙伴夹具 `tools/fake-python-bridge.mjs` 是一个**真的 TCP 服务**，扮演 Java 侧
 * `PythonBridgeServer`：走的是和生产完全相同的 line-JSON 协议，因此这些用例同时
 * 验证了「JS 客户端」「线协议」「pythonHost 契约」三件事。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  AstrBotError,
  createAstrBotRuntime,
  createInProcessHost,
  createPythonBridgeHost,
} from '../server/astrbot/index.mjs';
import { startFakePythonBridge } from './fake-python-bridge.mjs';

const TOKEN = 'a'.repeat(32);
const quiet = { log() {}, warn() {}, error() {} };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function bridgeFor(port, overrides = {}) {
  return createPythonBridgeHost({
    port,
    token: TOKEN,
    pollIntervalMs: 50,
    timeoutMs: 3000,
    logger: quiet,
    ...overrides,
  });
}

test('pythonHost 桥：启动 → 轮询就绪 → 直连对话 → 停止', async (t) => {
  const fake = await startFakePythonBridge({ token: TOKEN });
  t.after(() => fake.close());

  const host = createInProcessHost({
    pythonHost: bridgeFor(fake.port),
    rootDir: join(tmpdir(), 'ghost-bridge-root'),
    port: 6185,
    readyTimeoutMs: 4000,
    logger: quiet,
  });

  assert.equal(await host.start(), 'running');
  assert.equal(host.status().status, 'running');

  const reply = await host.chat({ text: '你好', username: 'ghost', sessionId: 's1' });
  assert.equal(reply.text, '桥回复：你好');
  assert.equal(reply.sessionId, 's1');

  // 日志走缓存快照：轮询到第 5 次才刷新，给它一点时间。
  await sleep(400);
  assert.ok(host.getLogs().some((line) => line.message.includes('已就绪')), '应能看到 Python 侧日志');

  const startCall = fake.calls.find((call) => call.op === 'start');
  assert.equal(startCall.params.knowledgeBase, false);
  assert.equal(startCall.params.config.knowledgeBase, false);

  await host.stop();
  assert.equal(host.status().status, 'stopped');
  assert.ok(fake.calls.some((call) => call.op === 'stop'));
});

test('pythonHost 桥：token 不匹配时启动失败且带明确错误码', async (t) => {
  const fake = await startFakePythonBridge({ token: TOKEN });
  t.after(() => fake.close());

  const host = bridgeFor(fake.port, { token: 'b'.repeat(32) });
  await assert.rejects(
    () => host.start({ rootDir: '/tmp/x', port: 6185 }),
    (error) => error instanceof AstrBotError && error.code === 'BRIDGE_UNAUTHORIZED',
  );
  await host.close();
});

test('pythonHost 桥：参数校验与不可达端口', async () => {
  assert.throws(() => bridgeFor(0), /端口/);
  assert.throws(() => bridgeFor(70000), /端口/);
  assert.throws(() => bridgeFor(1234, { token: 'short' }), /token/);
  assert.throws(() => bridgeFor(1234, { host: '10.0.0.2' }), /回环/);

  const unused = bridgeFor(1);
  await assert.rejects(
    () => unused.start({ rootDir: '/tmp/x' }),
    (error) => error instanceof AstrBotError && error.code === 'ASTRBOT_BRIDGE_CONNECT',
  );
  await unused.close();
});

test('运行时：进程内桥 + 平台自检（APK 无 venv）可启动并直连对话', async (t) => {
  const fake = await startFakePythonBridge({ token: TOKEN });
  t.after(() => fake.close());
  const dataDir = mkdtempSync(join(tmpdir(), 'ghost-bridge-runtime-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));

  const store = { getConfig: (_key, fallback) => fallback, setConfig: () => {} };
  const runtime = createAstrBotRuntime({
    store,
    dataDir,
    defaults: { enabled: true, autoStart: false, rootDir: join(dataDir, 'astrbot') },
    logger: quiet,
    pythonHost: bridgeFor(fake.port),
    installationInspector: (rootDir) => ({ rootDir, installed: true, hasVenv: false, hasAstrBotRoot: true }),
    vendorInspector: () => ({ present: true, bundled: true, version: '4.29.4' }),
  });

  const started = await runtime.start();
  assert.equal(started.state, 'running');
  assert.equal(runtime.status().host.kind, 'inprocess');
  assert.equal(runtime.status().host.direct, true);

  const reply = await runtime.chat('晚上好');
  assert.equal(reply.text, '桥回复：晚上好');

  // 进程内运行时没有 venv，也不应该再走 pip 安装。
  await assert.rejects(
    () => runtime.install(),
    (error) => error instanceof AstrBotError && error.code === 'ASTRBOT_INPROCESS_NO_INSTALL',
  );

  await runtime.close();
});
