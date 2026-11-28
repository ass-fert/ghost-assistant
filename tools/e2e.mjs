import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const port = 9337;
const profile = mkdtempSync(join(tmpdir(), 'ghost-e2e-'));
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
  await sleep(12000);

  const evaluate = async (expression) => {
    const result = await send(ws, 'Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    return result.result?.value;
  };

  results.boot = await evaluate("JSON.stringify({conn:__app.store.get().connection,devices:__app.store.get().devices.length,msgs:__app.store.get().messages.length,crypto:!!crypto.subtle})");

  await evaluate("__app.actions.submitText('打开客厅灯')");
  await sleep(2500);
  results.chat = await evaluate("JSON.stringify({last:__app.store.get().messages.slice(-2).map(m=>m.text),bed:__app.home.get('light_living_01').state})");

  await evaluate("__app.home.triggerDemoAlert()");
  await sleep(2500);
  results.alert = await evaluate("JSON.stringify({last:__app.store.get().messages.slice(-1).map(m=>m.text),alerts:__app.store.get().alerts.length})");

  results.plugin = await evaluate(`(async()=>{try{const b=await (await fetch('./plugins/demo-night.zip')).arrayBuffer();const r=await __app.plugins.installBuffer(b,{source:'e2e'});return JSON.stringify({id:r.id,trust:r.trust});}catch(e){return 'ERR '+e.message}})()`);

  await evaluate("__app.consoleUi.open('history')");
  await sleep(800);
  await evaluate(`(()=>{const s=document.querySelectorAll('#console-body select')[1];s.value='state';s.dispatchEvent(new Event('change',{bubbles:true}));return 'ok'})()`);
  await sleep(1200);
  results.historyState = await evaluate("JSON.stringify({table:document.querySelector('#console-body table')?.innerText?.slice(0,120)||'',hasNaN:document.querySelector('#console-body').innerText.includes('NaN')})");

  await send(ws, 'Page.reload', { ignoreCache: false });
  await sleep(10000);
  results.afterReload = await evaluate("JSON.stringify({msgs:__app.store.get().messages.slice(-4).map(m=>m.text),count:__app.store.get().messages.length})");

  results.errors = consoleErrors.slice(0, 10);
  console.log(JSON.stringify(results, null, 2));
  ws.close();
} catch (error) {
  console.error('E2E FAIL', error.message, JSON.stringify(results, null, 2));
  process.exitCode = 1;
} finally {
  proc.kill();
}
