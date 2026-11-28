import { execFileSync } from 'node:child_process';

const adb = process.env.LOCALAPPDATA + '/Android/Sdk/platform-tools/adb.exe';
const serial = process.env.ADB_SERIAL ? ['-s', process.env.ADB_SERIAL] : [];
const expression = process.argv[2] ?? '1';
const pid = execFileSync(adb, [...serial, 'shell', 'pidof', 'com.ghost.assistant']).toString().trim();
execFileSync(adb, [...serial, 'forward', 'tcp:9335', `localabstract:webview_devtools_remote_${pid}`]);
const list = await (await fetch('http://127.0.0.1:9335/json/list')).json();
const page = list.find((target) => target.type === 'page');
if (!page) throw new Error('no webview page');
const socket = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
let id = 0;
const pending = new Map();
socket.onmessage = (event) => {
  const message = JSON.parse(event.data);
  if (message.id && pending.has(message.id)) {
    pending.get(message.id)(message);
    pending.delete(message.id);
  }
};
const send = (method, params = {}) => new Promise((resolve) => {
  const mid = ++id;
  pending.set(mid, resolve);
  socket.send(JSON.stringify({ id: mid, method, params }));
});
await send('Runtime.enable');
const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
console.log(JSON.stringify(result.result?.result?.value ?? result.result ?? result, null, 2));
socket.close();
