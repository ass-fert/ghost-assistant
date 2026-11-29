/**
 * 面板契约回归测试（M2）：排序、回退、栏与空态/错误卡 HTML、下载面板元数据。
 *
 * 纯函数层不碰 DOM；DOM 编排由 smoke 在真实浏览器里验证。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { resolveActiveId, sortPanels } from '../web/src/ui/panel-host.js';
import { readZip } from '../web/src/core/plugins/index.js';
import {
  emptyPanelHtml,
  panelErrorHtml,
  railHtml,
  railLabel,
} from '../web/src/ui/panels/index.js';

const builtin = (id, order, enabled = true) => ({ id, title: id, order, source: 'builtin', enabled });
const downloaded = (id, order, installedAt = 0, enabled = true) => ({
  id, title: id, order, installedAt, source: 'downloaded', enabled,
});

test('面板排序：自带在前，下载按 order / 安装序 / id', () => {
  const sorted = sortPanels([
    downloaded('b.panel', 20, 200),
    builtin('home', 10),
    downloaded('a.panel', 20, 100),
    builtin('scene', 30),
    downloaded('c.panel', 5, 300),
  ]);
  assert.deepEqual(sorted.map((panel) => panel.id), ['home', 'scene', 'c.panel', 'a.panel', 'b.panel']);
});

test('上次面板可用则沿用；被停用则回退到第一个可用；全关为空', () => {
  const panels = [builtin('home'), builtin('scene', 30, false), downloaded('demo.panel', 20)];
  assert.equal(resolveActiveId(panels, 'demo.panel'), 'demo.panel');
  assert.equal(resolveActiveId(panels, 'scene'), 'home', '被停用的上次面板要回退');
  assert.equal(resolveActiveId(panels, 'missing'), 'home');
  assert.equal(resolveActiveId([builtin('home', 10, false)], 'home'), null);
  assert.equal(resolveActiveId([], null), null);
});

test('栏内文字最多 3 字，空标题有兜底', () => {
  assert.equal(railLabel('控制台'), '控制台');
  assert.equal(railLabel('夜晚助眠'), '夜晚助');
  assert.equal(railLabel('家'), '家');
  assert.equal(railLabel(''), '面板');
});

test('面板栏：自带在前、下载在后，中间有分隔线，底部控制台带角标', () => {
  const html = railHtml({
    panels: [builtin('home', 10), downloaded('demo.night', 20)],
    activeId: 'demo.night',
    consoleBadge: 3,
  });
  assert.ok(html.indexOf('data-panel="home"') < html.indexOf('data-panel="demo.night"'));
  assert.ok(html.includes('panel-rail-sep'));
  assert.match(html, /data-panel="demo\.night"[\s\S]*?aria-pressed="true"/);
  assert.match(html, /data-panel-console[\s\S]*?panel-rail-badge/);
  assert.ok(html.includes('>3<'));
});

test('没有下载面板时不出现分隔线；角标为 0 时隐藏', () => {
  const html = railHtml({ panels: [builtin('home', 10)], activeId: 'home', consoleBadge: 0 });
  assert.ok(!html.includes('panel-rail-sep'));
  assert.ok(html.includes('panel-rail-badge" hidden'));
});

test('空态给出「打开面板管理」入口', () => {
  const html = emptyPanelHtml();
  assert.ok(html.includes('data-panel-manage'));
  assert.ok(html.includes('面板都关掉了'));
});

test('错误卡保留面板名并转义错误信息', () => {
  const html = panelErrorHtml({ title: '家' }, new Error('<img src=x onerror=alert(1)>'));
  assert.ok(html.includes('data-panel-retry'));
  assert.ok(html.includes('data-panel-manage'));
  assert.ok(html.includes('家加载失败'));
  assert.ok(!html.includes('<img'));
  assert.ok(html.includes('&lt;img'));
});

test('内置演示插件带合法 ui.panel 元数据', async () => {
  const file = readFileSync(resolve(process.cwd(), 'web/plugins/demo-night.zip'));
  const buffer = file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength);
  const entries = await readZip(buffer);
  const manifest = JSON.parse(new TextDecoder().decode(entries.get('manifest.json')));
  assert.equal(manifest.type, 'ui_page');
  assert.deepEqual(manifest.ui.panel, { title: '助眠', icon: '🌙', order: 20 });
  assert.ok(manifest.permissions.includes('ui:panel'));
  assert.ok(entries.get('ui/page.json'), '面板 schema 必须存在');
});