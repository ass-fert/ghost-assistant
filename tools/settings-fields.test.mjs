/**
 * 设置控件渲染回归（纯 HTML 字符串，不需要 DOM）：
 *   - 静态选项只选中当前值；
 *   - 动态选项缺失（语音包被卸载）时保留已保存值，不能悄悄显示成默认值。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { fieldOf } from '../web/src/core/settings-schema.js';
import { fieldHtml, formatValue } from '../web/src/ui/settings/fields.js';

const dynamicOptions = {
  ttsVoices: [{ value: 'Xiaoxiao', label: 'Xiaoxiao（zh-CN）' }],
};

test('静态选择始终选中当前值，且只出现一个 selected', () => {
  const html = fieldHtml(fieldOf('subtitleSize'), 'large');
  assert.match(html, /value="large" selected/);
  assert.equal((html.match(/ selected/g) ?? []).length, 1);
});

test('动态选项存在时正常选中，同时保留自动档', () => {
  const html = fieldHtml(fieldOf('ttsVoice'), 'Xiaoxiao', { dynamicOptions });
  assert.match(html, /value="Xiaoxiao" selected/);
  assert.ok(html.includes('自动（系统默认中文音色）'));
  assert.equal((html.match(/ selected/g) ?? []).length, 1);
});

test('动态选项缺失时保留已保存值并标注不可用', () => {
  const html = fieldHtml(fieldOf('ttsVoice'), 'GhostVoice', { dynamicOptions });
  assert.match(html, /value="GhostVoice" selected/);
  assert.ok(html.includes('GhostVoice（当前不可用）'));
  assert.ok(!html.includes('value="" selected'), '不能把空值显示成当前值');
  assert.equal((html.match(/ selected/g) ?? []).length, 1);
});

test('数值显示按步长取小数位', () => {
  assert.equal(formatValue(0.30000000000000004, 0.05), '0.30');
  assert.equal(formatValue(1.2, 0.05), '1.20');
  assert.equal(formatValue(80, 1), '80');
  assert.equal(formatValue(Number.NaN, 0.1), '—');
});
