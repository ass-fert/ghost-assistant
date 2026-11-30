import test from 'node:test';
import assert from 'node:assert/strict';

import { parseDuration, parseExpression, parseRule } from '../web/src/core/alerts.js';
import { createZip, readZipEntries } from '../server/market/index.mjs';
import { parseMessage } from '../web/src/core/protocol.js';
import { createBrowserPlatform } from '../web/src/platform/browser.js';
import { createAndroidPlatform } from '../web/src/platform/android.js';
import { serviceHost } from '../web/src/shared/host.js';
import { listModels, modelOf } from '../web/src/core/models.js';
import { isHighRisk, listDevices } from '../server/devices/index.mjs';
import {
  SETTING_FIELDS,
  defaultSettings,
  fieldOf,
  isDeveloperKey,
  normalizeSettings,
  sectionsOf,
} from '../web/src/core/settings-schema.js';

/* ------------------------------ 告警 DSL ------------------------------ */

test('parseDuration 支持 s/m/h 与纯数字', () => {
  assert.equal(parseDuration('120s'), 120);
  assert.equal(parseDuration('2m'), 120);
  assert.equal(parseDuration('1h'), 3600);
  assert.equal(parseDuration(30), 30);
  assert.throws(() => parseDuration('abc'), /时间格式错误/);
});

test('parseExpression 求值走设备字段', () => {
  const test1 = parseExpression('sensor_living_01.value > 27 && ac_living_01.state == "off"');
  assert.equal(test1((deviceId, _field) => (deviceId === 'sensor_living_01' ? 28 : 'off')), true);
  assert.equal(test1((deviceId, _field) => (deviceId === 'sensor_living_01' ? 26 : 'off')), false);
  assert.deepEqual(test1.comparisons.map((item) => item.deviceId), ['sensor_living_01', 'ac_living_01']);
});

test('parseRule 拆 for 后缀并归一化默认值', () => {
  const rule = parseRule({ name: '过热', expr: 'sensor_living_01.value > 27 for 90s' });
  assert.equal(rule.forSeconds, 90);
  assert.equal(rule.cooldownSeconds, 0);
  assert.equal(rule.severity, 'warn');
  assert.equal(rule.enabled, true);
  assert.equal(rule.devices.length, 1);
});

test('parseRule 对非法表达式给出中文错误', () => {
  assert.throws(() => parseRule({ expr: 'sensor.value >' }), /规则解析失败/);
});

/* ------------------------------ ZIP 读写 ------------------------------ */

test('createZip / readZipEntries 往返一致', () => {
  const zip = createZip([
    { name: 'manifest.json', data: JSON.stringify({ id: 'a.b', version: '1.0.0' }) },
    { name: 'readme.txt', data: '你好，幽灵' },
  ]);
  const entries = readZipEntries(zip);
  assert.equal(entries.size, 2);
  assert.equal(JSON.parse(entries.get('manifest.json').toString('utf8')).id, 'a.b');
  assert.equal(entries.get('readme.txt').toString('utf8'), '你好，幽灵');
});

test('readZipEntries 只解压指定条目', () => {
  const zip = createZip([{ name: 'a.txt', data: 'a' }, { name: 'b.txt', data: 'b' }]);
  const entries = readZipEntries(zip, { only: ['b.txt'] });
  assert.deepEqual([...entries.keys()], ['b.txt']);
});

/* ------------------------------ 协议与平台 ------------------------------ */

test('parseMessage 拒绝非对象与非 type 消息', () => {
  assert.equal(parseMessage('not json'), null);
  assert.equal(parseMessage('{"text":"x"}'), null);
  assert.deepEqual(parseMessage('{"type":"tts_speak","text":"hi"}'), { type: 'tts_speak', text: 'hi' });
});

test('浏览器平台没有原生能力', () => {
  const platform = createBrowserPlatform();
  assert.equal(platform.isNative, false);
  assert.equal(platform.nativeAvatar(), false);
  assert.equal(platform.modelImport.supported, false);
  assert.equal(platform.permissions.supported, false);
  assert.equal(platform.kiosk.supported, false);
});

test('Android 平台把调用转发给 GhostShell', () => {
  const calls = [];
  const shell = {
    nativeAvatar: () => true,
    defaultWsUrl: () => 'ws://x/ws',
    appVersion: () => '9.9.9',
    setEmotion: (value) => calls.push(['emotion', value]),
    beginModelImport: () => true,
    finishModelImport: (id) => `m-${id}`,
    importedModelPath: (id) => `/models/${id}`,
    permissionStatus: () => JSON.stringify({ mic: true }),
    ttsAvailable: () => true,
    ttsVoices: () => JSON.stringify([{ value: 'zh-cn-x-ccc-local', label: '中文（中国大陆）· 本地' }]),
    ttsReloadVoices: () => true,
    ttsEngine: () => JSON.stringify({ name: 'com.google.android.tts', label: 'Google 语音服务' }),
    openTtsVoiceData: () => true,
    ttsSpeak: (text, rate, voice) => {
      calls.push(['tts', text, rate, voice]);
      return true;
    },
  };
  const platform = createAndroidPlatform(shell);
  assert.equal(platform.isNative, true);
  assert.equal(platform.nativeAvatar(), true);
  assert.equal(platform.defaultWsUrl(), 'ws://x/ws');
  platform.setEmotion('happy');
  assert.deepEqual(calls, [['emotion', 'happy']]);
  assert.equal(platform.modelImport.supported, true);
  assert.equal(platform.modelImport.finish('demo'), 'm-demo', '导入完成必须带上模型 id');
  assert.equal(platform.modelImport.path('demo'), '/models/demo', '查询路径必须带上模型 id');
  assert.deepEqual(platform.permissions.status(), { mic: true });
  assert.deepEqual(platform.tts.voices(), [{ value: 'zh-cn-x-ccc-local', label: '中文（中国大陆）· 本地' }]);
  assert.equal(platform.tts.reload(), true);
  assert.deepEqual(platform.tts.engine(), { name: 'com.google.android.tts', label: 'Google 语音服务' });
  assert.equal(platform.tts.openVoiceData(), true);
  assert.equal(platform.tts.speak('你好', 1.2, 'zh-cn-x-ccc-local'), true);
  assert.deepEqual(calls.at(-1), ['tts', '你好', 1.2, 'zh-cn-x-ccc-local'], '音色名必须原样传给原生');
});

