#!/usr/bin/env node
/**
 * 设备内闭环自检：直接打**平板自己**跑着的那套服务（不经过电脑的 Node）。
 *
 * 前置：debug 构建已安装并启动（Node 服务在 127.0.0.1:8899/8090/8091），
 * 平板上 WebView 已连上桥（插件安装/启停要通过 RPC 落到平板端）。
 *
 * 做法：`adb forward` 把设备端口映射到本机随机端口，用 run-as 读取
 * SharedPreferences 里的后台密码与桥 token，然后跑一遍与 selftest 同形的检查：
 * 桥鉴权、后台会话、AstrBot 状态、插件安装链路、告警规则、数据导出、市场。
 *
 * 用法：
 *   node tools/device-selftest.mjs               # 自动选第一台设备
 *   node tools/device-selftest.mjs --serial X    # 指定设备
 *   ADB=/path/to/adb node tools/device-selftest.mjs
 *
 * 退出码：全部通过 0；有 FAIL 1；环境不满足（无设备/未安装）2。
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import WebSocket from 'ws';

const PKG = 'com.ghost.assistant';
const PREFS = 'shared_prefs/ghost.xml';
const DEFAULT_ADB =
  process.platform === 'win32'
    ? `${process.env.LOCALAPPDATA}\\Android\\Sdk\\platform-tools\\adb.exe`
    : 'adb';
const ADB = process.env.ADB || (existsSync(DEFAULT_ADB) ? DEFAULT_ADB : 'adb');

const argv = process.argv.slice(2);
const serialArg = argv.includes('--serial') ? argv[argv.indexOf('--serial') + 1] : '';

const results = [];
const forwardings = [];
let adminBase = '';
let marketBase = '';
let bridgeBase = '';
let origin = '';

function adb(...args) {
  return execFileSync(ADB, serialArg ? ['-s', serialArg, ...args] : args, {
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  }).trim();
}

function record(name, status, detail = '') {
  results.push({ name, status, detail });
  const icon = status === 'PASS' ? '✔' : status === 'SKIP' ? '○' : '✘';
  console.log(`${icon} ${name}${detail ? ` — ${detail}` : ''}`);
}

function assertStep(name, condition, detail = '') {
  if (!condition) {
    record(name, 'FAIL', detail);
    return false;
  }
  record(name, 'PASS', detail);
  return true;
}

function forward(devicePort) {
  const hostPort = Number(adb('forward', 'tcp:0', `tcp:${devicePort}`));
  if (!Number.isInteger(hostPort) || hostPort <= 0) throw new Error(`adb forward 失败：${devicePort}`);
  forwardings.push(hostPort);
  return hostPort;
}

function cleanup() {
  for (const port of forwardings) {
    try {
      adb('forward', '--remove', `tcp:${port}`);
    } catch {
      /* 已移除 */
    }
  }
}

