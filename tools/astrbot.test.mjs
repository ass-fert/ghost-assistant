/** AstrBot 模块单元测试：配置、SSE 客户端、安装探测、进程监管、Agent 路由。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';

import {
  AstrBotError,
  HOST_KINDS,
  applyDashboardBinding,
  createAstrBotClient,
  createAstrBotRuntime,
  createDirectTransport,
  createHost,
  createInProcessHost,
  createSupervisor,
  inspectInstallation,
  inspectVendor,
  isProviderMissingReply,
  normalizeSettings,
  publicSettings,
  readAstrBotConfig,
  readDashboardUsername,
  readVendorVersion,
  reduceChatEvent,
  syncLlmProvider,
  validateSettings,
} from '../server/astrbot/index.mjs';
import { Agent } from '../server/agent/index.mjs';
import { maskConfigObject } from '../server/store/index.mjs';

const tempDirs = [];
function tempDir(prefix = 'ghost-astrbot-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}
process.on('exit', () => {
  for (const dir of tempDirs) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* 忽略清理失败 */
    }
  }
});

function fakeInstall(rootDir, version = readVendorVersion()) {
  const bin = process.platform === 'win32' ? 'Scripts' : 'bin';
  mkdirSync(join(rootDir, 'venv', bin), { recursive: true });
  writeFileSync(join(rootDir, 'venv', bin, process.platform === 'win32' ? 'python.exe' : 'python'), '');
  writeFileSync(join(rootDir, '.astrbot'), '');
  writeFileSync(
    join(rootDir, 'install.json'),
    JSON.stringify({ version, installedAt: new Date().toISOString(), source: 'vendored' }),
  );
}

/* ------------------------------ 配置 ------------------------------ */

test('AstrBot 配置：默认值、归一化与密钥脱敏', () => {
  const settings = normalizeSettings(
    { port: '6186', mode: 'remote', baseUrl: 'http://10.0.0.2:6185/', apiKey: 'abk_x' },
    { rootDir: 'D:/ghost/astrbot', dataDir: 'D:/ghost' },
  );
  assert.equal(settings.port, 6186);
  assert.equal(settings.baseUrl, 'http://10.0.0.2:6185');
  assert.equal(settings.apiKey, 'abk_x');
  assert.equal(settings.rootDir, 'D:/ghost/astrbot');

  const masked = publicSettings(settings);
  assert.equal(masked.apiKey, '******');
  assert.equal(masked.hasApiKey, true);
  assert.equal(masked.dashboardPassword, '');
});

test('AstrBot 配置：空密钥表示保持原值，而不是清空', () => {
  const base = normalizeSettings({ apiKey: 'abk_keep', dashboardPassword: 'pass' });
  const next = normalizeSettings({ apiKey: '', dashboardPassword: '******' }, base);
  assert.equal(next.apiKey, 'abk_keep');
  assert.equal(next.dashboardPassword, 'pass');
});

test('AstrBot 配置：非法端口/远程空地址/非法模式被拒绝', () => {
  assert.throws(() => validateSettings(normalizeSettings({ port: 70000 })), /端口/);
  assert.throws(
    () => validateSettings(normalizeSettings({ mode: 'remote', baseUrl: '' })),
    /远程模式/,
  );
  assert.throws(() => validateSettings(normalizeSettings({ installMirror: 'ftp://x' })), /镜像/);
});

/* ------------------------------ SSE 聚合 ------------------------------ */

test('reduceChatEvent：增量 plain 与 complete 以完整文本为准', () => {
  const state = { streamText: '', finalText: '', completeText: '', snapshotText: '', sessionId: '', error: '' };
  reduceChatEvent(state, { type: 'session_id', session_id: 's1' });
  reduceChatEvent(state, { type: 'plain', data: '你', streaming: true });
  reduceChatEvent(state, { type: 'plain', data: '好', streaming: true });
  reduceChatEvent(state, { type: 'complete', data: '你好呀', streaming: true });
  assert.equal(state.completeText, '你好呀');
  assert.equal(state.streamText, '你好');
  assert.equal(state.sessionId, 's1');
});

