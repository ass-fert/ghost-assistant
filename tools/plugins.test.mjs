/**
 * 插件运行时回归测试（M0）：错误路径、崩溃禁用、按 URL 鉴权的 net_open。
 *
 * 沙盒与网络都通过 PluginManager 的构造参数注入假实现，测试不启动 Worker、
 * 不访问真实网络；插件包用 zip 写入器现场生成。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PluginManager,
  fetchTextLimited,
  normalizeNetArgs,
  writeZip,
} from '../web/src/core/plugins/index.js';

const MANIFEST = {
  id: 'demo.tool',
  name: '演示工具',
  version: '1.0.0',
  apiVersion: 1,
  type: 'service',
  entry: { wasm: 'tool.wasm' },
  permissions: [],
  tools: [
    {
      name: 'echo',
      description: '回显参数',
      parameters: { type: 'object', properties: {} },
      riskLevel: 'low',
    },
    {
      name: 'unlock',
      description: '高风险动作',
      parameters: { type: 'object', properties: {} },
      riskLevel: 'high',
    },
  ],
};

function manifest(overrides = {}) {
  return { ...MANIFEST, ...overrides };
}

function pluginZip(overrides) {
  return writeZip({
    'manifest.json': JSON.stringify(manifest(overrides)),
    'tool.wasm': new Uint8Array([0x00, 0x61, 0x73, 0x6d]),
  });
}

function createDb({ devmode = true } = {}) {
  const audits = [];
  const saved = [];
  return {
    audits,
    saved,
    async getKv(key, fallback) { return fallback; },
    async getConfig(key, fallback) { return key === 'devmode' ? devmode : fallback; },
    async savePlugin(record) { saved.push(record); },
    async deletePlugin() {},
    async appendAudit(entry) { audits.push(entry); },
  };
}

function createSandbox({ failTimes = 0, result = { ok: true } } = {}) {
  const calls = [];
  const state = { created: 0, disposed: 0 };
  const factory = () => {
    state.created += 1;
    let failures = failTimes;
    return {
      async init() {},
      async callTool(name, args) {
        calls.push({ name, args });
        if (failures > 0) {
          failures -= 1;
          throw new Error('wasm 模块崩溃');
        }
        return typeof result === 'function' ? result(name, args) : result;
      },
      dispose() { state.disposed += 1; },
    };
  };
  return { factory, calls, state };
}

async function setup({ devmode = true, fetchImpl, sandboxOptions, manifestOverrides, trust = 'official' } = {}) {
  const db = createDb({ devmode });
  const events = [];
  const toasts = [];
  const sandbox = createSandbox(sandboxOptions);
  const manager = new PluginManager({
    db,
    sandboxFactory: sandbox.factory,
    fetchImpl: fetchImpl ?? (() => { throw new Error('测试不应发起真实网络请求'); }),
    toast: (text) => toasts.push(text),
    onEvent: (event) => events.push(event),
  });
  const record = await manager.installBuffer(pluginZip(manifestOverrides), { source: 'test' });
  // 安装路径只决定信任等级；测试执行路径时把记录提升为受信任，避免被「未签名不可执行」提前拦截
  record.trust = trust;
  return { manager, record, db, events, toasts, sandbox };
}

/* ------------------------------ callTool ------------------------------ */

test('callTool 调用沙盒并写入审计', async () => {
  const { manager, db } = await setup({ sandboxOptions: { result: { ok: true, hello: '幽灵' } } });
  const result = await manager.callTool('demo.tool.echo', { text: '你好' });
  assert.deepEqual(result, { ok: true, hello: '幽灵' });
  assert.equal(db.audits.length, 1);
  assert.equal(db.audits[0].tool, 'demo.tool.echo');
  assert.equal(db.audits[0].source, 'plugin');
});

test('callTool 抛错时保留真实错误并累计崩溃次数（回归：catch 里引用未定义的 id）', async () => {
  const { manager, record, db, events } = await setup({ sandboxOptions: { failTimes: 1 } });
  await assert.rejects(() => manager.callTool('demo.tool.echo', {}), /wasm 模块崩溃/);
  assert.equal(record.crashCount, 1);
  assert.equal(record.enabled, true);
  const errorEvent = events.find((event) => event.type === 'error');
  assert.ok(errorEvent, '应发出 error 事件');
  assert.equal(errorEvent.id, 'demo.tool');
  assert.equal(errorEvent.message, 'wasm 模块崩溃');
  assert.equal(db.audits.at(-1).result.error, 'wasm 模块崩溃');
});

