/**
 * AstrBot android_bridge
 *
 * 实现《API 规范》第四章 WebSocket 事件：
 * 上行 wake_up / asr_result / device_state / risk_confirm / live2d_tap / alert / admin_response / plugin_*
 * 下行 tts_speak / live2d_motion / live2d_param / device_control / dialog_state / admin_request / tool_call
 *
 * 同一进程内 admin.mjs 通过 sendRpc() 复用这里的 WS 连接集合，把管理端请求转发给平板端。
 */
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';
import { openStore } from './store.mjs';
import { Agent, DEFAULT_CATALOG, splitSentences } from './agent.mjs';

const ROOM_NAMES = { living_room: '客厅', bedroom: '卧室', entry: '玄关' };
const DEFAULT_TOKEN = 'ghost-demo';
const RPC_TIMEOUT_MS = 8000;
const RISK_TIMEOUT_MS = 12000;

/** 设备缓存：由平板端 device_state 上行同步。 */
const devices = new Map();
for (const item of DEFAULT_CATALOG) {
  devices.set(item.deviceId, {
    ...item,
    online: true,
    extra: { name: item.name, riskLevel: item.deviceId.includes('lock') ? 'high' : 'low' },
  });
}

const sessions = new Set();
const rpcPending = new Map();
const pluginPending = new Map();
let seq = 0;
let rpcSeq = 0;

const nextId = (prefix) => `${prefix}${++seq}`;

const runtime = {
  http: null,
  wss: null,
  store: null,
  agent: null,
  token: DEFAULT_TOKEN,
  port: 0,
  startedAt: 0,
  ownedStore: false,
  closing: false,
};

const log = (...args) => console.log('[bridge]', ...args);

const isOpen = (socket) => socket && socket.readyState === socket.OPEN;

/** 当前是否有平板端在线。 */
export function isClientOnline() {
  for (const session of sessions) if (isOpen(session.socket)) return true;
  return false;
}

export function getClientCount() {
  return sessions.size;
}

export function getDevices() {
  return [...devices.values()];
}

export function getRuntimeInfo() {
  return {
    port: runtime.port,
    token: runtime.token,
    clients: getClientCount(),
    devices: devices.size,
    startedAt: runtime.startedAt,
    agent: runtime.agent ? { llmEnabled: runtime.agent.llmEnabled } : null,
  };
}

/**
 * 向平板端发送一条管理端 RPC，等待 admin_response。
 * 没有客户端在线时以 503 语义拒绝。
 */
export function sendRpc(method, params = {}, { timeoutMs = RPC_TIMEOUT_MS } = {}) {
  const session = [...sessions].find((item) => isOpen(item.socket));
  if (!session) {
    const error = new Error('平板端未连接，无法执行该操作');
    error.code = 'NO_CLIENT';
    error.status = 503;
    return Promise.reject(error);
  }
  const reqId = `rpc_${Date.now().toString(36)}_${++rpcSeq}`;
  return new Promise((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => {
      rpcPending.delete(reqId);
      const error = new Error(`平板端响应超时（${method}）`);
      error.code = 'RPC_TIMEOUT';
      error.status = 504;
      rejectPromise(error);
    }, Math.max(500, Number(timeoutMs) || RPC_TIMEOUT_MS));
    rpcPending.set(reqId, {
      resolve: resolvePromise,
      reject: rejectPromise,
      timer,
      method,
      socket: session.socket,
    });
    try {
      session.socket.send(JSON.stringify({ type: 'admin_request', reqId, method, params }));
    } catch (error) {
      clearTimeout(timer);
      rpcPending.delete(reqId);
      rejectPromise(error);
    }
  });
}

function rejectPendingForSocket(socket, reason) {
  for (const [reqId, pending] of rpcPending) {
    if (pending.socket !== socket) continue;
    clearTimeout(pending.timer);
    rpcPending.delete(reqId);
    const error = new Error(reason);
    error.code = 'NO_CLIENT';
    error.status = 503;
    pending.reject(error);
  }
  for (const [toolCallId, pending] of pluginPending) {
    if (pending.socket !== socket) continue;
    clearTimeout(pending.timer);
    pluginPending.delete(toolCallId);
    pending.reject(new Error(reason));
  }
}

/* ------------------------------ 会话 ------------------------------ */

