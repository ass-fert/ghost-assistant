/**
 * 控制台回归测试（不依赖浏览器）：
 *   - 标签生命周期：过期渲染隔离、清理函数回收；
 *   - 时序图归一化：字符串/空值不能产生 NaN 坐标；
 *   - 清理结果文案：db.prune() 返回对象而不是数字；
 *   - 市场地址覆盖：保存后 base 立即生效并持久化；
 *   - 备份快照校验：不是幽灵备份时不得进入 importAll（否则会先清空再失败）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { createTabLifecycle } from '../web/src/pages/console/lifecycle.js';
import { createLineChart, seriesStats, toPolyline, toSeries } from '../web/src/pages/console/chart.js';
import { summarizePrune } from '../web/src/pages/console/format.js';
import { isBackupSnapshot } from '../web/src/pages/console/data.js';
import { CONSOLE_TABS } from '../web/src/pages/console/tabs.js';
import { MarketClient } from '../web/src/core/market.js';

// createLineChart 只用到 createElementNS 与 style/innerHTML，给一个最小 SVG 桩即可
globalThis.document = {
  createElementNS() {
    return { style: {}, attributes: {}, setAttribute() {}, innerHTML: '' };
  },
};

/* ------------------------------ 生命周期 ------------------------------ */

test('标签登记表：id 唯一，且都有渲染函数', () => {
  const ids = CONSOLE_TABS.map((tab) => tab.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const tab of CONSOLE_TABS) {
    assert.equal(typeof tab.render, 'function', `${tab.id} 缺少 render`);
    assert.ok(tab.title && tab.eyebrow, `${tab.id} 缺少标题`);
  }
});

test('生命周期：新渲染取代旧渲染，旧清理立即执行、迟到结果被丢弃', async () => {
  const lifecycle = createTabLifecycle();
  const events = [];
  let releaseFirst;

  const first = lifecycle.run(async ({ onCleanup, isCurrent }) => {
    onCleanup(() => events.push('first-cleanup'));
    events.push('first-start');
    await new Promise((resolve) => { releaseFirst = resolve; });
    events.push(isCurrent() ? 'first-current' : 'first-stale');
    onCleanup(() => events.push('first-late-cleanup'));
    return () => events.push('first-return-cleanup');
  });

  const second = lifecycle.run(async ({ onCleanup }) => {
    onCleanup(() => events.push('second-cleanup'));
    events.push('second-start');
    return null;
  });

  assert.deepEqual(await second, { stale: false });
  releaseFirst();
  assert.deepEqual(await first, { stale: true });

  assert.ok(events.includes('first-cleanup'), '旧标签的清理必须在新渲染开始时执行');
  assert.ok(events.includes('first-late-cleanup'), '过期渲染补注册的清理要立即执行');
  assert.ok(events.includes('first-return-cleanup'), '过期渲染返回的清理函数也要回收');
  assert.ok(!events.includes('second-cleanup'), '当前标签在取消前不应被清理');

  lifecycle.cancel();
  assert.ok(events.includes('second-cleanup'), '关闭控制台要回收当前标签');
});

test('生命周期：渲染抛错时先清理已注册资源，并返回错误', async () => {
  const lifecycle = createTabLifecycle();
  let cleaned = false;
  const result = await lifecycle.run(async ({ onCleanup }) => {
    onCleanup(() => { cleaned = true; });
    throw new Error('boom');
  });
  assert.equal(result.stale, false);
  assert.equal(result.error.message, 'boom');
  assert.equal(cleaned, true);
});

/* ------------------------------ 图表 ------------------------------ */

test('时序归一化：字符串数值保留，空值与非法值丢弃', () => {
  const series = toSeries([
    { value: '24.5', ts: 1 },
    { value: 'x', ts: 2 },
    { value: null, ts: 3 },
    { value: 26, ts: 4 },
    {},
  ]);
  assert.deepEqual(series, [{ ts: 1, value: 24.5 }, { ts: 4, value: 26 }]);
});

test('时序归一化：坐标不含 NaN，单点不除零', () => {
  const two = toPolyline(toSeries([{ value: 1 }, { value: 3 }]));
  assert.ok(!two.points.includes('NaN'));
  assert.equal(two.min, 1);
  assert.equal(two.max, 3);

  const single = toPolyline(toSeries([{ value: 42 }]));
  assert.equal(single.points, '0,92');

  assert.deepEqual(seriesStats([]), null);
  const stats = seriesStats(toSeries([{ value: 1 }, { value: 2 }, { value: 6 }]));
  assert.deepEqual(stats, { last: 6, min: 1, max: 6, avg: 3, count: 3 });
});

test('图表只使用清洗后的序列（不是原始点）', () => {
  const svg = createLineChart(toSeries([{ value: 1 }, { value: 'x' }, { value: 2 }]));
  assert.ok(!svg.innerHTML.includes('NaN'));
  assert.ok(svg.innerHTML.includes('<polyline'));
});

/* ------------------------------ 文案 / 市场 / 备份 ------------------------------ */

test('清理结果把 db.prune 的对象翻译成可读文案（回归：曾显示 [object Object]）', () => {
  const summary = summarizePrune({ rawRemoved: 2, hourlyRemoved: 3, hourlyWritten: 1 });
  assert.equal(summary.total, 5);
  assert.match(summary.text, /已清理 5 条/);
  assert.match(summary.text, /原始 2 条/);
  assert.match(summary.text, /聚合 3 条/);
  assert.equal(summarizePrune({}).text, '没有可清理的过期数据');
  assert.equal(summarizePrune(5).text, '没有可清理的过期数据');
});

test('市场地址：保存后 base 立即生效并持久化，非法协议被拒绝', async () => {
  const saved = [];
  const client = new MarketClient({
    getBaseUrl: () => 'http://old:8091/',
    db: { setConfig: async (patch) => saved.push(patch) },
    plugins: {},
  });

  assert.equal(client.base, 'http://old:8091');
  await assert.rejects(() => client.saveBaseUrl('ftp://example.com'), /http/);
  assert.equal(client.base, 'http://old:8091', '校验失败不得改动当前地址');

  await client.saveBaseUrl('http://new:9000/');
  assert.equal(client.base, 'http://new:9000');
  assert.deepEqual(saved, [{ marketUrl: 'http://new:9000' }]);
});

test('备份快照校验：非法 JSON 形状不得进入 importAll', () => {
  assert.equal(isBackupSnapshot({ format: 'ghost-db', devices: [] }), true);
  assert.equal(isBackupSnapshot({ format: 'ghost-db' }), true, '空库导出的备份也要能恢复');
  assert.equal(isBackupSnapshot({ devices: [] }), true, '旧版备份可能没有 format');
  assert.equal(isBackupSnapshot({ config: { a: 1 } }), true);
  assert.equal(isBackupSnapshot({}), false);
  assert.equal(isBackupSnapshot({ version: 1 }), false, '只有版本号不是备份');
  assert.equal(isBackupSnapshot([]), false);
  assert.equal(isBackupSnapshot(null), false);
  assert.equal(isBackupSnapshot({ format: 'other', devices: [] }), false);
});