test('callTool 连续崩溃 3 次后自动禁用并提示', async () => {
  const { manager, record, toasts } = await setup({ sandboxOptions: { failTimes: 3 } });
  for (let i = 0; i < 3; i += 1) {
    await assert.rejects(() => manager.callTool('demo.tool.echo', {}), /wasm 模块崩溃/);
  }
  assert.equal(record.crashCount, 3);
  assert.equal(record.enabled, false);
  assert.match(toasts.at(-1) ?? '', /连续崩溃 3 次/);
  await assert.rejects(() => manager.callTool('demo.tool.echo', {}), /插件已禁用/);
});

test('callTool 拒绝自签名插件调用高风险工具', async () => {
  const { manager, sandbox } = await setup({
    trust: 'self_signed',
    manifestOverrides: { permissions: ['device:control'] },
  });
  await assert.rejects(() => manager.callTool('demo.tool.unlock', {}), /不得调用高风险工具/);
  assert.equal(sandbox.calls.length, 0, '被拒绝的调用不应进入沙盒');
});

test('callTool 拒绝未签名插件执行', async () => {
  const { manager } = await setup({ trust: 'unsigned' });
  await assert.rejects(() => manager.callTool('demo.tool.echo', {}), /未签名插件不可执行/);
});

test('callTool 对未知插件与未知工具给出明确错误', async () => {
  const { manager } = await setup();
  await assert.rejects(() => manager.callTool('nope.echo', {}), /插件未安装/);
  await assert.rejects(() => manager.callTool('demo.tool.nope', {}), /插件未安装/);
});

/* ------------------------------ net_open ------------------------------ */

test('normalizeNetArgs 只接受 TLS 且要求合法 URL', () => {
  const parsed = normalizeNetArgs({ url: 'https://api.example.com/v1?q=1' });
  assert.equal(parsed.host, 'api.example.com');
  assert.equal(parsed.protocol, 'https');
  assert.throws(() => normalizeNetArgs({ url: 'http://api.example.com' }), /只允许 TLS/);
  assert.throws(() => normalizeNetArgs({ url: 'not a url' }), /网络地址不合法/);
  assert.throws(() => normalizeNetArgs({ url: '/relative/path' }), /网络地址不合法/);
});

/** 直接构造已安装记录：hostCall 只关心权限与信任等级，不需要真实 ZIP。 */
function setupHost({ permissions = [], trust = 'official', fetchImpl } = {}) {
  const db = createDb();
  const manager = new PluginManager({
    db,
    fetchImpl: fetchImpl ?? (() => { throw new Error('测试不应发起真实网络请求'); }),
  });
  const record = {
    id: 'demo.tool',
    name: '演示工具',
    enabled: true,
    trust,
    permissions,
    storage: {},
    manifest: manifest({ permissions }),
  };
  manager.records.set(record.id, record);
  return { manager, record };
}

test('net_open 按实际 URL 的域名鉴权（回归：初检读 args.host 永不通过）', async () => {
  const requested = [];
  const { manager, record } = setupHost({
    permissions: ['network:connect:api.example.com'],
    fetchImpl: async (url) => {
      requested.push(String(url));
      return new Response('pong', { status: 200 });
    },
  });

  const result = await manager.hostCall(record, 'net_open', { url: 'https://api.example.com/ping' });
  assert.deepEqual(result, { status: 200, body: 'pong' });
  assert.deepEqual(requested, ['https://api.example.com/ping']);

  await assert.rejects(
    () => manager.hostCall(record, 'net_open', { url: 'https://evil.example.net/ping' }),
    /域名不在插件授权范围/,
  );
  assert.equal(requested.length, 1, '未授权域名不应发起请求');
});

test('net_open 非 TLS 与畸形 URL 在发起请求前被拒绝', async () => {
  let called = false;
  const { manager, record } = setupHost({
    permissions: ['network:connect:*'],
    fetchImpl: async () => { called = true; return new Response(''); },
  });
  await assert.rejects(() => manager.hostCall(record, 'net_open', { url: 'http://api.example.com' }), /只允许 TLS/);
  await assert.rejects(() => manager.hostCall(record, 'net_open', { url: '::' }), /网络地址不合法/);
  assert.equal(called, false);
});