test('isProviderMissingReply 识别 AstrBot 未配置模型时的伪回复', () => {
  assert.equal(
    isProviderMissingReply('LLM 请求失败：未找到任何可用的对话模型（提供商）。请先在 WebUI 中配置并启用可用模型。'),
    true,
  );
  assert.equal(isProviderMissingReply('No available chat model'), true);
  assert.equal(isProviderMissingReply('今天天气不错'), false);
});

/* ------------------------------ AstrBot 配置写入 ------------------------------ */

test('AstrBot 配置文件：保留 BOM、写入监听地址、同步 provider', () => {
  const root = tempDir();
  mkdirSync(join(root, 'data'), { recursive: true });
  const file = join(root, 'data', 'cmd_config.json');
  writeFileSync(
    file,
    `\uFEFF${JSON.stringify({
      dashboard: { username: 'astrbot', host: '0.0.0.0', port: 6185 },
      provider: [{ id: 'user-provider', model: 'keep-me' }],
    })}`,
    'utf8',
  );

  assert.equal(readDashboardUsername(root), 'astrbot');
  assert.equal(applyDashboardBinding({ rootDir: root, host: '127.0.0.1', port: 7000 }), true);
  const bound = readAstrBotConfig(file);
  assert.equal(bound.bom, true);
  assert.equal(bound.config.dashboard.host, '127.0.0.1');
  assert.equal(bound.config.dashboard.port, 7000);

  assert.equal(
    syncLlmProvider({
      rootDir: root,
      provider: { baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'sk-x', model: 'ghost-test' },
      timeoutSeconds: 60,
    }),
    true,
  );
  const synced = readAstrBotConfig(file).config;
  assert.equal(synced.provider.length, 2);
  const ghost = synced.provider.find((item) => item.id === 'ghost-openai');
  assert.equal(ghost.model, 'ghost-test');
  assert.equal(ghost.api_base, 'http://127.0.0.1:9/v1');
  assert.deepEqual(ghost.key, ['sk-x']);

  syncLlmProvider({
    rootDir: root,
    provider: { baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'sk-y', model: 'ghost-test-2' },
  });
  const updated = readAstrBotConfig(file).config;
  assert.equal(updated.provider.length, 2, '重复同步不应新增 provider');
  assert.equal(updated.provider.find((item) => item.id === 'ghost-openai').model, 'ghost-test-2');
});

/* ------------------------------ HTTP 客户端 ------------------------------ */

test('AstrBot 客户端：登录、创建 Key、SSE 对话与错误映射', async () => {
  let chatBody = null;
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
      if (req.url === '/api/auth/setup-status') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', data: { setup_required: false } }));
        return;
      }
      if (req.url === '/api/auth/login' && req.method === 'POST') {
        assert.equal(body.username, 'astrbot');
        assert.equal(body.password, 'dashboard-pass');
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', data: { token: 'jwt-token', username: 'astrbot' } }));
        return;
      }
      if (req.url === '/api/v1/api-keys' && req.method === 'POST') {
        assert.equal(req.headers.authorization, 'Bearer jwt-token');
        assert.deepEqual(body.scopes, ['chat', 'config']);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', data: { api_key: 'abk_created' } }));
        return;
      }
      if (req.url === '/api/v1/chat' && req.method === 'POST') {
        chatBody = body;
        if (req.headers.authorization !== 'Bearer abk_bad') {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.write('data: {"type":"session_id","session_id":"s1"}\n\n');
          res.write('data: {"type":"plain","data":"第一段","streaming":true}\n\n');
          res.write('data: {"type":"complete","data":"第一段第二段","streaming":true}\n\n');
          res.end('data: {"type":"end","data":""}\n\n');
          return;
        }
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ status: 'error', message: 'Invalid API key' }));
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'error', message: 'not found' }));
    });
  });
  await new Promise((resolvePromise) => server.listen(0, '127.0.0.1', resolvePromise));
  const { port } = server.address();
  try {
    const client = createAstrBotClient({ baseUrl: `http://127.0.0.1:${port}` });
    const probe = await client.probe();
    assert.equal(probe.setup_required, false);
    const session = await client.login({ username: 'astrbot', password: 'dashboard-pass' });
    assert.equal(session.token, 'jwt-token');
    const key = await client.createApiKey({ jwt: session.token });
    assert.equal(key, 'abk_created');
    const reply = await client.chat({ text: '你好', apiKey: key, username: 'ghost', sessionId: 's1' });
    assert.equal(reply.text, '第一段第二段');
    assert.equal(chatBody.session_id, 's1');
    assert.equal(chatBody.message[0].text, '你好');
    await assert.rejects(
      () => client.chat({ text: 'x', apiKey: 'abk_bad', username: 'ghost', sessionId: 's1' }),
      (error) => error instanceof AstrBotError && error.status === 401,
    );
  } finally {
    await new Promise((resolvePromise) => server.close(resolvePromise));
  }
});

