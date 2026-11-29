/**
 * 运行日志缓冲（M1）：环形容量、过滤、脱敏与诊断包。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  LOG_CAPACITY,
  buildDiagnostics,
  createLogBuffer,
  formatEntry,
  redactText,
  redactValue,
} from '../web/src/core/log-buffer.js';

test('环形缓冲只保留最近 N 条', () => {
  let t = 0;
  const logs = createLogBuffer({ capacity: 3, now: () => (t += 1) });
  for (let i = 0; i < 5; i += 1) logs.info('app', `第 ${i} 条`);
  assert.equal(logs.size, 3);
  assert.deepEqual(logs.all().map((entry) => entry.message), ['第 2 条', '第 3 条', '第 4 条']);
});

test('按级别 / 来源 / 关键字过滤', () => {
  const logs = createLogBuffer();
  logs.info('ws', '已连接');
  logs.warn('ws', '连接中断');
  logs.error('plugin', '工具崩溃');
  assert.deepEqual(logs.list({ level: 'warn' }).map((entry) => entry.message), ['连接中断']);
  assert.deepEqual(logs.list({ scope: 'plugin' }).map((entry) => entry.message), ['工具崩溃']);
  assert.deepEqual(logs.list({ query: '中断' }).map((entry) => entry.message), ['连接中断']);
  assert.deepEqual(logs.scopes(), ['plugin', 'ws']);
});

test('空消息不写入，非法级别归一为 info', () => {
  const logs = createLogBuffer();
  assert.equal(logs.info('app', '   '), null);
  logs.push('nonsense', 'app', '保留');
  assert.equal(logs.all()[0].level, 'info');
});

test('subscribe 收到更新，退订后不再收到', () => {
  const logs = createLogBuffer();
  let calls = 0;
  const off = logs.subscribe(() => { calls += 1; });
  logs.info('app', 'a');
  off();
  logs.info('app', 'b');
  assert.equal(calls, 1);
  logs.clear();
  assert.equal(logs.size, 0);
});

test('redactText 隐藏令牌、Bearer 与 sk- 密钥', () => {
  assert.equal(redactText('连 ws://h/ws?token=abc123&x=1'), '连 ws://h/ws?token=••••&x=1');
  assert.equal(redactText('Authorization: Bearer abc.def-123'), 'Authorization: Bearer ••••');
  assert.equal(redactText('key=sk-1234567890abcdef'), 'key=sk-••••');
  assert.match(redactText('{"api_key":"sk-1234567890"}'), /"api_key":"••••"/);
});

test('redactValue 递归隐藏敏感字段，保留其它数据', () => {
  const value = redactValue({
    token: 'secret',
    nested: { apiKey: 'sk-1234567890', count: 2, list: [{ password: 'x' }] },
    ok: true,
  });
  assert.equal(value.token, '••••');
  assert.equal(value.nested.apiKey, '••••');
  assert.equal(value.nested.count, 2);
  assert.equal(value.nested.list[0].password, '••••');
  assert.equal(value.ok, true);
});

test('formatEntry 带时间、级别、来源并脱敏', () => {
  const line = formatEntry({
    ts: Date.parse('2026-11-29T00:00:00Z'),
    level: 'warn',
    scope: 'ws',
    message: '重连失败 token=abc',
    data: { apiKey: 'sk-123456' },
  });
  assert.match(line, /^2026-11-29T00:00:00\.000Z WARN \[ws\] 重连失败 token=••••/);
  assert.match(line, /"apiKey":"••••"/);
});

test('诊断包带版本头且不含明文敏感信息', () => {
  const logs = createLogBuffer();
  logs.error('plugin', '工具崩溃', { token: 'super-secret', tool: 'demo.echo' });
  const text = buildDiagnostics({
    entries: logs.all(),
    appVersion: '0.5.0',
    connection: 'online',
    settingsVersion: 3,
  });
  assert.match(text, /幽灵 AI 管家 · 诊断包/);
  assert.match(text, /应用版本：0\.5\.0/);
  assert.match(text, /设置版本：3/);
  assert.ok(!text.includes('super-secret'));
  assert.match(text, /demo\.echo/);
});

test('默认容量为 300', () => {
  assert.equal(LOG_CAPACITY, 300);
  assert.equal(createLogBuffer().capacity, 300);
});
