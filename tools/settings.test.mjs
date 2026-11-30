/**
 * 设置 v3：schema 收敛、运行时预设、地址/令牌拆分、免打扰与导航摘要。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SETTINGS_VERSION,
  SETTING_FIELDS,
  defaultSettings,
  fieldOf,
  formatTimeRange,
  labelOfOption,
  normalizeSettings,
  parseTimeRange,
  sectionsOf,
  sectionsOfGroup,
} from '../web/src/core/settings-schema.js';
import {
  ALERT_TOAST_MS,
  ALERTS_TICK_MS,
  AVATAR_SCALES,
  NETWORK_PRESETS,
  RETENTION_PRESETS,
  SANDBOX_TIMEOUT_MS,
  SENSOR_INTERVAL_MS,
  avatarTuningOf,
  alertOptionsOf,
  retentionOf,
  sensorOptionsOf,
  shouldAutoSpeak,
  subtitleClass,
  timingOf,
  voiceOptionsOf,
} from '../web/src/app/runtime-presets.js';
import { buildWsUrl, maskToken, splitWsUrl } from '../web/src/core/ws-url.js';
import { inQuietHours, parseClock } from '../web/src/shared/time.js';
import { summaryOf } from '../web/src/ui/settings/navigation.js';

/* ------------------------------ schema ------------------------------ */

const REMOVED_KEYS = [
  'simulateCharMs', 'simulateMinMs', 'simulateMaxMs', 'maintenanceDamping', 'avatarScale',
  'alertsTickMs', 'sensorIntervalMs', 'sandboxTimeoutMs', 'reconnectBaseMs', 'reconnectMaxMs',
  'heartbeatMs', 'watchdogMs', 'lineGapMs', 'rawRetentionDays', 'aggregateRetentionDays', 'pruneOnStart',
];

test('设置 v3：21 项日常 + 3 项开发者', () => {
  assert.equal(SETTINGS_VERSION, 3);
  const basic = sectionsOf('basic').flatMap((section) => section.fields);
  const developer = sectionsOf('developer').flatMap((section) => section.fields);
  assert.equal(basic.length, 21);
  assert.equal(developer.length, 3);
  assert.equal(SETTING_FIELDS.length, 24);
});

test('服务来源：内置 / 远程二选一，非法值回落远程', () => {
  const field = fieldOf('serverMode');
  assert.equal(field.type, 'select');
  assert.deepEqual(field.options.map((option) => option.value), ['builtin', 'remote']);
  assert.equal(defaultSettings().serverMode, 'remote');
  assert.equal(normalizeSettings({ serverMode: 'builtin' }).serverMode, 'builtin');
  assert.equal(normalizeSettings({ serverMode: 'bogus' }).serverMode, 'remote');
});

test('连接摘要区分内置服务与远程地址', () => {
  assert.equal(
    summaryOf('connection', { settings: { serverMode: 'builtin', wsUrl: '' }, connection: 'online' }),
    '已连接 · 内置服务',
  );
  assert.equal(
    summaryOf('connection', { settings: { serverMode: 'remote', wsUrl: 'ws://192.168.1.10:8899/ws' }, connection: 'offline' }),
    '未连接 · 192.168.1.10:8899',
  );
});

test('设置 v3：纯实现细节字段全部移除', () => {
  for (const key of REMOVED_KEYS) {
    assert.equal(fieldOf(key), null, `${key} 不应再出现在 schema`);
    assert.equal(key in defaultSettings(), false, `${key} 不应有默认值`);
  }
});

test('设置 v3：新增字段有明确归属', () => {
  assert.equal(fieldOf('quietHours').type, 'timerange');
  assert.equal(fieldOf('subtitleSize').type, 'select');
  assert.equal(fieldOf('ttsVoice').optionsFrom, 'ttsVoices');
  assert.equal(fieldOf('ttsSource').type, 'select');
  assert.deepEqual(fieldOf('ttsSource').options.map((option) => option.value), ['local', 'online']);
  assert.equal(fieldOf('ttsOnlineVoice').default, 'alloy');
  assert.ok(fieldOf('ttsOnlineVoice').suggestions.includes('nova'));
  assert.equal(fieldOf('networkPreset').type, 'select');
  assert.equal(fieldOf('retentionPreset').type, 'select');
  assert.deepEqual(sectionsOfGroup('assistant').map((section) => section.id), ['dialogue', 'voice']);
});