/* ------------------------------ 安装与监管 ------------------------------ */

test('inspectInstallation 识别未安装与已安装目录（版本跟随内嵌源码）', () => {
  const root = tempDir();
  assert.equal(inspectInstallation(root).installed, false);
  const version = readVendorVersion();
  fakeInstall(root, version);
  const info = inspectInstallation(root);
  assert.equal(info.installed, true);
  assert.equal(info.version, version);
  assert.equal(info.source, 'vendored');
});

test('内嵌 AstrBot 源码完整（源码 / Dashboard / requirements / LICENSE）', () => {
  const vendor = inspectVendor();
  assert.equal(vendor.present, true);
  assert.equal(vendor.dashboard, true);
  assert.equal(vendor.hasRequirements, true);
  assert.equal(vendor.license, true);
  assert.match(vendor.version, /^\d+\.\d+\.\d+$/);
});

test('supervisor：启动就绪、日志采集与停止', async () => {
  const root = tempDir();
  fakeInstall(root);
  const children = [];
  const spawnFn = () => {
    const child = new EventEmitter();
    child.pid = null;
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.exitCode = null;
    child.killed = false;
    child.kill = () => {
      child.killed = true;
      child.exitCode = 0;
      child.emit('close', 0, 'SIGTERM');
    };
    children.push(child);
    return child;
  };
  const supervisor = createSupervisor({
    rootDir: root,
    port: 6185,
    baseUrl: 'http://127.0.0.1:6185',
    logger: { log() {}, warn() {}, error() {} },
    spawnFn,
    probeFn: async () => true,
  });
  const status = await supervisor.start();
  assert.equal(status, 'running');
  assert.ok(supervisor.getLogs().some((line) => line.message.includes('启动 AstrBot')));
  children[0].stdout.emit('data', Buffer.from('Dashboard is ready\n'));
  assert.ok(supervisor.getLogs().some((line) => line.message.includes('Dashboard is ready')));
  await supervisor.stop();
  assert.equal(supervisor.status().status, 'stopped');
});

/* ------------------------------ 运行时 ------------------------------ */

function fakeStore(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getConfig: (key, fallback) => (data.has(key) ? data.get(key) : fallback),
    setConfig: (key, value) => data.set(key, value),
    dump: () => Object.fromEntries(data),
  };
}

test('运行时：禁用/启用配置持久化与状态接口', async () => {
  const root = tempDir();
  const store = fakeStore();
  const runtime = createAstrBotRuntime({
    store,
    dataDir: root,
    defaults: { enabled: false, autoStart: false, rootDir: join(root, 'astrbot') },
    logger: { log() {}, warn() {}, error() {} },
  });
  assert.equal(runtime.status().state, 'disabled');
  assert.equal(runtime.shouldAutoStart(), false);
  await runtime.updateSettings({ enabled: true, autoStart: false, username: 'ghost' });
  assert.equal(runtime.status().enabled, true);
  assert.equal(runtime.shouldAutoStart(), false);
  assert.equal(runtime.status().state, 'not-installed');
  assert.equal(store.dump()['astrbot.config'].enabled, true);
  await assert.rejects(() => runtime.chat('hi'), /尚未就绪|AstrBot/);
  await runtime.close();
});