function createSession(socket) {
  const session = {
    socket,
    pendingRisk: new Map(),
    riskNotices: new Map(),
    timers: new Set(),
  };

  const send = (payload) => {
    if (isOpen(socket)) socket.send(JSON.stringify(payload));
  };

  const later = (fn, ms) => {
    const timer = setTimeout(() => {
      session.timers.delete(timer);
      fn();
    }, ms);
    session.timers.add(timer);
  };

  const speak = (text, emotion = 'neutral', meta = null) => {
    const motionId = emotion === 'happy' ? 'nod' : emotion === 'worried' ? 'tilt' : emotion === 'alert' ? 'surprise' : 'idle';
    send({ type: 'live2d_motion', motionId });
    let delay = 0;
    const streamId = nextId('s');
    for (const line of splitSentences(text)) {
      later(() => send({ type: 'tts_speak', text: line, streamId, emotion, ...(meta ? { meta } : {}) }), delay);
      delay += 380;
    }
  };

  const control = (deviceId, cmd, { awaitRisk = false } = {}) => {
    const toolCallId = nextId('t');
    const device = devices.get(deviceId);
    send({ type: 'device_control', toolCallId, deviceId, cmd });
    if (device?.extra?.riskLevel === 'high') {
      // 记录一次待确认，用于用户取消时给出反馈。
      const noticeTimer = setTimeout(() => {
        session.riskNotices.delete(toolCallId);
        session.timers.delete(noticeTimer);
      }, 60000);
      session.timers.add(noticeTimer);
      session.riskNotices.set(toolCallId, { deviceId, cmd });
    }
    if (!awaitRisk) return Promise.resolve(true);
    return new Promise((resolvePromise) => {
      const timer = setTimeout(() => {
        session.pendingRisk.delete(toolCallId);
        session.timers.delete(timer);
        resolvePromise(false);
      }, RISK_TIMEOUT_MS);
      session.timers.add(timer);
      session.pendingRisk.set(toolCallId, (accept) => {
        clearTimeout(timer);
        session.timers.delete(timer);
        session.pendingRisk.delete(toolCallId);
        resolvePromise(accept);
      });
    });
  };

  const invokePlugin = ({ pluginId, tool, args = {} }) => {
    const toolCallId = nextId('pt');
    send({ type: 'tool_call', toolCallId, name: 'plugin_tool', pluginId, tool, args });
    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        pluginPending.delete(toolCallId);
        rejectPromise(new Error('插件工具调用超时'));
      }, 5000);
      pluginPending.set(toolCallId, {
        socket,
        resolve: resolvePromise,
        reject: rejectPromise,
        timer,
        pluginId,
        tool,
      });
    });
  };

  /** 交给 Agent 的上下文。 */
  const ctx = {
    source: 'client',
    send,
    speak,
    control,
    listDevices: () => [...devices.values()],
    rpc: (method, params, timeoutMs) => sendRpc(method, params, { timeoutMs }),
    invokePlugin,
  };

  send({ type: 'dialog_state', state: 'IDLE' });
  const hour = new Date().getHours();
  const greeting = hour < 11 ? '早上好呀。' : hour < 18 ? '下午好呀。' : '晚上好呀。';
  later(() => {
    speak(`${greeting}我在这儿。`, 'happy', { greeting: true });
    try {
      runtime.store?.addChat({
        role: 'assistant',
        text: `${greeting}我在这儿。`,
        meta: { source: 'greeting' },
      });
    } catch {
      /* 日志失败不影响连接 */
    }
  }, 700);

  socket.on('message', async (raw) => {
    let message;
    try {
      message = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (!message || typeof message.type !== 'string') return;

    if (message.type === 'ping') {
      send({ type: 'pong', ts: Date.now() });
      return;
    }

    if (message.type === 'device_state') {
      if (!message.deviceId) return;
      const previous = devices.get(message.deviceId) ?? {};
      const entity = {
        ...previous,
        ...message,
        online: message.online !== false,
        extra: {
          name: message.extra?.name ?? previous.extra?.name ?? previous.name ?? message.deviceId,
          riskLevel:
            message.extra?.riskLevel ??
            previous.extra?.riskLevel ??
            (String(message.deviceId).includes('lock') ? 'high' : 'low'),
        },
      };
      devices.set(message.deviceId, entity);
      try {
        runtime.store?.upsertDevice(message.deviceId, entity);
      } catch (error) {
        log('设备镜像写入失败', error.message);
      }
      return;
    }

    if (message.type === 'risk_confirm') {
      const accepted = Boolean(message.accept);
      const waiter = session.pendingRisk.get(message.toolCallId);
      if (waiter) waiter(accepted);
      if (!accepted) {
        session.riskNotices.delete(message.toolCallId);
        speak('好的，那我先不动它。', 'neutral');
      }
      return;
    }

    if (message.type === 'live2d_tap') {
      later(() => speak('嗯？我在听。', 'happy'), 220);
      return;
    }

    if (message.type === 'wake_up') {
      send({ type: 'dialog_state', state: 'LISTENING' });
      return;
    }

    if (message.type === 'asr_result') {
      const text = String(message.text ?? '').trim();
      if (!text || message.isFinal === false) return;
      send({ type: 'dialog_state', state: 'THINKING' });
      later(() => {
        Promise.resolve(runtime.agent?.handleUtterance(text, ctx)).catch((error) => {
          log('Agent 处理失败', error.message);
          send({ type: 'dialog_state', state: 'IDLE' });
          speak('我刚刚走神了，你再说一次好吗？', 'worried');
        });
      }, 420);
      return;
    }

    if (message.type === 'admin_response') {
      const pending = rpcPending.get(message.reqId);
      if (!pending) return;
      clearTimeout(pending.timer);
      rpcPending.delete(message.reqId);
      if (message.ok) {
        pending.resolve(message.data ?? null);
      } else {
        const error = new Error(message.error?.message ?? message.error ?? '平板端处理失败');
        error.code = 'CLIENT_ERROR';
        error.status = 502;
        pending.reject(error);
      }
      return;
    }

    if (message.type === 'plugin_result') {
      const pending = pluginPending.get(message.toolCallId);
      if (!pending) return;
      clearTimeout(pending.timer);
      pluginPending.delete(message.toolCallId);
      if (message.ok === false) pending.reject(new Error(message.error?.message ?? message.error ?? '插件执行失败'));
      else pending.resolve(message.data ?? message.result ?? null);
      return;
    }

    if (message.type.startsWith('plugin_')) {
      handlePluginUpstream(session, message);
      return;
    }

    if (message.type === 'alert') {
      send({ type: 'dialog_state', state: 'THINKING' });
      Promise.resolve(runtime.agent?.handleAlert(ctx, message))
        .catch((error) => log('告警处理失败', error.message))
        .finally(() => send({ type: 'dialog_state', state: 'IDLE' }));
      return;
    }

    if (message.type === 'pong') return;
  });

  socket.on('close', () => {
    for (const timer of session.timers) clearTimeout(timer);
    session.timers.clear();
    session.pendingRisk.clear();
    session.riskNotices.clear();
    sessions.delete(session);
    rejectPendingForSocket(socket, '平板端已断开');
    log(`client left (${sessions.size})`);
  });

  socket.on('error', (error) => log('客户端连接错误', error.message));

  sessions.add(session);
  return session;
}