async function http(base, path, { method = 'GET', headers = {}, body } = {}) {
  const response = await fetch(base + path, {
    method,
    headers,
    body,
    redirect: 'manual',
    signal: AbortSignal.timeout(30000),
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  const raw = response.headers.getSetCookie?.() ?? [];
  return { status: response.status, text, json, setCookie: raw };
}

function readPrefs() {
  const xml = adb('shell', 'run-as', PKG, 'cat', PREFS);
  const values = {};
  for (const match of xml.matchAll(/<string name="([^"]+)">([^<]*)<\/string>/g)) {
    values[match[1]] = match[2];
  }
  return values;
}

async function waitHealthy(timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await http(adminBase, '/health', {});
      if (response.status === 200) return true;
    } catch {
      /* 服务还没起来 */
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return false;
}

/**
 * 用第二个 WS 客户端模拟平板：先戳一下（本地反馈之外，服务端应回一句触摸台词），
 * 再说「晚安」（技能命中 → 4 条设备命令 + 一句播报，不经过模型）。
 *
 * @returns {Promise<{frames: object[], close: () => void}>}
 */
function startWsProbe(token) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${new URL(bridgeBase).port}/ws?token=${encodeURIComponent(token)}`);
    const frames = [];
    socket.on('message', (data) => {
      try {
        frames.push(JSON.parse(data.toString()));
      } catch {
        /* 非 JSON 帧忽略 */
      }
    });
    socket.on('error', reject);
    socket.on('open', () => {
      socket.send(JSON.stringify({ type: 'live2d_tap', pos: { x: 0.5, y: 0.2 }, zone: 'head' }));
      setTimeout(() => socket.send(JSON.stringify({ type: 'asr_result', text: '晚安', isFinal: true })), 1200);
      resolve({
        frames,
        close: () => {
          try {
            socket.close();
          } catch {
            /* 已关闭 */
          }
        },
      });
    });
  });
}

async function main() {
  /* ------------------------------ 环境 ------------------------------ */
  let devices = '';
  try {
    devices = adb('devices');
  } catch (error) {
    record('环境：adb 可用', 'FAIL', error.message);
    return 2;
  }
  const online = devices.split('\n').slice(1).filter((line) => /\tdevice$/.test(line));
  if (!online.length) {
    record('环境：设备在线', 'FAIL', '没有已连接的设备（adb devices）');
    return 2;
  }
  record('环境：设备在线', 'PASS', online.length > 1 ? `${online.length} 台，取第一台` : '');

  let pid = '';
  try {
    pid = adb('shell', 'pidof', PKG);
  } catch {
    pid = '';
  }
  if (!pid) {
    record('环境：应用在运行', 'FAIL', `${PKG} 未启动；先 adb install 并打开应用`);
    return 2;
  }
  record('环境：应用在运行', 'PASS', `pid ${pid.split(/\s+/)[0]}`);

  const prefs = readPrefs();
  const token = prefs.node_token;
  const password = prefs.node_admin_password;
  if (!token || !password) {
    record('环境：读取设备凭据', 'FAIL', `run-as 读不到 ${PREFS}（需要 debuggable 构建）`);
    return 2;
  }
  record('环境：读取设备凭据', 'PASS');

  const adminPort = forward(8090);
  const marketPort = forward(8091);
  const bridgePort = forward(8899);
  adminBase = `http://127.0.0.1:${adminPort}`;
  marketBase = `http://127.0.0.1:${marketPort}`;
  bridgeBase = `http://127.0.0.1:${bridgePort}`;
  origin = adminBase;

  if (!(await waitHealthy())) {
    record('服务：后台健康检查', 'FAIL', `${adminBase}/health 3 秒内未就绪`);
    return 2;
  }
  record('服务：后台健康检查', 'PASS');

  /* ------------------------------ 桥 ------------------------------ */
  const health = await http(bridgeBase, '/api/health');
  assertStep('桥：未带 token 被拒绝', health.status === 401, `状态码 ${health.status}`);
  const authed = await http(bridgeBase, `/api/health?token=${encodeURIComponent(token)}`);
  assertStep('桥：token 鉴权通过', authed.status === 200 && authed.json?.ok === true, authed.json?.ok ? '' : authed.text.slice(0, 120));
  const clients = Number(authed.json?.clients ?? 0);
  record('桥：平板端已连接', clients > 0 ? 'PASS' : 'SKIP', `clients=${clients}（0 表示 WebView 未连上，RPC 类步骤会跳过）`);

  /* ------------------------------ 后台会话 ------------------------------ */
  const anonymous = await http(adminBase, '/api/config/get');
  assertStep('后台：未登录访问被拒绝', anonymous.status === 401, `状态码 ${anonymous.status}`);

  const basic = `Basic ${Buffer.from(`admin:${password}`).toString('base64')}`;
  const csrfResponse = await http(adminBase, '/api/csrf', { headers: { authorization: basic } });
  const csrf = csrfResponse.json?.csrf ?? '';
  const cookie = csrfResponse.setCookie.map((item) => item.split(';')[0]).join('; ');
  assertStep('后台：Basic 登录并取得 CSRF', csrfResponse.status === 200 && Boolean(csrf) && Boolean(cookie));
  if (!csrf || !cookie) return 1;

  /* ------------------------------ AstrBot ------------------------------ */
  const status = await http(adminBase, '/api/astrbot/status', { headers: { cookie } });
  assertStep(
    'AstrBot：设备内进程内宿主在运行',
    status.status === 200 && status.json?.state === 'running' && status.json?.host?.kind === 'inprocess',
    status.json?.state ? `state=${status.json.state} host=${status.json.host?.kind}` : status.text.slice(0, 120),
  );

  /* ------------------------------ 设备配对 ------------------------------ */
  const codeResponse = await http(adminBase, '/api/pair/code', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, 'x-ghost-csrf': csrf, cookie },
    body: JSON.stringify({}),
  });
  const pairCode = codeResponse.json?.code ?? '';
  assertStep('配对：后台生成 6 位码', codeResponse.status === 200 && /^\d{6}$/.test(pairCode), pairCode || codeResponse.text.slice(0, 120));

  let pairedToken = '';
  if (pairCode) {
    const pairResponse = await http(bridgeBase, '/api/pair', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: bridgeBase },
      body: JSON.stringify({ code: pairCode, name: '设备自检' }),
    });
    pairedToken = pairResponse.json?.token ?? '';
    assertStep('配对：换到设备专属令牌', pairResponse.status === 200 && pairedToken.startsWith('ghost_'), pairedToken ? `${pairedToken.slice(0, 10)}…` : pairResponse.text.slice(0, 120));

    const pairedHealth = await http(bridgeBase, `/api/health?token=${encodeURIComponent(pairedToken)}`);
    assertStep('配对：设备令牌可访问回环接口', pairedHealth.status === 200, `状态码 ${pairedHealth.status}`);

    const list = await http(adminBase, '/api/pair/list', { headers: { cookie } });
    // 之前跑过自检会留下已撤销记录：只找本次有效的那台（取最新）。
    const device = [...(list.json?.items ?? [])].reverse().find((item) => item.name === '设备自检' && !item.revoked);
    assertStep('配对：后台可见该设备', Boolean(device), device ? device.id : '列表中未找到有效记录');

    if (device) {
      const revoked = await http(adminBase, '/api/pair/revoke', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin, 'x-ghost-csrf': csrf, cookie },
        body: JSON.stringify({ id: device.id }),
      });
      assertStep('配对：撤销成功', revoked.status === 200, `状态码 ${revoked.status}`);
      const afterRevoke = await http(bridgeBase, `/api/health?token=${encodeURIComponent(pairedToken)}`);
      assertStep('配对：撤销后令牌立即失效', afterRevoke.status === 401, `状态码 ${afterRevoke.status}`);
    }
  }

  /* ------------------------------ 插件闭环 ------------------------------ */
  // 用仓库自带的官方签名示例包：设备启动时会把 demo-key.json 预置成官方公钥，
  // 所以这里验证的是「签名校验 → 安装 → 启停 → 卸载」整条真实链路。
  const pluginZip = readFileSync(new URL('../web/plugins/demo-night.zip', import.meta.url));
  const pluginId = 'demo.night';
  // 上传时显式指定 manifest 里的插件 ID：服务器按 ID 落盘，install 再用同一个 ID 取包下发。
  const upload = await http(adminBase, '/api/plugin/upload?filename=demo-night.zip&id=demo.night', {
    method: 'POST',
    headers: { origin, 'x-ghost-csrf': csrf, 'content-type': 'application/zip', cookie },
    body: pluginZip,
  });
  const uploaded = assertStep(
    '插件：官方签名包上传到设备',
    upload.status === 200 && upload.json?.id === pluginId,
    upload.status === 200 ? `size=${upload.json.size}` : upload.text.slice(0, 120),
  );

  if (uploaded) {
    const steps = [
      ['install', '/api/plugin/install', { id: pluginId }],
      ['enable', '/api/plugin/enable', { id: pluginId }],
      ['disable', '/api/plugin/disable', { id: pluginId }],
      ['uninstall', '/api/plugin/uninstall', { id: pluginId }],
    ];
    for (const [label, path, body] of steps) {
      const response = await http(adminBase, path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin, 'x-ghost-csrf': csrf, cookie },
        body: JSON.stringify(body),
      });
      if (response.status === 503 && label === 'install') {
        record(`插件：${label}`, 'SKIP', '平板端未连接（WebView 未连桥），无法下发 RPC');
        break;
      }
      assertStep(`插件：${label}`, response.status === 200, response.status === 200 ? '' : `${response.status} ${response.text.slice(0, 100)}`);
    }
  }

  /* ------------------------------ 告警闭环 ------------------------------ */
  const saved = await http(adminBase, '/api/alert/save', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, 'x-ghost-csrf': csrf, cookie },
    body: JSON.stringify({
      rule: { deviceId: 'sensor_living_01', severity: 'warning', message: '设备自检规则' },
      enabled: true,
    }),
  });
  const ruleId = saved.json?.item?.id ?? '';
  assertStep('告警：规则保存到设备', saved.status === 200 && Boolean(ruleId), ruleId ? `id=${ruleId}` : saved.text.slice(0, 120));
  const alertList = await http(adminBase, '/api/alert/list', { headers: { cookie } });
  assertStep('告警：规则可读回', alertList.status === 200 && (alertList.json?.items ?? []).some((item) => item.id === ruleId));
  if (ruleId) {
    const removed = await http(adminBase, '/api/alert/delete', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin, 'x-ghost-csrf': csrf, cookie },
      body: JSON.stringify({ id: ruleId }),
    });
    assertStep('告警：规则删除', removed.status === 200, removed.status === 200 ? '' : removed.text.slice(0, 100));
  }

  /* ------------------------------ 数据 ------------------------------ */
  const exported = await http(adminBase, '/api/data/export', { headers: { cookie } });
  let payload = null;
  try {
    payload = exported.json;
  } catch {
    payload = null;
  }
  assertStep('数据：导出结构', exported.status === 200 && payload?.schema === 'ghost-store', payload?.schema ?? exported.text.slice(0, 100));

  /* ------------------------------ 市场 ------------------------------ */
  const market = await http(marketBase, '/market/list');
  const items = market.json?.items ?? [];
  assertStep(
    '市场：设备内市场可访问',
    market.status === 200 && Array.isArray(market.json?.items),
    `items=${items.length}（设备市场由 files/ghost/market 生成，示例包随市场运行时自动产出）`,
  );
  const item = items[0];
  if (item?.downloadUrl) {
    const download = await fetch(new URL(item.downloadUrl, marketBase), { signal: AbortSignal.timeout(30000) });
    const bytes = Buffer.from(await download.arrayBuffer());
    assertStep(
      '市场：下载签名包',
      download.status === 200 && bytes.subarray(0, 2).toString('latin1') === 'PK' && bytes.length > 0,
      download.status === 200 ? `${bytes.length} B` : `状态码 ${download.status}`,
    );
  } else {
    record('市场：下载签名包', 'SKIP', '市场列表为空');
  }

  /* ------------------------------ 触摸与技能（WS） ------------------------------ */
  if (clients > 0) {
    const probe = await startWsProbe(token);
    await new Promise((resolve) => setTimeout(resolve, 6000));
    probe.close();

    const frames = probe.frames;
    const touchSpeech = frames.find((frame) => frame.type === 'tts_speak' && frame.meta?.source === 'touch');
    assertStep('触摸：服务端回记忆台词', Boolean(touchSpeech), touchSpeech?.text ?? '未收到 tts_speak(touch)');
    const motion = frames.find((frame) => frame.type === 'live2d_motion');
    assertStep('触摸：动作帧下发', Boolean(motion), motion ? motion.motionId : '未收到 live2d_motion');

    const controls = frames.filter((frame) => frame.type === 'device_control');
    assertStep('技能：晚安场景下发设备命令', controls.length >= 4, `device_control=${controls.length}`);
    const skillSpeech = frames.find((frame) => frame.type === 'tts_speak' && String(frame.text).includes('晚安'));
    assertStep('技能：播报台词', Boolean(skillSpeech), skillSpeech?.text ?? '未收到晚安播报');

    const stats = await http(adminBase, '/api/stats', { headers: { cookie } });
    const skills = stats.json?.skills;
    assertStep(
      '技能：命中指标已落库',
      Boolean(skills) && skills.totalHits >= 1,
      skills ? `hits=${skills.totalHits} llm=${skills.llmCalls} skipRate=${skills.skipRate}` : '无指标',
    );
  } else {
    record('触摸与技能', 'SKIP', '没有已连接的平板端，无法回放交互');
  }

  return results.some((item) => item.status === 'FAIL') ? 1 : 0;
}

let code = 2;
try {
  code = await main();
} catch (error) {
  record('执行异常', 'FAIL', error?.stack ?? String(error));
  code = 1;
} finally {
  cleanup();
  const pass = results.filter((item) => item.status === 'PASS').length;
  const fail = results.filter((item) => item.status === 'FAIL').length;
  const skip = results.filter((item) => item.status === 'SKIP').length;
  console.log(`\n设备自检：PASS ${pass} / FAIL ${fail} / SKIP ${skip}`);
}
process.exitCode = code;