test('运行时：远程模式只发 HTTP，不需要本地安装', async () => {
  const calls = [];
  const client = {
    async probe() {
      return { setup_required: false };
    },
    async chat(payload) {
      calls.push(payload);
      return { text: '远程 AstrBot 回复', sessionId: payload.sessionId };
    },
  };
  const runtime = createAstrBotRuntime({
    store: fakeStore(),
    dataDir: tempDir(),
    defaults: {
      enabled: true,
      mode: 'remote',
      baseUrl: 'http://10.0.0.9:6185',
      apiKey: 'abk_remote',
      autoStart: false,
    },
    logger: { log() {}, warn() {}, error() {} },
    clientFactory: () => client,
  });
  const started = await runtime.start();
  assert.equal(started.state, 'running');
  assert.equal(runtime.status().installed, false);
  const reply = await runtime.chat('远程你好');
  assert.equal(reply.text, '远程 AstrBot 回复');
  assert.equal(calls[0].apiKey, 'abk_remote');
  assert.equal(calls[0].username, 'ghost');

  client.chat = async () => ({ text: 'LLM 请求失败：未找到任何可用的对话模型（提供商）。' });
  await assert.rejects(
    () => runtime.chat('无模型'),
    (error) => error.code === 'ASTRBOT_NO_PROVIDER',
  );
  await runtime.close();
});

test('运行时：一键安装调用注入安装器并暴露进度', async () => {
  const root = tempDir();
  let installed = false;
  const runtime = createAstrBotRuntime({
    store: fakeStore(),
    dataDir: root,
    defaults: { enabled: true, autoStart: false, autoInstall: false, rootDir: join(root, 'astrbot') },
    logger: { log() {}, warn() {}, error() {} },
    installer: async ({ onProgress }) => {
      onProgress?.({ phase: 'pip', message: '安装依赖', percent: 42 });
      installed = true;
      return { version: '4.99.0' };
    },
  });
  await runtime.install();
  assert.equal(installed, true);
  assert.equal(runtime.status().install.status, 'done');
  assert.equal(runtime.status().install.percent, 100);
  await runtime.close();
});

test('AstrBot 配置：嵌套密钥在通用配置脱敏中不泄漏', () => {
  const masked = maskConfigObject({
    'astrbot.config': {
      mode: 'local',
      apiKey: 'abk_secret',
      dashboardPassword: 'DashboardPass1',
      nested: { token: 't', label: 'visible' },
    },
  });
  assert.equal(masked['astrbot.config'].mode, 'local');
  assert.equal(masked['astrbot.config'].apiKey, '******');
  assert.equal(masked['astrbot.config'].dashboardPassword, '******');
  assert.equal(masked['astrbot.config'].nested.token, '******');
  assert.equal(masked['astrbot.config'].nested.label, 'visible');
});

/* ------------------------------ Agent 路由 ------------------------------ */

function createTestStore() {
  const chats = [];
  return {
    chats,
    addChat(row) {
      chats.push(row);
    },
    listChat() {
      return { items: chats.slice().reverse() };
    },
    searchMemory() {
      return [];
    },
    addAudit() {},
  };
}

