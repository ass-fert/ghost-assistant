/**
 * 自检脚本：node server/selftest.mjs
 *
 * 覆盖：
 * - store 的 SQLite / JSON 双后端、CRUD、分页、保留期、导入导出、密码哈希
 * - admin 的 Basic 鉴权、CSRF、Origin、限流、上传校验、RPC 转发
 * - market 的列表、下载、ECDSA 签名校验、撤销列表签名
 * - agent 的规则兜底、工具审计、告警播报
 *
 * 输出 PASS / FAIL 汇总，失败退出码非 0。
 */
import { createServer } from 'node:net';
import { createServer as createHttpServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import WebSocket from 'ws';
import { openStore, hashPassword, verifyPassword } from './store/index.mjs';
import { createBridge } from './bridge/index.mjs';
import { startAdmin } from './admin/index.mjs';
import { startMarket, createZip, readZipEntries } from './market/index.mjs';
import { Agent } from './agent/index.mjs';

const DAY = 24 * 60 * 60 * 1000;
const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
const results = [];
let failed = 0;
let passed = 0;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    results.push({ name, ok: true });
    console.log(`PASS  ${name}`);
  } catch (error) {
    failed += 1;
    results.push({ name, ok: false, error });
    console.log(`FAIL  ${name}  ->  ${error.message}`);
  }
}

function freePort() {
  return new Promise((resolvePromise, rejectPromise) => {
    const server = createServer();
    server.once('error', rejectPromise);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolvePromise(port));
    });
  });
}

const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');