test('时间区间解析与组装', () => {
  assert.deepEqual(parseTimeRange('22:00-07:00'), { start: '22:00', end: '07:00' });
  assert.equal(parseTimeRange('bad'), null);
  assert.equal(formatTimeRange('09:30', '18:00'), '09:30-18:00');
  assert.equal(formatTimeRange('09:30', '09:30'), '', '起止相同视为关闭');
  assert.equal(formatTimeRange('25:00', '18:00'), '');
});

test('选项中文名可直接用于摘要', () => {
  assert.equal(labelOfOption('networkPreset', 'weak'), '弱网');
  assert.equal(labelOfOption('asrLang', 'en-US'), 'English');
  assert.equal(labelOfOption('not-a-key', 'x'), 'x');
});

/* ------------------------------ 预设 ------------------------------ */

test('网络预设覆盖全部运行时参数，且三档递增', () => {
  for (const [name, preset] of Object.entries(NETWORK_PRESETS)) {
    for (const key of ['connectTimeoutMs', 'heartbeatMs', 'watchdogMs', 'reconnectBaseMs', 'reconnectMaxMs']) {
      assert.equal(typeof preset[key], 'number', `${name}.${key}`);
    }
    assert.ok(preset.watchdogMs >= preset.heartbeatMs, `${name}: 超时应不小于心跳`);
    assert.ok(preset.reconnectMaxMs >= preset.reconnectBaseMs, `${name}: 退避上限不小于起点`);
  }
  assert.deepEqual(timingOf({ networkPreset: 'weak' }), { ...NETWORK_PRESETS.weak });
  assert.deepEqual(timingOf({ networkPreset: 'nope' }), { ...NETWORK_PRESETS.stable }, '未知预设回退稳健');
});

test('数据保留预设映射为 db.prune 参数', () => {
  for (const preset of Object.values(RETENTION_PRESETS)) {
    assert.ok(preset.rawDays > 0 && preset.aggregateDays >= preset.rawDays, '保留天数应合法');
  }
  assert.deepEqual(retentionOf({ retentionPreset: 'balanced' }), {
    rawDays: 30, aggregateDays: 365, pruneOnStart: true,
  });
  assert.equal(retentionOf({ retentionPreset: 'keep' }).pruneOnStart, false);
  assert.deepEqual(retentionOf({}), {
    rawDays: 30, aggregateDays: 365, pruneOnStart: true,
  });
});

test('形象大小三档映射为渲染比例', () => {
  assert.equal(avatarTuningOf({ avatarSize: 'small' }).avatarScale, AVATAR_SCALES.small);
  assert.equal(avatarTuningOf({ avatarSize: 'large' }).avatarScale, AVATAR_SCALES.large);
  assert.equal(avatarTuningOf({}).avatarScale, AVATAR_SCALES.medium);
  assert.equal(avatarTuningOf({ maintenance: true }).maintenanceDamping, 0.35, '维护模式固定衰减');
});

test('语音选项包含音色来源、本地/在线音色、语速、音量与固定模拟节奏', () => {
  const options = voiceOptionsOf({
    asrLang: 'en-US',
    ttsSource: 'online',
    ttsVoice: 'Xiaoxiao',
    ttsOnlineVoice: 'nova',
    ttsRate: 1.2,
    ttsVolume: 0.5,
  });
  assert.equal(options.source, 'online');
  assert.equal(options.lang, 'en-US');
  assert.equal(options.voiceName, 'Xiaoxiao');
  assert.equal(options.onlineVoice, 'nova');
  assert.equal(options.rate, 1.2);
  assert.equal(options.volume, 0.5);
  assert.equal(options.simulateCharMs, 80);
  assert.equal(voiceOptionsOf({}).source, 'local', '缺省应使用本地音色');
});

test('固定值与传感器/告警预设', () => {
  assert.equal(SANDBOX_TIMEOUT_MS, 800);
  assert.equal(ALERTS_TICK_MS, 5000);
  assert.equal(ALERT_TOAST_MS, 5200);
  assert.equal(SENSOR_INTERVAL_MS, 15000);
  assert.deepEqual(sensorOptionsOf({ sensorSimulation: false }), { sensorIntervalMs: 15000, sensorSimulation: false });
  assert.deepEqual(alertOptionsOf(), { alertsTickMs: 5000, alertToastMs: 5200 });
});