test('Agent：开放对话交给 AstrBot，设备控制仍走本地规则', async () => {
  const store = createTestStore();
  const calls = [];
  const astrbot = {
    isReady: () => true,
    async chat(text) {
      calls.push(text);
      return { text: 'AstrBot 的回复' };
    },
  };
  const agent = new Agent({ store, llm: null, astrbot });
  const spoken = [];
  const controlled = [];
  const ctx = {
    send() {},
    speak: (text) => spoken.push(text),
    control: async (deviceId, cmd) => {
      controlled.push({ deviceId, cmd });
      return true;
    },
  };

  const open = await agent.handleUtterance('给我讲个故事吧', ctx);
  assert.equal(open.source, 'astrbot');
  assert.deepEqual(calls, ['给我讲个故事吧']);
  assert.equal(spoken.at(-1), 'AstrBot 的回复');
  assert.equal(store.chats.at(-1).meta.source, 'astrbot');

  // 没有设备别名的“打开”不是家居控制，仍应交给 AstrBot。
  await agent.handleUtterance('打开音乐', ctx);
  assert.deepEqual(calls, ['给我讲个故事吧', '打开音乐']);

  const local = await agent.handleUtterance('打开客厅灯', ctx);
  assert.equal(calls.length, 2);
  assert.equal(local.source, 'rule');
  assert.deepEqual(controlled[0], { deviceId: 'light_living_01', cmd: { state: 'on' } });
});

test('Agent：AstrBot 失败时回退规则，不阻断对话', async () => {
  const store = createTestStore();
  const astrbot = {
    isReady: () => true,
    async chat() {
      throw new Error('模型未配置');
    },
  };
  const agent = new Agent({ store, llm: null, astrbot, logger: { warn() {}, log() {} } });
  const spoken = [];
  const ctx = { send() {}, speak: (text) => spoken.push(text), control: async () => true };
  const result = await agent.handleUtterance('你好呀', ctx);
  assert.equal(result.source, 'rule');
  assert.match(spoken.at(-1), /幽灵/);
});

/* ------------------- 宿主与传输（进程内 Chaquopy / M2） ------------------- */

const quiet = { log() {}, warn() {}, error() {} };

/** 假 Python 宿主：模拟平台层（Android + Chaquopy）注入的桥。 */
function fakePythonHost({ chatEnabled = true } = {}) {
  const state = { status: 'stopped', pid: 4242, startedAt: null, readyAt: null, lastError: '' };
  const calls = [];
  const bridge = {
    state,
    calls,
    async start(options) {
      calls.push({ op: 'start', options });
      state.status = 'starting';
      state.startedAt = Date.now();
      setTimeout(() => {
        state.status = 'running';
        state.readyAt = Date.now();
      }, 0);
    },
    async stop() {
      calls.push({ op: 'stop' });
      state.status = 'stopped';
    },
    status() {
      return { ...state };
    },
    logs() {
      return [{ ts: 1, level: 'info', message: 'python host log' }];
    },
  };
  if (chatEnabled) {
    bridge.chat = async (payload) => {
      calls.push({ op: 'chat', payload });
      return { text: `直连回复：${payload.text}`, sessionId: payload.sessionId };
    };
  }
  return bridge;
}

function installedRoot() {
  const root = tempDir();
  const astrbotRoot = join(root, 'astrbot');
  mkdirSync(astrbotRoot, { recursive: true });
  fakeInstall(astrbotRoot);
  return { root, astrbotRoot };
}

test('宿主工厂：按平台选择 process / inprocess，未知类型与缺失桥直接拒绝', () => {
  assert.equal(createHost(HOST_KINDS.process, { rootDir: tempDir() }).kind, 'process');

  const inproc = createHost(HOST_KINDS.inprocess, { rootDir: tempDir(), pythonHost: fakePythonHost() });
  assert.equal(inproc.kind, 'inprocess');
  assert.equal(inproc.hasDirectChat, true);

  assert.throws(() => createHost('chaquopy', {}), /未知的 AstrBot 宿主类型/);
  assert.throws(
    () => createInProcessHost({ rootDir: tempDir() }),
    (error) => error instanceof AstrBotError && error.code === 'ASTRBOT_HOST_MISSING',
  );
});