test('net_open 拒绝未签名插件的网络能力', async () => {
  const { manager, record } = setupHost({ permissions: ['network:connect:*'], trust: 'unsigned' });
  await assert.rejects(
    () => manager.hostCall(record, 'net_open', { url: 'https://api.example.com' }),
    /未签名插件不得联网/,
  );
});

/* ------------------------------ 响应上限 ------------------------------ */

test('fetchTextLimited 超过响应上限时中止', async () => {
  const big = 'x'.repeat(2048);
  const fetchImpl = async () => new Response(big, { status: 200 });
  await assert.rejects(() => fetchTextLimited(fetchImpl, 'https://a.example.com', { maxBytes: 64 }), /上限/);
});

test('fetchTextLimited 正常读取文本', async () => {
  const fetchImpl = async () => new Response('你好', { status: 201 });
  const result = await fetchTextLimited(fetchImpl, 'https://a.example.com');
  assert.deepEqual(result, { status: 201, body: '你好' });
});

/* ------------------------------ 面板元数据（ui.panel） ------------------------------ */

const PANEL_MANIFEST = {
  type: 'ui_page',
  entry: { ui: 'ui/page.json' },
  permissions: ['ui:panel'],
  ui: { panel: { title: '助眠', icon: '🌙', order: 20 } },
};

test('ui.panel 插件安装后进入 listPanels，停用后从面板栏消失', async () => {
  const { manager, record } = await setup({ manifestOverrides: PANEL_MANIFEST });
  const panels = manager.listPanels();
  assert.equal(panels.length, 1);
  assert.deepEqual(
    { id: panels[0].id, title: panels[0].title, icon: panels[0].icon, order: panels[0].order },
    { id: 'demo.tool', title: '助眠', icon: '🌙', order: 20 },
  );
  assert.ok(panels[0].permissions.includes('ui:panel'));

  await manager.setEnabled(record.id, false);
  assert.equal(manager.listPanels().length, 0, '停用后面板栏不再列出');
  const all = manager.listPanels({ enabledOnly: false });
  assert.equal(all.length, 1, '控制台管理页仍需看到已停用面板');
  assert.equal(all[0].enabled, false);
  await manager.setEnabled(record.id, true);
  assert.equal(manager.listPanels().length, 1, '重新启用恢复');
});

test('ui.panel 必须同时申请 ui:panel 权限', async () => {
  await assert.rejects(
    () => setup({ manifestOverrides: { ...PANEL_MANIFEST, permissions: [] } }),
    /必须同时申请 ui:panel 权限/,
  );
});

test('只有 ui_page 插件可以声明 ui.panel', async () => {
  await assert.rejects(
    () => setup({ manifestOverrides: { ...PANEL_MANIFEST, type: 'service', entry: { wasm: 'tool.wasm' } } }),
    /只有 ui_page 插件可以声明 ui.panel/,
  );
});

test('ui.panel 字段校验：icon / title 长度与 order 类型', async () => {
  await assert.rejects(
    () => setup({ manifestOverrides: { ...PANEL_MANIFEST, ui: { panel: { icon: 'toolongicon' } } } }),
    /icon/,
  );
  await assert.rejects(
    () => setup({ manifestOverrides: { ...PANEL_MANIFEST, ui: { panel: { title: '这个面板标题真的很长' } } } }),
    /title/,
  );
  await assert.rejects(
    () => setup({ manifestOverrides: { ...PANEL_MANIFEST, ui: { panel: { order: 'abc' } } } }),
    /order/,
  );
});

test('未声明 ui.panel 的 ui_page 不进面板栏', async () => {
  const { manager } = await setup({
    manifestOverrides: { type: 'ui_page', entry: { ui: 'ui/page.json' }, permissions: ['ui:panel'] },
  });
  assert.deepEqual(manager.listPanels(), []);
});

/* ------------------------------ 宿主能力 ------------------------------ */

test('hostCall 未知能力与缺失权限都给出中文拒绝理由', async () => {
  const { manager, record } = await setup();
  await assert.rejects(() => manager.hostCall(record, 'no_such_method', {}), /未知宿主能力/);
  await assert.rejects(
    () => manager.hostCall(record, 'get_device_state', { deviceId: 'light_living_01' }),
    /缺少设备状态读取权限/,
  );
});

