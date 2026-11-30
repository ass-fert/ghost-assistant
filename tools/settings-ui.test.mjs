/**
 * 设置弹层的结构测试（v3）：一级 5 行 → 二级页，开发者区默认锁定。
 *
 * 用最小 DOM 桩执行真实的 render()，断言：
 *   - 一级只有 5 行，不再有「控制台」与「设备权限」墙；
 *   - 助手页覆盖 schema 的对话/语音字段，且不重复；
 *   - 开发者页默认不含任何设置控件，解锁后字段数与 schema 一致；
 *   - 摘要与归一化后的值按预期显示。
 *
 * 不引入 jsdom：桩只实现 render/bind 用到的少量接口。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

class FakeElement {
  constructor(id = '') {
    this.id = id;
    this.hidden = false;
    this.className = '';
    this.textContent = '';
    this.scrollTop = 0;
    this._html = '';
    this.dataset = {};
    const classes = new Set();
    this.classList = {
      add: (...names) => names.forEach((name) => classes.add(name)),
      remove: (...names) => names.forEach((name) => classes.delete(name)),
      contains: (name) => classes.has(name),
      toggle: (name, force) => {
        const next = force === undefined ? !classes.has(name) : Boolean(force);
        if (next) classes.add(name);
        else classes.delete(name);
        return next;
      },
    };
  }

  set innerHTML(value) { this._html = String(value); }
  get innerHTML() { return this._html; }
  addEventListener() {}
  removeEventListener() {}
  setAttribute() {}
  getAttribute() { return null; }
  append() {}
  querySelector() { return new FakeElement(); }
  querySelectorAll() { return []; }
}

const sheetNodes = new Map();
globalThis.document = {
  getElementById(id) {
    if (!sheetNodes.has(id)) sheetNodes.set(id, new FakeElement(id));
    return sheetNodes.get(id);
  },
  createElement() { return new FakeElement(); },
  createTextNode(text) { return { textContent: text }; },
  body: new FakeElement('body'),
  visibilityState: 'visible',
};
globalThis.window = { setTimeout: (fn) => setTimeout(fn, 0), location: { search: '' }, confirm: () => false };
globalThis.requestAnimationFrame = (fn) => fn();

const load = (relative) => import(new URL(relative, import.meta.url).href);
const { createSettingsSheet } = await load('../web/src/ui/settings/index.js');
const { normalizeSettings, sectionsOf, SETTING_FIELDS, SETTINGS_VERSION } = await load('../web/src/core/settings-schema.js');
const { createLogBuffer } = await load('../web/src/core/log-buffer.js');

const settings = normalizeSettings({
  wsUrl: 'ws://127.0.0.1:8899/ws',
  wsToken: 'demo-token-1234',
  micLevelThreshold: 0.12345,
  networkPreset: 'weak',
});
const connection = 'online';
const modelState = {
  configured: true,
  source: 'settings',
  baseUrl: 'https://api.example.com/v1',
  model: 'gpt-4o-mini',
  hasKey: true,
  keyTail: '3f2a',
  maskedKey: '••••3f2a',
};
const ttsState = {
  configured: true,
  source: 'settings',
  baseUrl: 'https://api.example.com/v1',
  model: 'tts-1',
  hasKey: true,
  keyTail: '9abc',
  maskedKey: '••••9abc',
};

const logs = createLogBuffer({ now: () => Date.parse('2026-11-29T00:00:00Z') });
logs.warn('ws', '连接中断，等待重连', { token: 'secret-token' });

const sheet = createSettingsSheet({
  store: { get: () => ({ settings, connection }), subscribe() {} },
  home: { triggerDemoAlert() {} },
  actions: {
    updateSettings() {}, reconnect() {}, setModel() {}, importModel() {},
    setVoiceWatch() {}, openConsole() {}, exportSettings() {}, resetTunables() {},
    clearLocalData: async () => true,
  },
  toast: () => {},
  dialog: { request: async () => true },
  platform: { appVersion: () => '0.5.0' },
  llm: {
    getCached: () => modelState,
    refresh: async () => modelState,
    save: async () => modelState,
    test: async () => ({ ok: true, latencyMs: 12 }),
  },
  logs,
  voice: {
    listVoices: () => [{ value: 'Xiaoxiao', label: 'Xiaoxiao（zh-CN）' }],
    nativeEngineLabel: 'Google 语音服务',
    nativeVoiceDataSupported: true,
    refreshVoices: () => [{ value: 'Xiaoxiao', label: 'Xiaoxiao（zh-CN）' }],
    openVoiceData: () => true,
  },
  tts: {
    getCached: () => ttsState,
    refresh: async () => ttsState,
    save: async () => ttsState,
    test: async () => ({ ok: true, bytes: 1024, latencyMs: 120, voice: 'nova' }),
  },
});

function htmlOf() {
  return document.getElementById('settings-sheet').innerHTML;
}

/* ------------------------------ 一级列表 ------------------------------ */