test('进程内宿主：启动、就绪、直连对话与停止，且显式关闭知识库', async () => {
  const bridge = fakePythonHost();
  const host = createInProcessHost({
    pythonHost: bridge,
    rootDir: tempDir(),
    port: 6185,
    readyTimeoutMs: 3000,
    logger: quiet,
  });

  assert.equal(await host.start(), 'running');
  assert.equal(host.status().status, 'running');

  const reply = await host.chat({ text: '你好', username: 'ghost', sessionId: 's1' });
  assert.equal(reply.text, '直连回复：你好');
  assert.equal(reply.sessionId, 's1');

  assert.ok(host.getLogs().some((line) => line.message.includes('python host log')));
  const started = bridge.calls.find((call) => call.op === 'start');
  assert.equal(started.options.knowledgeBase, false);
  assert.equal(started.options.config.knowledgeBase, false);

  await host.stop();
  assert.equal(host.status().status, 'stopped');
});

test('直连传输：不经 HTTP、无需 API Key，未就绪时明确报错', async () => {
  const host = createInProcessHost({
    pythonHost: fakePythonHost(),
    rootDir: tempDir(),
    port: 6185,
    readyTimeoutMs: 3000,
    logger: quiet,
  });
  const transport = createDirectTransport({ host });

  assert.equal(transport.supportsCredentials, false);
  await assert.rejects(
    () => transport.probe(),
    (error) => error instanceof AstrBotError && error.code === 'ASTRBOT_UNAVAILABLE',
  );

  await host.start();
  assert.deepEqual(await transport.probe(), { mode: 'inprocess', pid: 4242 });
  assert.equal(await transport.verifyApiKey(), true);

  const reply = await transport.chat({ text: '早', username: 'ghost', sessionId: 's2' });
  assert.equal(reply.text, '直连回复：早');
  assert.equal(reply.sessionId, 's2');
  await host.stop();
});

test('运行时：进程内宿主 + 直连传输，不构造 HTTP 客户端、不要求 API Key', async () => {
  const { root, astrbotRoot } = installedRoot();
  let clientCalls = 0;
  const runtime = createAstrBotRuntime({
    store: fakeStore(),
    dataDir: root,
    defaults: { enabled: true, autoStart: false, rootDir: astrbotRoot },
    logger: quiet,
    pythonHost: fakePythonHost(),
    clientFactory: () => {
      clientCalls += 1;
      throw new Error('进程内直连不应构造 HTTP 客户端');
    },
  });

  const started = await runtime.start();
  assert.equal(started.state, 'running');
  assert.equal(runtime.isReady(), true);

  const status = runtime.status();
  assert.equal(status.host.kind, 'inprocess');
  assert.equal(status.host.direct, true);
  assert.equal(status.config.apiKey, '');

  const reply = await runtime.chat('晚上好');
  assert.equal(reply.text, '直连回复：晚上好');
  assert.equal(clientCalls, 0);

  const tested = await runtime.testConnection();
  assert.equal(tested.ok, true);
  assert.match(tested.message, /进程内/);

  await runtime.close();
});

test('运行时：进程内宿主没给 chat() 时退回 loopback HTTP 契约', async () => {
  const { root, astrbotRoot } = installedRoot();
  const calls = [];
  const client = {
    async probe() {
      return { setup_required: false };
    },
    async verifyApiKey() {
      return true;
    },
    async chat(payload) {
      calls.push(payload);
      return { text: 'HTTP 回复', sessionId: payload.sessionId };
    },
  };
  const runtime = createAstrBotRuntime({
    store: fakeStore(),
    dataDir: root,
    defaults: { enabled: true, autoStart: false, rootDir: astrbotRoot, apiKey: 'abk_local' },
    logger: quiet,
    pythonHost: fakePythonHost({ chatEnabled: false }),
    clientFactory: () => client,
  });

  await runtime.start();
  assert.equal(runtime.status().host.direct, false);
  const reply = await runtime.chat('你好');
  assert.equal(reply.text, 'HTTP 回复');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].apiKey, 'abk_local');
  await runtime.close();
});
