import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { browserPath, headlessArgs } from './browser.mjs';

/**
 * 界面冒烟测试：真实浏览器里把首页、设置、控制台 7 个标签、
 * 插件 ui_page 与确认框都点一遍，收集 console 错误。
 *
 * 前置：node server/serve.mjs web 与 node server/start.mjs 已启动；
 * 浏览器可用 BROWSER_PATH 指定，否则探测本机 Edge / Chrome。
 */
const port = 9338;
const profile = mkdtempSync(join(tmpdir(), 'ghost-smoke-'));
const proc = spawn(browserPath(), headlessArgs({ port, profile }), { stdio: 'ignore' });

/** 可指向独立端口的联调栈：APP_URL=… WS_URL=ws://127.0.0.1:18899/ws */
const APP_URL = process.env.APP_URL ?? 'http://127.0.0.1:8099/index.html';
const WS_URL = String(process.env.WS_URL ?? '').trim();
const WS_TOKEN = process.env.WS_TOKEN ?? 'ghost-demo';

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
  await send(ws, 'Page.navigate', { url: APP_URL });
  await sleep(10000);

  const evaluate = async (expression) => {
    const result = await send(ws, 'Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    }
    return result.result?.value;
  };

  if (WS_URL) {
    await evaluate(`__app.actions.updateSettings({ wsUrl: ${JSON.stringify(WS_URL)}, wsToken: ${JSON.stringify(WS_TOKEN)} }); __app.actions.reconnect(); true`);
    await sleep(2500);
    results.connection = await evaluate("__app.store.get().connection");
  }

  results.boot = await evaluate("JSON.stringify({conn:__app.store.get().connection,devices:__app.store.get().devices.length})");

  /* 设置：一级 5 行 → 助手页 → 外观页 → 开发者锁 → 解锁后字段 */
  await evaluate("document.querySelector('#settings-btn').click()");
  await sleep(500);
  results.settings = await evaluate(`JSON.stringify({
    open: document.querySelector('#settings-sheet').classList.contains('open'),
    rows: document.querySelectorAll('[data-page]').length,
    pages: [...document.querySelectorAll('[data-page]')].map((n) => n.dataset.page),
    version: document.querySelector('#app-version')?.textContent
  })`);

  await evaluate("document.querySelector('[data-page=\"assistant\"]').click()");
  await sleep(300);
  results.assistant = await evaluate(`JSON.stringify({
    hasLlm: !!document.querySelector('#llm-base'),
    llmStatus: document.querySelector('[data-llm-status]')?.textContent,
    fields: document.querySelectorAll('[data-setting]').length
  })`);
  await evaluate("document.querySelector('[data-setting=\"subtitles\"]').click()");
  await sleep(200);
  results.subtitlesOff = await evaluate("document.body.classList.contains('no-subtitles')");
  await evaluate("document.querySelector('[data-setting=\"subtitles\"]').click()");

  await evaluate("document.querySelector('[data-back]').click()");
  await sleep(200);
  await evaluate("document.querySelector('[data-page=\"appearance\"]').click()");
  await sleep(300);
  results.appearance = await evaluate("JSON.stringify({hasModels: !!document.querySelector('#model-select')})");
  await evaluate("document.querySelector('[data-back]').click()");
  await sleep(200);

  /* 开发者区：默认锁定、口令解锁、参数即时生效、日志面板可见 */
  await evaluate("document.querySelector('[data-page=\"developer\"]').click()");
  await sleep(300);
  results.devLocked = await evaluate(`JSON.stringify({
    lockCard: !!document.querySelector('[data-dev-unlock]'),
    devFields: document.querySelectorAll('[data-setting]').length
  })`);
  await evaluate(`(() => {
    document.querySelector('[data-dev-unlock]').click();
    const form = document.querySelector('.dev-lock-form');
    form.querySelector('[data-dev-pin]').value = 'admin123';
    form.requestSubmit();
  })()`);
  await sleep(400);
  results.devUnlocked = await evaluate(`JSON.stringify((() => {
    const range = document.querySelector('[data-setting="idleAmplitude"]');
    range.value = '1.2';
    range.dispatchEvent(new Event('change', { bubbles: true }));
    return {
      banner: !!document.querySelector('[data-dev-banner]'),
      fields: document.querySelectorAll('[data-setting]').length,
      logPanel: !!document.querySelector('#log-panel'),
      logRows: document.querySelectorAll('.log-row').length,
      idleApplied: __app.store.get().settings.idleAmplitude === 1.2
    };
  })())`);

  await evaluate("document.querySelector('#settings-sheet [data-close]').click()");
  await sleep(500);

  /* 面板栏：家是 builtin，控制台入口在栏底，顶栏图标已移除 */
  results.panelRail = await evaluate(`JSON.stringify({
    buttons: document.querySelectorAll('#panel-rail [data-panel]').length,
    hasHome: !!document.querySelector('[data-panel="home"]'),
    homeMounted: !!document.querySelector('#panel-column .home-panel'),
    devices: document.querySelectorAll('#panel-column .device').length,
    consoleEntry: !!document.querySelector('[data-panel-console]'),
    topbarConsoleRemoved: !document.querySelector('#console-btn')
  })`);

  /* 布局验收：1280 舞台 ≥ 850；≤1100 面板 320 覆盖、栏收浮层 */
  const setViewport = (width, height = 800) => send(ws, 'Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  results.layoutWide = await evaluate(`JSON.stringify((() => {
    const host = document.querySelector('#panel-host').getBoundingClientRect();
    const column = document.querySelector('#panel-column').getBoundingClientRect();
    const rail = document.querySelector('#panel-rail').getBoundingClientRect();
    return { stage: Math.round(window.innerWidth - host.width), column: Math.round(column.width), rail: Math.round(rail.width) };
  })())`);
  await setViewport(1000);
  await sleep(500);
  results.layoutNarrow = await evaluate(`JSON.stringify((() => {
    const column = document.querySelector('#panel-column').getBoundingClientRect();
    return {
      column: Math.round(column.width),
      fixed: getComputedStyle(document.querySelector('#panel-column')).position === 'fixed',
      overlayClosed: !document.querySelector('#panel-host').classList.contains('panel-open')
    };
  })())`);
  await evaluate("document.querySelector('[data-panel-toggle]').click()");
  await sleep(400);
  results.layoutNarrowOpen = await evaluate(`JSON.stringify({
    open: document.querySelector('#panel-host').classList.contains('panel-open'),
    closeVisible: !!document.querySelector('.panel-close') && getComputedStyle(document.querySelector('.panel-close')).display !== 'none'
  })`);
  await evaluate("document.querySelector('[data-panel-close]').click()");
  await setViewport(1280);
  await sleep(400);

  /* 安装带 ui.panel 的示例插件 → 进入面板栏 */
  results.pluginInstall = await evaluate(`(async()=>{
    try {
      const b = await (await fetch('./plugins/demo-night.zip')).arrayBuffer();
      const r = await __app.plugins.installBuffer(b, {source:'smoke'});
      return JSON.stringify({id:r.id, trust:r.trust});
    } catch (e) { return 'ERR ' + e.message; }
  })()`);
  await sleep(1000);
  results.downloadedPanel = await evaluate(`JSON.stringify({
    inRail: !!document.querySelector('[data-panel="demo.night"]'),
    label: document.querySelector('[data-panel="demo.night"] .panel-rail-label')?.textContent,
    panelOrder: [...document.querySelectorAll('#panel-rail [data-panel]')].map((n) => n.dataset.panel)
  })`);

  /* 切换下载面板：只换右列，舞台 / 左下对话 / 字幕不重建 */
  await evaluate("document.querySelector('[data-panel=\"demo.night\"]').click()");
  await sleep(800);
  results.panelSwitch = await evaluate(`JSON.stringify({
    demoMounted: !!document.querySelector('#panel-column .ui-page'),
    demoControls: document.querySelectorAll('#panel-column .ui-page .switch, #panel-column .ui-page .slider-row').length,
    homeUnmounted: !document.querySelector('#panel-column .home-panel'),
    dockKept: !!document.querySelector('#ask') && !!document.querySelector('#transcript'),
    devicesStillInStore: __app.store.get().devices.length
  })`);

  /* 故障隔离：mount 抛错只显示错误卡，恢复后回到面板 */
  results.panelError = await evaluate(`(async()=>{
    const host = __app.ui.panels;
    await host.selectPanel('home');
    const def = host.list().find((panel) => panel.id === 'home');
    const original = def.mount;
    def.mount = async () => { throw new Error('smoke 故障注入'); };
    await host.remount();
    const shown = !!document.querySelector('.panel-error');
    const railKept = !!document.querySelector('[data-panel="home"]');
    def.mount = original;
    await host.remount();
    return JSON.stringify({shown, railKept, recovered: !!document.querySelector('#panel-column .home-panel')});
  })()`);

  /* 全部关闭 → 空态 + 面板管理入口；恢复「家」 */
  results.panelEmpty = await evaluate(`(async()=>{
    const host = __app.ui.panels;
    await host.setPanelEnabled('home', false);
    await host.setPanelEnabled('demo.night', false);
    const empty = !!document.querySelector('.panel-empty');
    const manage = !!document.querySelector('[data-panel-manage]');
    await host.setPanelEnabled('home', true);
    await host.setPanelEnabled('demo.night', true);
    return JSON.stringify({empty, manage, restored: !!document.querySelector('#panel-column .home-panel')});
  })()`);

  /* 控制台 7 个标签（入口在面板栏底部） */
  await evaluate("document.querySelector('[data-panel-console]').click()");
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

  /* 全屏插件页保留：从控制台「打开」进入 ui_page */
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