sheet.render();
const listHtml = htmlOf();

test('一级设置只有 5 行：连接 / 助手 / 外观 / 高级 / 开发者', () => {
  const pages = [...listHtml.matchAll(/data-page="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(pages, ['connection', 'assistant', 'appearance', 'advanced', 'developer']);
});

test('一级列表不再复制控制台与设备权限墙', () => {
  assert.ok(!listHtml.includes('设备权限'), '设备权限入口应移除');
  assert.ok(!listHtml.includes('data-console='), '控制台入口不应出现在设置里');
  assert.ok(listHtml.includes('关于与第三方许可'));
  assert.ok(listHtml.includes('v0.5.0'));
});

test('未解锁时开发者行显示需要密码', () => {
  assert.ok(listHtml.includes('需要密码'));
  assert.ok(listHtml.includes('🔒'));
});

test('连接摘要显示状态与主机', () => {
  assert.ok(listHtml.includes('已连接 · 127.0.0.1:8899'));
});

test('高级摘要使用预设中文名', () => {
  assert.ok(listHtml.includes('网络 弱网'));
});

/* ------------------------------ 助手页 ------------------------------ */

sheet.navigate('assistant');
const assistantHtml = htmlOf();
const assistantFields = SETTING_FIELDS.filter((field) => ['dialogue', 'voice'].includes(field.sectionId));

test('助手页覆盖对话与语音字段且不重复', () => {
  const keys = [...assistantHtml.matchAll(/data-setting="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(keys.length, assistantFields.length);
  assert.equal(new Set(keys).size, keys.length, '字段不重复');
  for (const field of assistantFields) assert.ok(keys.includes(field.key), `缺少字段 ${field.key}`);
});

test('助手页显示模型服务状态与密钥尾号，但不回显明文', () => {
  assert.ok(assistantHtml.includes('已配置（平板设置）· gpt-4o-mini · 密钥尾号 3f2a'));
  assert.ok(assistantHtml.includes('id="llm-base"'));
  assert.ok(assistantHtml.includes('id="llm-key"'));
  assert.ok(assistantHtml.includes('type="password"'));
  assert.ok(!assistantHtml.includes('secret-token'));
});

test('语音音色使用系统 TTS 动态选项', () => {
  assert.ok(assistantHtml.includes('自动（系统默认中文音色）'), '自动档说明应与原生实现一致');
  assert.ok(assistantHtml.includes('Xiaoxiao（zh-CN）'));
});

test('语音分组包含音色来源与在线音色输入', () => {
  assert.ok(assistantHtml.includes('data-setting="ttsSource"'));
  assert.ok(assistantHtml.includes('data-setting="ttsOnlineVoice"'));
  assert.ok(assistantHtml.includes('list="setting-suggest-ttsOnlineVoice"'));
});

test('本地语音包面板显示引擎并提供下载/刷新入口', () => {
  assert.ok(assistantHtml.includes('本地语音包'));
  assert.ok(assistantHtml.includes('当前引擎：Google 语音服务'));
  assert.ok(assistantHtml.includes('id="tts-open-voices"'));
  assert.ok(assistantHtml.includes('id="tts-refresh-voices"'));
  assert.ok(!assistantHtml.includes('disabled>下载 / 管理语音包'), '原生外壳应可打开语音设置');
});

test('在线语音面板展示服务端配置且只回显密钥尾号', () => {
  assert.ok(assistantHtml.includes('在线语音合成'));
  assert.ok(assistantHtml.includes('id="tts-base"'));
  assert.ok(assistantHtml.includes('已配置（平板设置）· tts-1 · 密钥尾号 9abc'));
  assert.ok(assistantHtml.includes('id="tts-key"'));
  assert.ok(!assistantHtml.includes('sk-tts-secret'), '不得回显明文密钥');
});

test('归一化后的值按步长显示', () => {
  assert.ok(assistantHtml.includes('value="0.12"'));
});

/* ------------------------------ 连接页 ------------------------------ */

sheet.navigate('connection');
const connectionHtml = htmlOf();

test('连接页折叠已保存令牌，只显示尾号', () => {
  assert.ok(connectionHtml.includes('已保存 ••••1234'));
  assert.ok(!connectionHtml.includes('demo-token-1234'), '不应回显令牌明文');
  assert.ok(connectionHtml.includes('id="token-edit" hidden'));
  assert.equal((connectionHtml.match(/id="save-conn"/g) ?? []).length, 1);
  assert.ok(!connectionHtml.includes('ping-conn'), '只保留一个连接按钮');
});

test('连接页状态合并为一行，不再堆说明文字', () => {
  assert.equal((connectionHtml.match(/id="conn-text"/g) ?? []).length, 1);
  assert.ok(connectionHtml.includes('AstrBot 由服务端托管'));
  assert.ok(!connectionHtml.includes('令牌只在建立连接时使用'));
});

/* ------------------------------ 开发者页 ------------------------------ */

sheet.navigate('developer');
const lockedHtml = htmlOf();
const developerFields = SETTING_FIELDS.filter((field) => field.sectionId === 'avatar-tuning');

test('开发者页默认锁定，不渲染任何开发者控件', () => {
  assert.ok(lockedHtml.includes('开发者选项'));
  assert.ok(lockedHtml.includes('data-dev-unlock'));
  assert.equal((lockedHtml.match(/data-setting="/g) ?? []).length, 0);
  assert.ok(!lockedHtml.includes('id="log-panel"'), '锁定时不渲染日志面板');
  assert.ok(!lockedHtml.includes('idleAmplitude'));
});

test('错误口令不渲染开发者区', () => {
  const result = sheet.submitDevPin('wrong-pin');
  assert.equal(result.ok, false);
  assert.equal(sheet.devUnlocked, false);
  assert.equal((htmlOf().match(/data-setting="/g) ?? []).length, 0);
});

test('正确口令解锁后字段数与 schema 一致', () => {
  const result = sheet.submitDevPin('admin123');
  assert.equal(result.ok, true);
  assert.equal(sheet.devUnlocked, true);
  const unlocked = htmlOf();
  const keys = [...unlocked.matchAll(/data-setting="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(keys.length, developerFields.length);
  for (const field of developerFields) assert.ok(keys.includes(field.key), `缺少控件 ${field.key}`);
  assert.ok(unlocked.includes('data-dev-banner'));
  assert.ok(unlocked.includes('id="log-panel"'));
});

test('锁定按钮收回开发者区', () => {
  sheet.lockDeveloper();
  assert.equal(sheet.devUnlocked, false);
  assert.ok(htmlOf().includes('开发者选项'));
});

test('Esc 先从二级页返回，再交给上层关闭', () => {
  assert.equal(sheet.page, 'developer');
  assert.equal(sheet.handleEscape(), true);
  assert.equal(sheet.page, null);
  assert.equal(sheet.handleEscape(), false);
});

test('本地音色被卸载后，设置里仍显示已保存值而不是悄悄回落到默认', () => {
  settings.ttsVoice = 'GhostVoice';
  sheet.navigate('assistant');
  const html = htmlOf();
  assert.match(html, /value="GhostVoice" selected/);
  assert.ok(html.includes('GhostVoice（当前不可用）'));
  settings.ttsVoice = '';
  sheet.navigate('assistant');
});

test('设置版本号随 schema 一起递增', () => {
  assert.equal(SETTINGS_VERSION, 3);
  assert.ok(sectionsOf('basic').length >= 5);
});