test('免打扰时段内不自动播报，但仍保留字幕', () => {
  const settings = { autoSpeak: true, quietHours: '22:00-07:00' };
  assert.equal(shouldAutoSpeak(settings, new Date('2026-11-29T23:30:00')), false);
  assert.equal(shouldAutoSpeak(settings, new Date('2026-11-29T06:59:00')), false);
  assert.equal(shouldAutoSpeak(settings, new Date('2026-11-29T07:00:00')), true);
  assert.equal(shouldAutoSpeak({ autoSpeak: false }, new Date('2026-11-29T12:00:00')), false);
  assert.equal(shouldAutoSpeak({ autoSpeak: true }, new Date('2026-11-29T12:00:00')), true, '未设置时段不受影响');
});

test('inQuietHours 支持跨零点并拒绝非法区间', () => {
  assert.equal(parseClock('07:05'), 425);
  assert.equal(parseClock('7:05'), null);
  assert.equal(inQuietHours(new Date('2026-11-29T23:00:00'), '22:00-07:00'), true);
  assert.equal(inQuietHours(new Date('2026-11-29T12:00:00'), '22:00-07:00'), false);
  assert.equal(inQuietHours(new Date('2026-11-29T12:00:00'), '09:00-18:00'), true);
  assert.equal(inQuietHours(new Date('2026-11-29T12:00:00'), '09:00-09:00'), false);
  assert.equal(inQuietHours(new Date('2026-11-29T12:00:00'), ''), false);
  assert.equal(inQuietHours(new Date('invalid'), '09:00-18:00'), false);
});

test('字幕字号映射为 body class', () => {
  assert.equal(subtitleClass('small'), 'subtitle-small');
  assert.equal(subtitleClass('large'), 'subtitle-large');
  assert.equal(subtitleClass('medium'), '');
});

/* ------------------------------ 地址与令牌 ------------------------------ */

test('buildWsUrl 组装地址与令牌，保留其它查询参数', () => {
  assert.equal(buildWsUrl({ wsUrl: 'ws://h:8899/ws', wsToken: 'abc' }), 'ws://h:8899/ws?token=abc');
  assert.equal(buildWsUrl({ wsUrl: 'ws://h:8899/ws?x=1', wsToken: 'abc' }), 'ws://h:8899/ws?x=1&token=abc');
  assert.equal(buildWsUrl({ wsUrl: 'ws://h:8899/ws' }), 'ws://h:8899/ws', '无令牌时原样返回');
  assert.equal(buildWsUrl({}), '');
});

test('splitWsUrl 拆出旧格式里的 token', () => {
  assert.deepEqual(splitWsUrl('ws://h:8899/ws?token=abc&x=1'), { wsUrl: 'ws://h:8899/ws?x=1', wsToken: 'abc' });
  assert.deepEqual(splitWsUrl('ws://h:8899/ws'), { wsUrl: 'ws://h:8899/ws', wsToken: '' });
  assert.deepEqual(splitWsUrl(''), { wsUrl: '', wsToken: '' });
  assert.deepEqual(splitWsUrl('not a url'), { wsUrl: 'not a url', wsToken: '' });
});

test('maskToken 只保留末四位', () => {
  assert.equal(maskToken('abcdef1234'), '••••1234');
  assert.equal(maskToken('abc'), '••••');
  assert.equal(maskToken(''), '未设置');
});

/* ------------------------------ 导航摘要 ------------------------------ */

test('一级导航摘要是纯函数且覆盖 5 页', () => {
  const settings = {
    wsUrl: 'ws://192.168.1.5:8899/ws',
    asrLang: 'zh-CN',
    autoSpeak: true,
    quietHours: '22:00-07:00',
    voiceWatch: false,
    keepAwake: true,
    maintenance: false,
    networkPreset: 'weak',
    retentionPreset: 'keep',
  };
  assert.equal(summaryOf('connection', { settings, connection: 'online' }), '已连接 · 192.168.1.5:8899');
  assert.match(summaryOf('assistant', { settings }), /按键说话 · 中文 · 自动播报 · 免打扰 22:00-07:00/);
  assert.equal(summaryOf('appearance', { settings, modelName: '缘' }), '缘 · 屏幕常亮');
  assert.equal(summaryOf('advanced', { settings }), '网络 弱网 · 数据 不清理');
  assert.equal(summaryOf('developer', { devLocked: true }), '需要密码 · 参数 / 调试 / 日志');
  assert.equal(summaryOf('developer', { devLocked: false }), '已解锁 · 参数 / 调试 / 日志');
});