test('serviceHost 对 appassets 回退到 127.0.0.1', () => {
  assert.equal(serviceHost({ hostname: 'appassets.androidplatform.net' }), '127.0.0.1');
  assert.equal(serviceHost({ hostname: '192.168.1.5' }), '192.168.1.5');
});

test('内置模型目录包含「缘」', () => {
  assert.equal(modelOf('yuan').name, '缘');
  assert.ok(listModels().some((model) => model.id === 'yuan'));
});

/* ------------------------------ 设备风险判定 ------------------------------ */

test('isHighRisk 以服务端目录为权威，id 含 lock 子串不算门锁', () => {
  assert.equal(isHighRisk({ deviceId: 'lock_entry_01' }), true);
  assert.equal(isHighRisk({ deviceId: 'light_living_01' }), false);
  assert.equal(isHighRisk({ deviceId: 'clock_living_01' }), false, 'clock 不是 lock');
  assert.equal(isHighRisk({ deviceId: 'custom_01', extra: { riskLevel: 'high' } }), true);
  assert.equal(isHighRisk(null), false);
});

test('listDevices 为缺失风险等级的设备补齐权威判定', () => {
  const list = listDevices({ listDevices: () => [{ deviceId: 'clock_living_01' }, { deviceId: 'lock_entry_01' }] });
  assert.equal(list[0].extra.riskLevel, 'low');
  assert.equal(list[1].extra.riskLevel, 'high');
});

/* ------------------------------ 设置模型 ------------------------------ */

test('defaultSettings 覆盖所有 schema 字段且等于字段默认值', () => {
  const defaults = defaultSettings();
  assert.equal(Object.keys(defaults).length, SETTING_FIELDS.length);
  for (const field of SETTING_FIELDS) {
    assert.equal(defaults[field.key], field.default, `字段 ${field.key} 默认值来自 schema`);
    assert.equal(fieldOf(field.key).key, field.key);
  }
});

test('normalizeSettings 夹紧越界值并对齐步长', () => {
  const settings = normalizeSettings({ ttsRate: 99, idleAmplitude: -3, micLevelThreshold: 0.333 });
  assert.equal(settings.ttsRate, 1.6, 'range 上限');
  assert.equal(settings.idleAmplitude, 0.2, 'range 下限');
  assert.equal(settings.micLevelThreshold, 0.33, '按 step=0.01 对齐');
});

test('normalizeSettings 对非法值回退默认并丢弃未知字段', () => {
  const settings = normalizeSettings({ ttsRate: 'abc', asrLang: 'xx-YY', hack: true });
  assert.equal(settings.ttsRate, fieldOf('ttsRate').default);
  assert.equal(settings.asrLang, fieldOf('asrLang').default);
  assert.equal('hack' in settings, false);
});

test('normalizeSettings 兼容旧版本缺失字段与布尔字符串', () => {
  const settings = normalizeSettings({ autoSpeak: 'false', subtitles: 0, modelId: 'yuan' });
  assert.equal(settings.autoSpeak, false, '字符串 false 视为关闭');
  assert.equal(settings.subtitles, false, '数字 0 视为关闭');
  assert.equal(settings.modelId, 'yuan', '模型字段透传');
  assert.equal(settings.networkPreset, fieldOf('networkPreset').default, '新字段补默认值');
  assert.equal('sandboxTimeoutMs' in settings, false, '已删除的旧字段被丢弃');
});

test('normalizeSettings 校验免打扰时段，非法值回退默认', () => {
  assert.equal(normalizeSettings({ quietHours: '09:00-18:00' }).quietHours, '09:00-18:00');
  assert.equal(normalizeSettings({ quietHours: '22:00-07:00' }).quietHours, '22:00-07:00', '支持跨零点');
  assert.equal(normalizeSettings({ quietHours: '25:00-07:00' }).quietHours, fieldOf('quietHours').default);
  assert.equal(normalizeSettings({ quietHours: '' }).quietHours, '', '空串表示关闭');
});

test('开发者选项与日常设置分区明确', () => {
  const developer = sectionsOf('developer');
  const basic = sectionsOf('basic');
  assert.equal(developer.length, 1, '开发者只剩「形象微调」一组');
  assert.deepEqual(basic.map((section) => section.id), ['connection', 'dialogue', 'voice', 'appearance', 'advanced']);
  assert.equal(isDeveloperKey('idleAmplitude'), true);
  assert.equal(isDeveloperKey('autoSpeak'), false);
  assert.equal(isDeveloperKey('not-exist'), false);
});