function handlePluginUpstream(session, message) {
  const data = message.data ?? message;
  const plugins = Array.isArray(data)
    ? data
    : Array.isArray(data?.plugins)
      ? data.plugins
      : data?.plugin
        ? [data.plugin]
        : message.plugin
          ? [message.plugin]
          : null;
  if (plugins) {
    for (const plugin of plugins) {
      if (!plugin || !(plugin.id || plugin.pluginId)) continue;
      try {
        runtime.store?.upsertPlugin(plugin.id ?? plugin.pluginId, plugin);
      } catch (error) {
        log('插件镜像写入失败', error.message);
      }
    }
  }
  try {
    runtime.store?.addAudit({
      tool: message.type,
      args: { pluginId: message.pluginId ?? data?.id ?? null },
      result: { ok: true, received: true },
      source: 'client',
      durationMs: 0,
    });
  } catch {
    /* 忽略审计失败 */
  }
  session.send({ type: 'ack', of: message.type, ts: Date.now() });
}

/* ------------------------------ HTTP ------------------------------ */

function isAuthorized(req, url) {
  const token = url.searchParams.get('token');
  if (token && token === runtime.token) return true;
  const auth = req.headers.authorization ?? '';
  const expected = `Basic ${Buffer.from(`ghost:${runtime.token}`).toString('base64')}`;
  return auth === expected;
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(text);
}

function createHttpHandler() {
  return (req, res) => {
    let url;
    try {
      url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    } catch {
      sendJson(res, 400, { error: { code: 'BAD_URL', message: '请求地址不合法' } });
      return;
    }
    if (!isAuthorized(req, url)) {
      sendJson(res, 401, { error: { code: 'UNAUTHORIZED', message: '未授权' } });
      return;
    }
    if (url.pathname === '/api/health') {
      sendJson(res, 200, {
        ok: true,
        clients: getClientCount(),
        devices: devices.size,
        uptime: runtime.startedAt ? Date.now() - runtime.startedAt : 0,
      });
      return;
    }
    if (url.pathname === '/api/device/list') {
      sendJson(
        res,
        200,
        [...devices.values()].map((device) => ({
          deviceId: device.deviceId,
          name: device.extra?.name ?? device.name ?? device.deviceId,
          room: ROOM_NAMES[device.room] ?? device.room ?? '',
          deviceType: device.deviceType,
          state: device.state,
          value: device.value,
          online: device.online ?? true,
        })),
      );
      return;
    }
    sendJson(res, 404, { error: { code: 'NOT_FOUND', message: '接口不存在' } });
  };
}

