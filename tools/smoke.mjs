import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * 界面冒烟测试：真实浏览器里把首页、设置、控制台 7 个标签、
 * 插件 ui_page 与确认框都点一遍，收集 console 错误。
 *
 * 前置：node server/serve.mjs web 与 node server/start.mjs 已启动。
 */
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const port = 9338;
const profile = mkdtempSync(join(tmpdir(), 'ghost-smoke-'));
const proc = spawn(EDGE, [
  '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
  '--window-size=1280,800', '--force-device-scale-factor=1',
  '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist',
  '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--disable-extensions',
  'about:blank',
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let id = 0;
const pending = new Map();
const consoleErrors = [];

async function waitDevtools() {
  for (let i = 0; i < 60; i += 1) {
    try { if ((await fetch(`http://127.0.0.1:${port}/json/version`)).ok) return; } catch { /* noop */ }
    await sleep(400);
  }
  throw new Error('devtools not ready');
}

const send = (ws, method, params = {}) => new Promise((resolve, reject) => {
  const mid = ++id;
  pending.set(mid, { resolve, reject });
  ws.send(JSON.stringify({ id: mid, method, params }));
});

const results = {};
try {
  await waitDevtools();
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = targets.find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      consoleErrors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      consoleErrors.push(msg.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
    }
  };
  await send(ws, 'Page.enable');
  await send(ws, 'Runtime.enable');
  await send(ws, 'Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await send(ws, 'Page.navigate', { url: 'http://127.0.0.1:8099/index.html' });
  await sleep(10000);

  const evaluate = async (expression) => {
    const result = await send(ws, 'Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    }
    return result.result?.value;
  };

  results.boot = await evaluate("JSON.stringify({conn:__app.store.get().connection,devices:__app.store.get().devices.length})");

  /* 设置弹层：打开、读权限、切字幕、关闭 */
  await evaluate("document.querySelector('#settings-btn').click()");
  await sleep(500);
  results.settings = await evaluate(`JSON.stringify({
    open: document.querySelector('#settings-sheet').classList.contains('open'),
    hasModels: !!document.querySelector('#model-select'),
    permission: document.querySelector('#perm-status')?.textContent,
    version: document.querySelector('#app-version')?.textContent
  })`);
  await evaluate("document.querySelector('[data-setting=\"subtitles\"]').click()");
  await sleep(200);
  results.subtitlesOff = await evaluate("document.body.classList.contains('no-subtitles')");
  await evaluate("document.querySelector('[data-setting=\"subtitles\"]').click()");
  await evaluate("document.querySelector('#settings-sheet [data-close]').click()");
  await sleep(500);

  /* 控制台 7 个标签 */
  await evaluate("document.querySelector('#console-btn').click()");
  await sleep(800);
  results.tabs = {};
  for (const tab of ['history', 'alerts', 'devices', 'plugins', 'market', 'data', 'admin']) {
    await evaluate(`document.querySelector('.console-tab[data-tab="${tab}"]').click()`);
    await sleep(1000);
    results.tabs[tab] = await evaluate(`JSON.stringify({
      title: document.querySelector('#console-title')?.textContent,
      empty: document.querySelectorAll('#console-body .empty').length,
      text: (document.querySelector('#console-body')?.innerText || '').slice(0, 60)
    })`);
  }

  /* 安装示例插件 → 打开 ui_page 面板 → 返回 */
  results.pluginInstall = await evaluate(`(async()=>{
    try {
      const b = await (await fetch('./plugins/demo-night.zip')).arrayBuffer();
      const r = await __app.plugins.installBuffer(b, {source:'smoke'});
      return JSON.stringify({id:r.id, trust:r.trust});
    } catch (e) { return 'ERR ' + e.message; }
  })()`);
  await evaluate("document.querySelector('.console-tab[data-tab=\"plugins\"]').click()");
  await sleep(1000);
  await evaluate(`(() => {
    const btn = [...document.querySelectorAll('#console-body button')].find((b) => b.textContent === '打开');
    if (btn) btn.click();
    return !!btn;
  })()`);
  await sleep(1200);
  results.pluginPage = await evaluate("JSON.stringify({uiPage:!!document.querySelector('#console-body .ui-page'), back:[...document.querySelectorAll('#console-body button')].some((b)=>b.textContent.includes('返回'))})");

  /* 首页示例插件面板（复用 ui-engine） */
  await evaluate("__app.consoleUi.close()");
  await sleep(400);
  results.pluginDemo = await evaluate("(()=>{__app.ui.openPlugin();return JSON.stringify({open:!document.querySelector('#plugin-page').hidden,uiPage:!!document.querySelector('#plugin-body .ui-page')})})()");
  await evaluate("document.querySelector('#plugin-close').click()");

  /* 确认框：自动点确认，Promise 应 resolve true */
  results.confirm = await evaluate(`(async()=>{
    const p = __app.ui.requestConfirm({title:'Smoke', text:'确认框测试'});
    setTimeout(() => document.querySelector('#confirm-ok').click(), 120);
    return await p;
  })()`);

  /* ui-engine：所有节点类型都能渲染（含 table / chart / visibleWhen） */
  results.uiEngine = await evaluate(`(async()=>{
    try {
      const { renderUiPage } = await import('./src/core/ui-engine.js');
      const schema = {
        type: 'page', schemaVersion: 1, title: 'Smoke 页面',
        children: [
          { type: 'text', title: '文本', content: '内容' },
          { type: 'group', title: '分组', children: [{ type: 'text', content: '组内' }] },
          { type: 'card', title: '卡片', children: [
            { type: 'switch', title: '开关', bind: 'state://light_living_01/state', action: 'device://light_living_01/power' },
            { type: 'slider', title: '亮度', min: 0, max: 100, bind: 'state://light_living_01/value', action: 'device://light_living_01/brightness' },
            { type: 'button', title: '按钮', action: 'device://light_living_01/power' },
            { type: 'input', title: '输入', placeholder: '说点什么' },
            { type: 'select', title: '选择', options: ['a', 'b'], action: 'device://light_living_01/power' },
            { type: 'colorpicker', title: '颜色' },
            { type: 'text', title: '仅亮灯时出现', visibleWhen: 'state://light_living_01/state == "on"' }
          ]},
          { type: 'table', title: '表格', rows: [{ ts: Date.now(), value: 1 }, { ts: Date.now(), value: 2 }] },
          { type: 'chart', title: '图表', mode: 'bar', values: [1, 3, 2, 5] }
        ]
      };
      const view = renderUiPage(schema, {
        getDevice: (id) => __app.home.get(id),
        listDevices: () => __app.home.list(),
        can: () => true,
        onAction: () => {},
        history: async () => [{ ts: Date.now(), value: 1 }],
        toast: () => {}
      });
      document.body.append(view.el);
      view.update();
      const result = {
        children: view.el.children.length,
        switch: !!view.el.querySelector('.switch'),
        slider: !!view.el.querySelector('.slider-row'),
        table: !!view.el.querySelector('table'),
        chart: !!view.el.querySelector('svg.spark'),
        bars: view.el.querySelectorAll('svg.spark rect').length
      };
      view.destroy();
      view.el.remove();
      return JSON.stringify(result);
    } catch (e) { return 'ERR ' + e.message; }
  })()`);

  results.errors = consoleErrors.slice(0, 10);
  console.log(JSON.stringify(results, null, 2));
  ws.close();
} catch (error) {
  console.error('SMOKE FAIL', error.message, JSON.stringify(results, null, 2));
  process.exitCode = 1;
} finally {
  proc.kill();
}
