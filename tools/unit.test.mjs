import test from 'node:test';
import assert from 'node:assert/strict';

import { parseDuration, parseExpression, parseRule } from '../web/src/core/alerts.js';
import { createZip, readZipEntries } from '../server/market/index.mjs';
import { parseMessage } from '../web/src/core/protocol.js';
import { createBrowserPlatform } from '../web/src/platform/browser.js';
import { createAndroidPlatform } from '../web/src/platform/android.js';
import { serviceHost } from '../web/src/shared/host.js';
import { listModels, modelOf } from '../web/src/core/models.js';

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
  assert.equal(test1((deviceId, field) => (deviceId === 'sensor_living_01' ? 28 : 'off')), true);
  assert.equal(test1((deviceId, field) => (deviceId === 'sensor_living_01' ? 26 : 'off')), false);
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
    permissionStatus: () => JSON.stringify({ mic: true }),
  };
  const platform = createAndroidPlatform(shell);
  assert.equal(platform.isNative, true);
  assert.equal(platform.nativeAvatar(), true);
  assert.equal(platform.defaultWsUrl(), 'ws://x/ws');
  platform.setEmotion('happy');
  assert.deepEqual(calls, [['emotion', 'happy']]);
  assert.equal(platform.modelImport.supported, true);
  assert.deepEqual(platform.permissions.status(), { mic: true });
});

test('serviceHost 对 appassets 回退到 127.0.0.1', () => {
  assert.equal(serviceHost({ hostname: 'appassets.androidplatform.net' }), '127.0.0.1');
  assert.equal(serviceHost({ hostname: '192.168.1.5' }), '192.168.1.5');
});

test('内置模型目录包含「缘」', () => {
  assert.equal(modelOf('yuan').name, '缘');
  assert.ok(listModels().some((model) => model.id === 'yuan'));
});