/* ------------------------------ 启动 / 关闭 ------------------------------ */

/**
 * 启动 WebSocket 桥与最小 HTTP 接口。
 * @param {object} options { port, token, store, agent }
 */
export async function startBridge(options = {}) {
  if (runtime.http) return { port: runtime.port, http: runtime.http, wss: runtime.wss };
  const port = Number(options.port ?? process.env.BRIDGE_PORT ?? process.env.PORT ?? 8899);
  const token = String(options.token ?? process.env.TOKEN ?? DEFAULT_TOKEN);
  const store = options.store ?? (await openStore());
  const agent = options.agent ?? new Agent({ store });

  runtime.store = store;
  runtime.agent = agent;
  runtime.token = token;
  runtime.port = port;
  runtime.startedAt = Date.now();
  runtime.ownedStore = !options.store;

  if (!devices.size) {
    for (const item of DEFAULT_CATALOG) {
      devices.set(item.deviceId, {
        ...item,
        online: true,
        extra: { name: item.name, riskLevel: item.deviceId.includes('lock') ? 'high' : 'low' },
      });
    }
  }

  const http = createServer(createHttpHandler());
  const wss = new WebSocketServer({ noServer: true });

  http.on('upgrade', (req, socket, head) => {
    let url;
    try {
      url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    } catch {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return;
    }
    const requestToken = url.searchParams.get('token');
    if (url.pathname !== '/ws' || requestToken !== token) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  wss.on('connection', (socket) => {
    log(`client connected (${sessions.size + 1})`);
    createSession(socket);
  });

  await new Promise((resolvePromise, rejectPromise) => {
    const onError = (error) => {
      http.removeListener('listening', onListening);
      rejectPromise(error);
    };
    const onListening = () => {
      http.removeListener('error', onError);
      resolvePromise();
    };
    http.once('error', onError);
    http.once('listening', onListening);
    http.listen(port, '0.0.0.0');
  });

  runtime.http = http;
  runtime.wss = wss;
  log(`ws://0.0.0.0:${port}/ws?token=${token}`);
  log(`http://0.0.0.0:${port}/api/health?token=${token}`);
  return { port, http, wss };
}

export async function closeBridge() {
  if (runtime.closing) return;
  runtime.closing = true;
  for (const session of sessions) {
    for (const timer of session.timers) clearTimeout(timer);
    try {
      session.socket.close(1001, 'server shutdown');
    } catch {
      /* 忽略 */
    }
  }
  sessions.clear();
  for (const pending of rpcPending.values()) {
    clearTimeout(pending.timer);
    pending.reject(Object.assign(new Error('服务关闭'), { code: 'NO_CLIENT', status: 503 }));
  }
  rpcPending.clear();
  for (const pending of pluginPending.values()) {
    clearTimeout(pending.timer);
    pending.reject(new Error('服务关闭'));
  }
  pluginPending.clear();

  const wss = runtime.wss;
  const http = runtime.http;
  runtime.wss = null;
  runtime.http = null;
  if (wss) {
    await new Promise((resolvePromise) => {
      wss.close(() => resolvePromise());
      setTimeout(resolvePromise, 500).unref?.();
    });
  }
  if (http) {
    await new Promise((resolvePromise) => {
      http.close(() => resolvePromise());
      setTimeout(resolvePromise, 500).unref?.();
    });
  }
  const ownedStore = runtime.ownedStore;
  const store = runtime.store;
  runtime.store = null;
  runtime.agent = null;
  runtime.closing = false;
  if (ownedStore) {
    try {
      store?.close();
    } catch {
      /* 忽略 */
    }
  }
}

/* ------------------------------ 直接运行 ------------------------------ */

const isMain = (() => {
  try {
    return Boolean(process.argv[1]) && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
  } catch {
    return false;
  }
})();

if (isMain) {
  startBridge()
    .then(() => {
      console.log('[bridge] 按 Ctrl+C 结束');
    })
    .catch((error) => {
      console.error('[bridge] 启动失败', error);
      process.exitCode = 1;
    });
  const shutdown = () => {
    closeBridge()
      .catch(() => {})
      .finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