async function main() {
  const tempDir = mkdtempSync(join(tmpdir(), 'ghost-selftest-'));
  const dataDir = join(tempDir, 'data');
  const marketDir = join(tempDir, 'market');
  const jsonDir = join(tempDir, 'json-data');

  let store = null;
  let bridgeServer = null;
  let adminServer = null;
  let marketServer = null;
  let ttsProvider = null;
  let ws = null;

  const adminPort = await freePort();
  const bridgePort = await freePort();
  const marketPort = await freePort();
  const adminBase = `http://127.0.0.1:${adminPort}`;
  const marketBase = `http://127.0.0.1:${marketPort}`;
  const adminPassword = 'test-admin-pass';
  const token = 'test-token';
  const basic = `Basic ${Buffer.from(`admin:${adminPassword}`).toString('base64')}`;

  const request = async (path, { method = 'GET', headers = {}, body, cookie } = {}) => {
    const finalHeaders = { ...headers };
    if (cookie) finalHeaders.cookie = cookie;
    const response = await fetch(adminBase + path, { method, headers: finalHeaders, body, redirect: 'manual' });
    const text = await response.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    const setCookieRaw =
      typeof response.headers.getSetCookie === 'function'
        ? response.headers.getSetCookie()
        : response.headers.get('set-cookie')
          ? [response.headers.get('set-cookie')]
          : [];
    return { status: response.status, headers: response.headers, text, json, setCookie: setCookieRaw };
  };

  try {
    store = await openStore({ dataDir });
    console.log(`\n[selftest] 临时数据目录：${tempDir}`);
    console.log(`[selftest] 数据引擎：${store.kind}\n`);

    /* ------------------------------ store ------------------------------ */
    await test('store: config 读写与类型保留', () => {
      store.setConfig('demo.object', { a: 1, b: [2, 3] });
      store.setConfig('demo.bool', true);
      assert(store.getConfig('demo.object').a === 1, '对象读取失败');
      assert(store.getConfig('demo.bool') === true, '布尔读取失败');
      assert(store.getConfig('missing', 'fallback') === 'fallback', '默认值失败');
      store.deleteConfig('demo.bool');
      assert(store.getConfig('demo.bool', null) === null, '删除失败');
    });

    await test('store: chat_log 分页与检索', () => {
      const first = store.addChat({ role: 'user', text: '打开客厅灯', meta: { source: 'test' } });
      store.addChat({ role: 'assistant', text: '已打开客厅灯。', meta: { source: 'test' } });
      const page = store.listChat({ limit: 1, offset: 0, q: '客厅' });
      assert(page.total === 2, `分页总数错误：${page.total}`);
      assert(page.items.length === 1, '分页条数错误');
      assert(page.items[0].id >= first.id, '排序错误');
      const byRole = store.listChat({ role: 'assistant' });
      assert(byRole.total === 1, '角色筛选失败');
    });

    await test('store: memory 检索与删除', () => {
      const memory = store.addMemory({ kind: 'preference', text: '主人喜欢客厅灯亮度 60' });
      store.addMemory({ kind: 'fact', text: '家里有一只猫叫团子' });
      const hits = store.searchMemory('客厅灯');
      assert(hits.length >= 1 && hits[0].text.includes('客厅灯'), '关键词检索失败');
      assert(store.deleteMemory(memory.id), '删除记忆失败');
      assert(store.listMemory({ q: '客厅灯' }).total === 0, '删除后仍可查到');
    });

    await test('store: 告警规则 / 事件 / 审计', () => {
      const rule = store.saveAlertRule({ rule: { deviceId: 'sensor_living_01', message: '温度过高' }, enabled: true });
      assert(store.listAlertRules().some((item) => item.id === rule.id), '规则未保存');
      store.addAlertEvent({ ruleId: rule.id, deviceId: 'sensor_living_01', msg: '温度 31 度', severity: 'warning' });
      assert(store.listAlertEvents().total === 1, '告警事件未落库');
      store.addAudit({ tool: 'control_device', args: { deviceId: 'light_living_01' }, result: { ok: true }, durationMs: 12 });
      const audits = store.listAudit({ tool: 'control_device' });
      assert(audits.total >= 1 && audits.items[0].duration_ms === 12, '审计记录错误');
      assert(store.deleteAlertRule(rule.id), '删除规则失败');
    });

    await test('store: 会话与密码哈希', () => {
      const session = store.createSession();
      assert(store.getSession(session.token)?.token === session.token, '会话读取失败');
      store.deleteSession(session.token);
      assert(store.getSession(session.token) === null, '会话删除失败');
      const hash = hashPassword('p@ssw0rd');
      assert(hash.startsWith('scrypt$') && !hash.includes('p@ssw0rd'), '密码不是 scrypt 哈希');
      assert(verifyPassword('p@ssw0rd', hash), '密码校验失败');
      assert(!verifyPassword('wrong', hash), '错误密码被接受');
    });

    await test('store: 导出 / 导入整体恢复', () => {
      store.setConfig('export.marker', 'before');
      const backup = store.exportAll();
      assert(backup.schema === 'ghost-store' && backup.tables.config, '导出结构错误');
      store.setConfig('export.marker', 'after');
      store.addChat({ role: 'user', text: '导入前临时消息' });
      const restored = store.importAll(backup);
      assert(restored.ok, '导入失败');
      assert(store.getConfig('export.marker') === 'before', '配置未恢复');
      assert(!store.listChat({ q: '导入前临时消息' }).items.length, '临时数据未被替换');
    });

    await test('store: 保留期清理（原始 30 天 / 聚合 1 年）', () => {
      store.addChat({ role: 'user', text: '很旧的消息', ts: Date.now() - 31 * DAY });
      store.addAudit({ tool: 'old.tool', result: { ok: true }, ts: Date.now() - 31 * DAY });
      const report = store.pruneRetention();
      assert(report.removed.chat_log >= 1, '旧对话未清理');
      assert(report.removed.tool_audit >= 1, '旧审计未清理');
      const daily = store.getConfig('stats.daily', {});
      assert(Object.keys(daily).length >= 1, '聚合统计未生成');
    });

    await test('store: JSON 退化后端可用（含导出导入）', async () => {
      const jsonStore = await openStore({ dataDir: jsonDir, engine: 'json' });
      assert(jsonStore.kind === 'json', '未退化为 JSON');
      jsonStore.setConfig('json.demo', 1);
      jsonStore.addChat({ role: 'user', text: 'JSON 模式' });
      jsonStore.upsertDevice('d1', { deviceId: 'd1', state: 'on' });
      const backup = jsonStore.exportAll();
      jsonStore.setConfig('json.demo', 2);
      jsonStore.addChat({ role: 'user', text: '临时' });
      jsonStore.importAll(backup);
      assert(jsonStore.getConfig('json.demo') === 1, 'JSON 导入后配置丢失');
      assert(jsonStore.listChat().total === 1, 'JSON 导入后对话数量错误');
      assert(jsonStore.getDevice('d1')?.device?.state === 'on', 'JSON 导入后设备镜像丢失');
      jsonStore.close();
    });

    await test('agent: 规则兜底打开客厅灯', async () => {
      const agent = new Agent({ store, llm: null });
      const spoken = [];
      const controlled = [];
      const ctx = {
        send: () => {},
        speak: (text, emotion) => spoken.push({ text, emotion }),
        control: async (deviceId, cmd) => {
          controlled.push({ deviceId, cmd });
          return true;
        },
        listDevices: () => [
          { deviceId: 'light_living_01', name: '客厅主灯', room: 'living_room', state: 'off', value: 0 },
        ],
        rpc: async () => {
          throw new Error('offline');
        },
        invokePlugin: async () => ({}),
      };
      const result = await agent.handleUtterance('打开客厅灯', ctx);
      assert(result.ok, '规则兜底未返回');
      assert(spoken.some((item) => item.text.includes('已打开客厅主灯')), `播报错误：${spoken.map((i) => i.text).join('|')}`);
      assert(controlled.some((item) => item.deviceId === 'light_living_01' && item.cmd.state === 'on'), '设备控制未执行');
      assert(store.listAudit({ source: 'rule' }).total >= 1, '规则控制未写审计');
    });

    await test('agent: LLM 失败自动兜底', async () => {
      const agent = new Agent({
        store,
        llm: { baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'invalid', model: 'test' },
      });
      const spoken = [];
      const ctx = {
        send: () => {},
        speak: (text) => spoken.push(text),
        control: async () => true,
        listDevices: () => [],
      };
      await agent.handleUtterance('你好', ctx);
      assert(spoken.length >= 1, 'LLM 失败后没有兜底播报');
      assert(spoken.some((text) => text.includes('幽灵')), '兜底内容异常');
    });

    await test('agent: 告警播报且不自动操作设备', async () => {
      const agent = new Agent({ store, llm: null });
      const spoken = [];
      const controlled = [];
      const ctx = {
        send: () => {},
        speak: (text, emotion) => spoken.push({ text, emotion }),
        control: async (deviceId) => {
          controlled.push(deviceId);
          return true;
        },
        listDevices: () => [{ deviceId: 'lock_entry_01', name: '玄关门锁', room: 'entry', state: 'locked' }],
      };
      const before = store.listAlertEvents().total;
      const result = await agent.handleAlert(ctx, {
        deviceId: 'lock_entry_01',
        msg: '门没有关好',
        severity: 'warning',
      });
      assert(result.ok, '告警处理失败');
      assert(spoken.length === 1 && spoken[0].text.includes('玄关门锁'), '告警播报错误');
      assert(controlled.length === 0, '告警不应自动操作设备');
      assert(store.listAlertEvents().total === before + 1, '告警事件未落库');
    });

    /* ------------------------------ 启动服务 ------------------------------ */
    const fakeAstrBotConfig = {
      enabled: true,
      mode: 'local',
      port: 6185,
      rootDir: join(tempDir, 'astrbot'),
      baseUrl: 'http://127.0.0.1:6185',
      hasApiKey: false,
      apiKey: '',
      dashboardPassword: '',
      username: 'ghost',
      sessionId: 'ghost-main',
    };
    const fakeAstrBot = {
      status() {
        return {
          state: 'running',
          enabled: true,
          mode: 'local',
          running: true,
          installed: true,
          installation: { version: '4.99.0', installed: true },
          process: { pid: 4321, status: 'running' },
          baseUrl: 'http://127.0.0.1:6185',
          dashboardUrl: 'http://127.0.0.1:6185',
          port: 6185,
          lastError: '',
          install: { status: 'done', percent: 100 },
          config: fakeAstrBotConfig,
        };
      },
      logs() {
        return [{ ts: Date.now(), level: 'info', message: 'fake astrbot log' }];
      },
      async updateSettings(patch) {
        Object.assign(fakeAstrBotConfig, patch);
        return { ...fakeAstrBot.status(), pending: false };
      },
      async start() {
        return { state: 'running' };
      },
      async stop() {
        return { state: 'stopped' };
      },
      async restart() {
        return { state: 'running' };
      },
      async testConnection() {
        return { ok: true, message: 'AstrBot 可访问', dashboardUrl: 'http://127.0.0.1:6185' };
      },
      async resetDashboardPassword(password) {
        fakeAstrBotConfig.dashboardPassword = password;
        return true;
      },
      async install() {
        return { version: '4.99.0' };
      },
    };
    bridgeServer = createBridge({ port: bridgePort, token, store, agent: new Agent({ store, llm: null }) });
    await bridgeServer.start();
    adminServer = await startAdmin({
      port: adminPort,
      store,
      password: adminPassword,
      bridge: bridgeServer,
      astrbot: fakeAstrBot,
    });
    marketServer = await startMarket({ port: marketPort, marketDir, store });

    // 假在线语音服务商：只认 /v1/audio/speech，回固定 mp3 字节，用来验证桥与配置链路
    const ttsProviderPort = await freePort();
    const ttsRequests = [];
    ttsProvider = createHttpServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        if (req.method !== 'POST' || req.url !== '/v1/audio/speech') {
          res.writeHead(404, { 'content-type': 'text/plain' });
          res.end('not found');
          return;
        }
        try {
          ttsRequests.push(JSON.parse(body));
        } catch {
          ttsRequests.push(null);
        }
        res.writeHead(200, { 'content-type': 'audio/mpeg' });
        res.end(Buffer.from('ID3-ghost-tts'));
      });
    });
    await new Promise((resolvePromise) => ttsProvider.listen(ttsProviderPort, '127.0.0.1', resolvePromise));
    const ttsBaseUrl = `http://127.0.0.1:${ttsProviderPort}/v1`;

    /* ------------------------------ 鉴权 ------------------------------ */
    let cookie = '';
    let csrf = '';
    const origin = `http://127.0.0.1:${adminPort}`;

    await test('admin: 未登录访问 API 返回 401 JSON', async () => {
      const response = await request('/api/config/get');
      assert(response.status === 401, `状态码 ${response.status}`);
      assert(response.json?.error?.code === 'UNAUTHORIZED', '错误结构不正确');
    });

    await test('admin: 健康检查公开且允许控制台跨源读取', async () => {
      const response = await request('/api/health');
      assert(response.status === 200, `状态码 ${response.status}`);
      assert(response.json?.ok === true, '健康检查结构不正确');
      assert(
        response.headers.get('access-control-allow-origin') === '*',
        '平板端控制台跨端口探测需要 CORS 头',
      );
    });

    await test('admin: 错误密码返回 401', async () => {
      const wrong = `Basic ${Buffer.from('admin:wrong-password').toString('base64')}`;
      const response = await request('/api/config/get', { headers: { authorization: wrong } });
      assert(response.status === 401, `状态码 ${response.status}`);
    });

    await test('admin: 正确 Basic 获取 CSRF 与 HttpOnly Cookie', async () => {
      const response = await request('/api/csrf', { headers: { authorization: basic } });
      assert(response.status === 200, `状态码 ${response.status}`);
      assert(/^[a-f0-9]{64}$/.test(response.json.csrf), 'CSRF 格式错误');
      const rawCookie = response.setCookie.join(';');
      assert(/HttpOnly/i.test(rawCookie), 'Cookie 缺少 HttpOnly');
      assert(/SameSite=Strict/i.test(rawCookie), 'Cookie 缺少 SameSite=Strict');
      cookie = response.setCookie.map((item) => item.split(';')[0]).join('; ');
      csrf = response.json.csrf;
      assert(!!cookie, '未收到会话 Cookie');
    });

    await test('admin: POST 缺少 CSRF 被拒绝', async () => {
      const response = await request('/api/system/devmode', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin },
        body: JSON.stringify({ enabled: true }),
        cookie,
      });
      assert(response.status === 403, `状态码 ${response.status}`);
      assert(response.json?.error?.code === 'CSRF_INVALID', '错误码不正确');
    });

    await test('admin: 跨站 Origin 被拒绝', async () => {
      const response = await request('/api/system/devmode', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://evil.example',
          'x-ghost-csrf': csrf,
        },
        body: JSON.stringify({ enabled: true }),
        cookie,
      });
      assert(response.status === 403, `状态码 ${response.status}`);
      assert(response.json?.error?.code === 'FORBIDDEN_ORIGIN', '错误码不正确');
    });

    await test('admin: 正确 CSRF 保存配置且敏感字段脱敏', async () => {
      const response = await request('/api/config/save', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin,
          'x-ghost-csrf': csrf,
        },
        body: JSON.stringify({ config: { 'llm.api_key': 'sk-very-secret', 'ui.theme': 'purple' } }),
        cookie,
      });
      assert(response.status === 200, `状态码 ${response.status}：${response.text}`);
      const read = await request('/api/config/get', { cookie });
      assert(read.status === 200, '读取配置失败');
      assert(read.json.config['llm.api_key'] === '******', '敏感字段未脱敏');
      assert(read.json.config['ui.theme'] === 'purple', '普通字段未保存');
      assert(store.getConfig('llm.api_key') === 'sk-very-secret', '真实值未保存');
    });

    await test('admin: 通用配置接口不泄露 AstrBot 嵌套密钥', async () => {
      store.setConfig('astrbot.config', {
        mode: 'local',
        apiKey: 'abk_secret_value',
        dashboardPassword: 'DashboardSecret1',
      });
      const read = await request('/api/config/get', { cookie });
      assert(read.status === 200, '读取配置失败');
      assert(!('astrbot.config' in read.json.config), 'AstrBot 配置不应出现在通用配置里');
      store.deleteConfig('astrbot.config');
    });

    await test('admin: AstrBot 状态与配置接口鉴权后可用', async () => {
      const anonymous = await request('/api/astrbot/status');
      assert(anonymous.status === 401, `未鉴权状态码 ${anonymous.status}`);
      const status = await request('/api/astrbot/status', { cookie });
      assert(status.status === 200, `状态码 ${status.status}`);
      assert(status.json.available === true, '运行时未标记可用');
      assert(status.json.state === 'running', '运行状态错误');
      assert(status.json.config.mode === 'local', '配置未返回');
      assert(Array.isArray(status.json.logs) && status.json.logs.length >= 1, '日志未返回');

      const saved = await request('/api/astrbot/config', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin, 'x-ghost-csrf': csrf },
        body: JSON.stringify({ config: { enabled: true, mode: 'local', autoStart: true } }),
        cookie,
      });
      assert(saved.status === 200, `保存状态码 ${saved.status}：${saved.text}`);
      assert(saved.json.config.enabled === true, '配置未生效');
      assert(fakeAstrBotConfig.autoStart === true, '运行时未收到配置');

      const tested = await request('/api/astrbot/test', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin, 'x-ghost-csrf': csrf },
        body: '{}',
        cookie,
      });
      assert(tested.status === 200 && tested.json.ok === true, '连通性测试失败');

      const password = await request('/api/astrbot/password', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin, 'x-ghost-csrf': csrf },
        body: JSON.stringify({ password: 'NewPass123' }),
        cookie,
      });
      assert(password.status === 200, `密码重置失败：${password.status}`);
      assert(fakeAstrBotConfig.dashboardPassword === 'NewPass123', '密码未传给运行时');
    });

    await test('admin: 上传扩展名与 ZIP 魔数校验', async () => {
      const txt = await request('/api/plugin/upload?filename=evil.txt', {
        method: 'POST',
        headers: { origin, 'x-ghost-csrf': csrf, 'content-type': 'application/octet-stream' },
        body: Buffer.from('hello'),
        cookie,
      });
      assert(txt.status === 400 && txt.json?.error?.code === 'BAD_EXTENSION', `扩展名校验失败：${txt.status}`);
      const badZip = await request('/api/plugin/upload?filename=evil.zip', {
        method: 'POST',
        headers: { origin, 'x-ghost-csrf': csrf, 'content-type': 'application/octet-stream' },
        body: Buffer.from('not a zip'),
        cookie,
      });
      assert(badZip.status === 400 && badZip.json?.error?.code === 'BAD_ZIP', `ZIP 校验失败：${badZip.status}`);
    });

    await test('admin: 无平板端时 RPC 返回 503', async () => {
      const response = await request('/api/device/list', { cookie });
      assert(response.status === 503, `状态码 ${response.status}`);
      assert(response.json?.error?.code === 'NO_CLIENT', '错误码不正确');
    });

    /* ------------------------------ WS 客户端与 RPC ------------------------------ */
    const rpcCalls = [];
    const responders = {
      'device.list': () => ({
        items: [
          { deviceId: 'light_living_01', name: '客厅主灯', room: '客厅', state: 'on', value: 80, online: true },
        ],
      }),
      'device.control': () => ({ ok: true, accepted: true }),
      'plugin.list': () => ({
        items: [
          { id: 'ghost.example.lighting', name: '暖光氛围灯', version: '1.0.0', permissions: ['device.control'], enabled: true },
        ],
      }),
      'plugin.permissions': () => ({ id: 'ghost.example.lighting', permissions: ['device.control'] }),
      'plugin.install': () => ({ ok: true, installed: true }),
      'plugin.uninstall': () => ({ ok: true }),
      'plugin.enable': () => ({ ok: true }),
      'plugin.disable': () => ({ ok: true }),
      'plugin.permissions.revoke': () => ({ ok: true }),
      'live2d.switch': () => ({ ok: true, current: 'yuan' }),
      'panel.preview': () => ({ schema: { type: 'page', title: '测试面板', children: [] } }),
      'sensor.history': () => ({ items: [{ ts: Date.now(), value: 24.5, unit: '℃' }] }),
      'alert.save': () => ({ ok: true }),
      'alert.delete': () => ({ ok: true }),
    };

    await test('bridge: 平板端 WS 可连接并响应 admin_request', async () => {
      ws = new WebSocket(`ws://127.0.0.1:${bridgePort}/ws?token=${token}`);
      await new Promise((resolvePromise, rejectPromise) => {
        const timer = setTimeout(() => rejectPromise(new Error('WS 连接超时')), 5000);
        ws.once('open', () => {
          clearTimeout(timer);
          resolvePromise();
        });
        ws.once('error', (error) => {
          clearTimeout(timer);
          rejectPromise(error);
        });
      });
      ws.on('message', (raw) => {
        let message;
        try {
          message = JSON.parse(raw.toString());
        } catch {
          return;
        }
        if (message.type !== 'admin_request') return;
        rpcCalls.push(message.method);
        const responder = responders[message.method];
        const data = responder ? responder(message.params) : null;
        ws.send(
          JSON.stringify({
            type: 'admin_response',
            reqId: message.reqId,
            ok: Boolean(responder),
            data,
            error: responder ? undefined : { message: `未知方法 ${message.method}` },
          }),
        );
      });
      await sleep(120);
      assert(ws.readyState === WebSocket.OPEN, 'WS 未保持连接');
    });

    /* ------------------------------ 模型服务配置通道 ------------------------------ */
    const llmWaiters = new Set();
    ws.on('message', (raw) => {
      let message;
      try {
        message = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (!String(message.type ?? '').startsWith('llm_')) return;
      for (const waiter of [...llmWaiters]) {
        if (!waiter.match(message)) continue;
        llmWaiters.delete(waiter);
        waiter.resolve(message);
      }
    });

    function requestLlm(payload, timeoutMs = 4000) {
      return new Promise((resolvePromise, rejectPromise) => {
        const waiter = {
          match: (message) => message.type === payload.type && message.requestId === payload.requestId,
          resolve: resolvePromise,
        };
        llmWaiters.add(waiter);
        const timer = setTimeout(() => {
          if (llmWaiters.delete(waiter)) rejectPromise(new Error('LLM 响应超时'));
        }, timeoutMs);
        const done = waiter.resolve;
        waiter.resolve = (message) => {
          clearTimeout(timer);
          done(message);
        };
        ws.send(JSON.stringify(payload));
      });
    }

    await test('bridge: llm_status 初始未配置', async () => {
      const message = await requestLlm({ type: 'llm_status', requestId: 'llm_selftest_1' });
      assert(message.ok === true, `ok=${message.ok} ${message.error?.message ?? ''}`);
      assert(message.data?.configured === false, '初始应为未配置');
      assert(message.data?.source === 'none', `source=${message.data?.source}`);
    });

    await test('bridge: llm_config 保存后只回密钥尾号', async () => {
      const secret = 'sk-selftest-1234';
      const saved = await requestLlm({
        type: 'llm_config',
        requestId: 'llm_selftest_2',
        baseUrl: 'https://api.example.com/v1',
        model: 'gpt-4o-mini',
        apiKey: secret,
      });
      assert(saved.ok === true, saved.error?.message);
      assert(saved.data?.configured === true, '保存后应为已配置');
      assert(saved.data?.keyTail === '1234', `尾号=${saved.data?.keyTail}`);
      assert(!JSON.stringify(saved).includes(secret), '响应不得包含明文密钥');

      const status = await requestLlm({ type: 'llm_status', requestId: 'llm_selftest_3' });
      assert(status.data?.source === 'settings', `source=${status.data?.source}`);
      assert(status.data?.hasKey === true, '应标记已有密钥');
    });

    await test('bridge: llm_config 拒绝非法地址', async () => {
      const bad = await requestLlm({
        type: 'llm_config',
        requestId: 'llm_selftest_4',
        baseUrl: 'ftp://example.com',
        model: 'm',
        apiKey: '',
      });
      assert(bad.ok === false, '非法地址应被拒绝');
      assert(/http\/https/.test(bad.error?.message ?? ''), bad.error?.message);
    });

    /* ------------------------------ 在线语音通道 ------------------------------ */
    const ttsWaiters = new Set();
    ws.on('message', (raw) => {
      let message;
      try {
        message = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (!['tts_status', 'tts_config', 'tts_test', 'tts_synth'].includes(message.type)) return;
      for (const waiter of [...ttsWaiters]) {
        if (!waiter.match(message)) continue;
        ttsWaiters.delete(waiter);
        waiter.resolve(message);
      }
    });

    function requestTts(payload, timeoutMs = 8000) {
      return new Promise((resolvePromise, rejectPromise) => {
        const waiter = {
          match: (message) => message.type === payload.type && message.requestId === payload.requestId,
          resolve: resolvePromise,
        };
        ttsWaiters.add(waiter);
        const timer = setTimeout(() => {
          if (ttsWaiters.delete(waiter)) rejectPromise(new Error('TTS 响应超时'));
        }, timeoutMs);
        const done = waiter.resolve;
        waiter.resolve = (message) => {
          clearTimeout(timer);
          done(message);
        };
        ws.send(JSON.stringify(payload));
      });
    }

    await test('bridge: tts_status 初始未配置', async () => {
      const message = await requestTts({ type: 'tts_status', requestId: 'tts_selftest_1' });
      assert(message.ok === true, `ok=${message.ok} ${message.error?.message ?? ''}`);
      assert(message.data?.configured === false, '初始应为未配置');
      assert(message.data?.source === 'none', `source=${message.data?.source}`);
    });

    await test('bridge: tts_config 保存后只回密钥尾号', async () => {
      const secret = 'sk-tts-selftest-4321';
      const saved = await requestTts({
        type: 'tts_config',
        requestId: 'tts_selftest_2',
        baseUrl: ttsBaseUrl,
        model: 'tts-1',
        apiKey: secret,
      });
      assert(saved.ok === true, saved.error?.message);
      assert(saved.data?.configured === true, '保存后应为已配置');
      assert(saved.data?.keyTail === '4321', `尾号=${saved.data?.keyTail}`);
      assert(!JSON.stringify(saved).includes(secret), '响应不得包含明文密钥');
    });

    await test('bridge: tts_synth 合成并回 base64 音频', async () => {
      const message = await requestTts({
        type: 'tts_synth',
        requestId: 'tts_selftest_3',
        text: '你好',
        voice: 'nova',
      });
      assert(message.ok === true, message.error?.message);
      assert(message.data?.mime === 'audio/mpeg', `mime=${message.data?.mime}`);
      assert(message.data?.voice === 'nova', `voice=${message.data?.voice}`);
      assert(Buffer.from(message.data.audio, 'base64').toString() === 'ID3-ghost-tts', '音频内容不一致');
      const sent = ttsRequests.at(-1);
      assert(sent?.input === '你好', `input=${sent?.input}`);
      assert(sent?.voice === 'nova', `voice=${sent?.voice}`);
      assert(sent?.model === 'tts-1', `model=${sent?.model}`);
      assert(sent?.response_format === 'mp3', `response_format=${sent?.response_format}`);
    });

    await test('bridge: tts_test 返回体积与音色', async () => {
      const message = await requestTts({ type: 'tts_test', requestId: 'tts_selftest_4', voice: 'alloy' });
      assert(message.ok === true, message.error?.message);
      assert(message.data?.ok === true, `ok=${message.data?.ok}`);
      assert(message.data?.bytes === 13, `bytes=${message.data?.bytes}`);
      assert(message.data?.voice === 'alloy');
    });

    await test('bridge: tts_config 拒绝非法地址', async () => {
      const bad = await requestTts({
        type: 'tts_config',
        requestId: 'tts_selftest_5',
        baseUrl: 'ftp://example.com',
        model: 'm',
        apiKey: '',
      });
      assert(bad.ok === false, '非法地址应被拒绝');
      assert(/http\/https/.test(bad.error?.message ?? ''), bad.error?.message);
    });

    await test('admin: 在线后设备列表 RPC 成功', async () => {      const response = await request('/api/device/list', { cookie });
      assert(response.status === 200, `状态码 ${response.status}：${response.text}`);
      assert(Array.isArray(response.json.items) && response.json.items[0].deviceId === 'light_living_01', '设备数据错误');
      assert(rpcCalls.includes('device.list'), '未收到 RPC 请求');
    });

    await test('admin: 设备控制与统计接口', async () => {
      const control = await request('/api/device/control', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin, 'x-ghost-csrf': csrf },
        body: JSON.stringify({ deviceId: 'light_living_01', cmd: { state: 'off' } }),
        cookie,
      });
      assert(control.status === 200, `设备控制返回 ${control.status}：${control.text}`);
      const bad = await request('/api/device/control', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin, 'x-ghost-csrf': csrf },
        body: JSON.stringify({ deviceId: '../etc/passwd', cmd: { state: 'on' } }),
        cookie,
      });
      assert(bad.status === 400, '非法设备 ID 未被拒绝');
      const stats = await request('/api/stats', { cookie });
      assert(stats.status === 200 && stats.json.counts, '统计接口不可用');
      assert(typeof stats.json.counts.chat_log === 'number', '统计字段缺失');
    });

    await test('admin: 插件列表 / 权限 / 面板预览 RPC', async () => {
      const list = await request('/api/plugin/list', { cookie });
      assert(list.status === 200 && list.json.items[0].id === 'ghost.example.lighting', '插件列表错误');
      const permissions = await request('/api/plugin/permissions?id=ghost.example.lighting', { cookie });
      assert(permissions.status === 200 && permissions.json.permissions.includes('device.control'), '权限数据错误');
      const panel = await request('/api/panel/preview', { cookie });
      assert(panel.status === 200 && panel.json.schema?.type === 'page', '面板预览错误');
    });

    await test('admin: 插件上传、安装、启停、权限撤销', async () => {
      const zip = createZip([
        {
          name: 'manifest.json',
          data: JSON.stringify({
            id: 'demo.plugin',
            name: '演示插件',
            version: '1.0.0',
            permissions: ['device.read'],
          }),
        },
        { name: 'index.js', data: 'export const ok = true;\n' },
      ]);
      const upload = await request('/api/plugin/upload?filename=demo.plugin.zip', {
        method: 'POST',
        headers: { origin, 'x-ghost-csrf': csrf, 'content-type': 'application/zip' },
        body: zip,
        cookie,
      });
      assert(upload.status === 200 && upload.json.id === 'demo.plugin', `上传失败：${upload.status} ${upload.text}`);
      assert(upload.json.size === zip.length, '上传大小不一致');
      for (const [path, body] of [
        ['/api/plugin/install', { id: 'demo.plugin' }],
        ['/api/plugin/enable', { id: 'demo.plugin' }],
        ['/api/plugin/disable', { id: 'demo.plugin' }],
        ['/api/plugin/permissions/revoke', { id: 'demo.plugin', permissions: ['device.read'] }],
        ['/api/plugin/uninstall', { id: 'demo.plugin' }],
      ]) {
        const response = await request(path, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin, 'x-ghost-csrf': csrf },
          body: JSON.stringify(body),
          cookie,
        });
        assert(response.status === 200, `${path} 返回 ${response.status}：${response.text}`);
      }
    });

    await test('admin: Live2D 列表与切换', async () => {
      const list = await request('/api/live2d/list', { cookie });
      assert(list.status === 200 && list.json.items.some((item) => item.id === 'yuan'), '未找到 yuan 模型');
      const switched = await request('/api/live2d/switch', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin, 'x-ghost-csrf': csrf },
        body: JSON.stringify({ id: 'yuan' }),
        cookie,
      });
      assert(switched.status === 200, `切换失败：${switched.status} ${switched.text}`);
      const missing = await request('/api/live2d/switch', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin, 'x-ghost-csrf': csrf },
        body: JSON.stringify({ id: '../../etc/passwd' }),
        cookie,
      });
      assert(missing.status === 404, '非法模型路径未被拒绝');
    });

    await test('admin: 告警规则保存 / 列表 / 删除', async () => {
      const saved = await request('/api/alert/save', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin, 'x-ghost-csrf': csrf },
        body: JSON.stringify({
          rule: { deviceId: 'sensor_living_01', severity: 'warning', message: '湿度偏低' },
          enabled: true,
        }),
        cookie,
      });
      assert(saved.status === 200 && saved.json.item.id, `保存失败：${saved.status}`);
      const ruleId = saved.json.item.id;
      const list = await request('/api/alert/list', { cookie });
      assert(list.status === 200 && list.json.items.some((item) => item.id === ruleId), '规则列表缺少新规则');
      const removed = await request('/api/alert/delete', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin, 'x-ghost-csrf': csrf },
        body: JSON.stringify({ id: ruleId }),
        cookie,
      });
      assert(removed.status === 200, '删除告警规则失败');
    });

    await test('admin: 记忆新增 / 列表 / 删除', async () => {
      const saved = await request('/api/memory/save', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin, 'x-ghost-csrf': csrf },
        body: JSON.stringify({ kind: 'preference', text: '周末喜欢把窗帘拉开' }),
        cookie,
      });
      assert(saved.status === 200, `保存记忆失败：${saved.status}`);
      const list = await request('/api/memory/list?q=窗帘', { cookie });
      assert(list.status === 200 && list.json.items.length >= 1, '记忆检索失败');
      const removed = await request('/api/memory/delete', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin, 'x-ghost-csrf': csrf },
        body: JSON.stringify({ id: list.json.items[0].id }),
        cookie,
      });
      assert(removed.status === 200, '删除记忆失败');
    });

    await test('admin: 信任公钥添加 / 列表 / 删除', async () => {
      const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
      const pem = pair.publicKey.export({ type: 'spki', format: 'pem' });
      const added = await request('/api/trust/keys/add', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin, 'x-ghost-csrf': csrf },
        body: JSON.stringify({ key_id: 'testkey_1', name: '测试公钥', pem }),
        cookie,
      });
      assert(added.status === 200, `添加公钥失败：${added.status} ${added.text}`);
      const list = await request('/api/trust/keys', { cookie });
      assert(list.json.items.some((item) => item.key_id === 'testkey_1'), '公钥列表缺少记录');
      const removed = await request('/api/trust/keys/delete', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin, 'x-ghost-csrf': csrf },
        body: JSON.stringify({ key_id: 'testkey_1' }),
        cookie,
      });
      assert(removed.status === 200, '删除公钥失败');
    });

    await test('admin: 市场源保存 / 列表', async () => {
      const saved = await request('/api/market/source/save', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin, 'x-ghost-csrf': csrf },
        body: JSON.stringify({ id: 'selftest', name: '自检市场', url: marketBase, official: false }),
        cookie,
      });
      assert(saved.status === 200, `保存市场源失败：${saved.status}`);
      const list = await request('/api/market/source/list', { cookie });
      assert(list.json.items.some((item) => item.id === 'selftest'), '市场源列表缺少记录');
    });

    await test('admin: 开发者模式切换', async () => {
      const enabled = await request('/api/system/devmode', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin, 'x-ghost-csrf': csrf },
        body: JSON.stringify({ enabled: true }),
        cookie,
      });
      assert(enabled.status === 200 && enabled.json.enabled === true, '开启失败');
      const read = await request('/api/system/devmode', { cookie });
      assert(read.json.enabled === true, '读取失败');
      await request('/api/system/devmode', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin, 'x-ghost-csrf': csrf },
        body: JSON.stringify({ enabled: false }),
        cookie,
      });
    });

    await test('admin: 数据导出 / 恢复', async () => {
      store.setConfig('ui.theme', 'before-restore');
      const exported = await request('/api/data/export', { cookie });
      assert(exported.status === 200, `导出失败：${exported.status}`);
      const payload = JSON.parse(exported.text);
      assert(payload.schema === 'ghost-store', '导出结构错误');
      store.setConfig('ui.theme', 'mutated');
      const restored = await request('/api/data/restore', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin, 'x-ghost-csrf': csrf },
        body: JSON.stringify({ data: payload }),
        cookie,
      });
      assert(restored.status === 200, `恢复失败：${restored.status} ${restored.text}`);
      assert(store.getConfig('ui.theme') === 'before-restore', '恢复后配置未回滚');
    });

    /* ------------------------------ market ------------------------------ */
    await test('market: 列表包含签名与下载地址', async () => {
      const response = await fetch(`${marketBase}/market/list`);
      assert(response.status === 200, `状态码 ${response.status}`);
      const data = await response.json();
      assert(Array.isArray(data.items) && data.items.length >= 1, '市场列表为空');
      const item = data.items.find((row) => row.id === 'ghost.example.lighting');
      assert(item, '未找到示例插件');
      assert(item.permissions.includes('device.control'), '权限字段缺失');
      assert(item.trust && item.signature && item.downloadUrl, '签名/信任/下载字段缺失');
    });

    await test('market: 下载 ZIP 并校验 manifest ECDSA 签名', async () => {
      const detailResponse = await fetch(`${marketBase}/market/plugin/ghost.example.lighting`);
      assert(detailResponse.status === 200, `详情状态码 ${detailResponse.status}`);
      const detail = await detailResponse.json();
      const keysResponse = await fetch(`${marketBase}/market/keys`);
      const keys = await keysResponse.json();
      assert(keys.publicKey.includes('BEGIN PUBLIC KEY'), '公钥格式错误');
      const download = await fetch(`${marketBase}${detail.downloadUrl}`);
      assert(download.status === 200, `下载状态码 ${download.status}`);
      assert((download.headers.get('content-type') ?? '').includes('application/zip'), '下载类型错误');
      const buffer = Buffer.from(await download.arrayBuffer());
      assert(buffer[0] === 0x50 && buffer[1] === 0x4b, '下载内容不是 ZIP');
      assert(sha256(buffer) === detail.packageSha256, '包 SHA-256 不一致');
      const entries = readZipEntries(buffer);
      const rawManifest = entries.get('manifest.json');
      assert(rawManifest, 'ZIP 内缺少 manifest.json');
      assert(sha256(rawManifest) === detail.manifestSha256, 'manifest SHA-256 不一致');
      const publicKey = createPublicKey(keys.publicKey);
      assert(
        verify('sha256', rawManifest, publicKey, Buffer.from(detail.signature, 'base64')),
        'manifest ECDSA 签名校验失败',
      );
    });

    await test('market: 撤销列表签名可校验', async () => {
      const response = await fetch(`${marketBase}/market/revocation`);
      assert(response.status === 200, `状态码 ${response.status}`);
      const data = await response.json();
      const keys = await (await fetch(`${marketBase}/market/keys`)).json();
      const payload = JSON.stringify({ revoked: data.payload, updatedAt: data.updatedAt });
      assert(
        verify('sha256', Buffer.from(payload), createPublicKey(keys.publicKey), Buffer.from(data.signature, 'base64')),
        '撤销列表签名校验失败',
      );
    });

    await test('market: 路径穿越与未知插件返回 404', async () => {
      const traversal = await fetch(`${marketBase}/market/download/..%2f..%2fetc/1.0.0`);
      assert(traversal.status === 404, `路径穿越未被拒绝：${traversal.status}`);
      const missing = await fetch(`${marketBase}/market/plugin/does.not.exist`);
      assert(missing.status === 404, `未知插件返回 ${missing.status}`);
    });

    /* ------------------------------ 限流（放最后） ------------------------------ */
    await test('admin: 连续 5 次密码错误后锁定 5 分钟', async () => {
      const wrong = `Basic ${Buffer.from('admin:definitely-wrong').toString('base64')}`;
      const statuses = [];
      for (let i = 0; i < 5; i += 1) {
        const response = await request('/api/config/get', { headers: { authorization: wrong } });
        statuses.push(response.status);
      }
      assert(statuses.slice(0, 4).every((status) => status === 401), `前四次状态码异常：${statuses.join(',')}`);
      assert(statuses[4] === 429, `第五次未锁定：${statuses.join(',')}`);
      const correctButLocked = await request('/api/config/get', { headers: { authorization: basic } });
      assert(correctButLocked.status === 429, `锁定期间正确密码仍可登录：${correctButLocked.status}`);
      assert(correctButLocked.json?.error?.code === 'LOCKED', '锁定错误码不正确');
    });

    /* ------------------------------ 汇总 ------------------------------ */
    console.log('\n----------------------------------------');
    console.log(`总计 ${passed + failed} 项：PASS ${passed} / FAIL ${failed}`);
    if (failed) {
      console.log('失败列表：');
      for (const item of results.filter((row) => !row.ok)) console.log(`  - ${item.name}: ${item.error.message}`);
    }
    console.log('----------------------------------------\n');
    process.exitCode = failed ? 1 : 0;
  } catch (error) {
    failed += 1;
    console.error('\n[selftest] 未捕获异常：', error);
    process.exitCode = 1;
  } finally {
    try {
      ws?.close();
    } catch {
      /* 忽略 */
    }
    await sleep(80);
    try {
      await adminServer?.close?.();
    } catch {
      /* 忽略 */
    }
    try {
      await marketServer?.close?.();
    } catch {
      /* 忽略 */
    }
    try {
      await bridgeServer?.close?.();
    } catch {
      /* 忽略 */
    }
    try {
      if (ttsProvider) await new Promise((resolvePromise) => ttsProvider.close(() => resolvePromise()));
    } catch {
      /* 忽略 */
    }
    try {
      store?.close();
    } catch {
      /* 忽略 */
    }
    await sleep(120);
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      /* 忽略 Windows 文件锁 */
    }
  }
}

main();
