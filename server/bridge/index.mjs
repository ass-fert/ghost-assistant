/**
 * WebSocket 桥实例。
 *
 * createBridge() 返回一个自包含对象：设备缓存、连接集合、RPC 等待表都在实例上，
 * 因此可以并存多个桥（测试/多租户），admin 通过实例调用而不是模块级函数。
 */
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import { DEFAULT_CATALOG, isHighRisk } from '../devices/index.mjs';
import { createSession } from './session.mjs';
import { consumePairingCode, verifyDeviceToken } from './pairing.mjs';

const ROOM_NAMES = { living_room: '客厅', bedroom: '卧室', entry: '玄关' };
const RPC_TIMEOUT_MS = 8000;

const isOpen = (socket) => socket && socket.readyState === socket.OPEN;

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

function verifyBridgeToken(bridge, token) {
  if (!token) return null;
  // 主令牌（运维/后台）与一机一令牌并存：老安装不需要立刻迁移。
  if (token === bridge.token) return { master: true, id: 'master', name: '主令牌' };
  if (!bridge.store) return null;
  try {
    return verifyDeviceToken(bridge.store, token);
  } catch {
    return null;
  }
}

function isAuthorized(bridge, req, url) {
  const token = url.searchParams.get('token');
  if (token && verifyBridgeToken(bridge, token)) return true;
  const auth = req.headers.authorization ?? '';
  const expected = `Basic ${Buffer.from(`ghost:${bridge.token}`).toString('base64')}`;
  return auth === expected;
}

function readJsonBody(req, limit = 8 * 1024) {
  return new Promise((resolvePromise, rejectPromise) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        rejectPromise(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolvePromise(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch {
        rejectPromise(new Error('请求体不是合法 JSON'));
      }
    });
    req.on('error', rejectPromise);
  });
}

/**
 * 配对接口：唯一不需要令牌的写接口，凭 6 位配对码换设备令牌。
 * 限流放在内存里（单进程）：同一 IP 每分钟最多 10 次尝试。
 */
function handlePair(bridge, req, res) {
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: '只支持 POST' } });
    return;
  }
  const ip = req.socket.remoteAddress ?? '';
  const now = Date.now();
  const bucket = bridge.pairAttempts?.get(ip) ?? { count: 0, resetAt: now + 60_000 };
  if (now > bucket.resetAt) {
    bucket.count = 0;
    bucket.resetAt = now + 60_000;
  }
  bucket.count += 1;
  bridge.pairAttempts?.set(ip, bucket);
  if (bucket.count > 10) {
    sendJson(res, 429, { error: { code: 'RATE_LIMITED', message: '配对尝试过于频繁，请稍后再试' } });
    return;
  }
  readJsonBody(req)
    .then((body) => {
      const result = consumePairingCode({
        store: bridge.store,
        code: body?.code,
        name: body?.name,
        now,
        ip,
      });
      if (!result) {
        sendJson(res, 400, { error: { code: 'PAIR_INVALID', message: '配对码无效或已过期' } });
        return;
      }
      bridge.log(`device paired: ${result.device.name} (${result.device.id})`);
      sendJson(res, 200, {
        ok: true,
        device: { id: result.device.id, name: result.device.name },
        token: result.token,
      });
    })
    .catch((error) => sendJson(res, 400, { error: { code: 'BAD_REQUEST', message: error.message } }));
}

function createHttpHandler(bridge) {
  return (req, res) => {
    let url;
    try {
      url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    } catch {
      sendJson(res, 400, { error: { code: 'BAD_URL', message: '请求地址不合法' } });
      return;
    }
    if (url.pathname === '/api/pair') {
      handlePair(bridge, req, res);
      return;
    }
    if (!isAuthorized(bridge, req, url)) {
      sendJson(res, 401, { error: { code: 'UNAUTHORIZED', message: '未授权' } });
      return;
    }
    if (url.pathname === '/api/health') {
      sendJson(res, 200, {
        ok: true,
        clients: bridge.getClientCount(),
        devices: bridge.devices.size,
        uptime: bridge.startedAt ? Date.now() - bridge.startedAt : 0,
      });
      return;
    }
    if (url.pathname === '/api/device/list') {
      sendJson(
        res,
        200,
        [...bridge.devices.values()].map((device) => ({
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

export function createBridge({
  port = 8899,
  host = '0.0.0.0',
  token = '',
  store = null,
  agent = null,
  logger = console,
} = {}) {
  if (!token) throw new Error('createBridge 必须显式提供 token（由配置层注入）');
  const bridge = {
    port: Number(port),
    host: String(host ?? '0.0.0.0'),
    token: String(token),
    store,
    agent,
    devices: new Map(),
    sessions: new Set(),
    rpcPending: new Map(),
    pluginPending: new Map(),
    http: null,
    wss: null,
    startedAt: 0,
    closing: false,
    seq: 0,
    rpcSeq: 0,
    /** 配对接口的 IP 限流桶（单进程内存即可）。 */
    pairAttempts: new Map(),
  };

  bridge.log = (...args) => logger.log('[bridge]', ...args);
  bridge.nextId = (prefix) => `${prefix}${++bridge.seq}`;

  for (const item of DEFAULT_CATALOG) {
    bridge.devices.set(item.deviceId, {
      ...item,
      online: true,
      extra: { name: item.name, riskLevel: isHighRisk(item) ? 'high' : 'low' },
    });
  }

  /** 当前是否有平板端在线。 */
  bridge.isClientOnline = () => {
    for (const session of bridge.sessions) if (isOpen(session.socket)) return true;
    return false;
  };

  bridge.getClientCount = () => bridge.sessions.size;

  bridge.getDevices = () => [...bridge.devices.values()];

  bridge.getRuntimeInfo = () => ({
    port: bridge.port,
    tokenConfigured: Boolean(bridge.token),
    clients: bridge.getClientCount(),
    devices: bridge.devices.size,
    startedAt: bridge.startedAt,
    agent: bridge.agent ? { llmEnabled: bridge.agent.llmEnabled } : null,
  });

  /**
   * 向平板端发送一条管理端 RPC，等待 admin_response。
   * 没有客户端在线时以 503 语义拒绝。
   */
  bridge.sendRpc = (method, params = {}, { timeoutMs = RPC_TIMEOUT_MS } = {}) => {
    // 多平板时没有设备身份可区分，退而求其次选「最近接入」的会话，
    // 至少不会永远落到最早连接、可能已经闲置的那一台。
    const session = [...bridge.sessions].reverse().find((item) => isOpen(item.socket));
    if (!session) {
      const error = new Error('平板端未连接，无法执行该操作');
      error.code = 'NO_CLIENT';
      error.status = 503;
      return Promise.reject(error);
    }
    const reqId = `rpc_${Date.now().toString(36)}_${++bridge.rpcSeq}`;
    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        bridge.rpcPending.delete(reqId);
        const error = new Error(`平板端响应超时（${method}）`);
        error.code = 'RPC_TIMEOUT';
        error.status = 504;
        rejectPromise(error);
      }, Math.max(500, Number(timeoutMs) || RPC_TIMEOUT_MS));
      bridge.rpcPending.set(reqId, {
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
        bridge.rpcPending.delete(reqId);
        rejectPromise(error);
      }
    });
  };

  bridge.start = async () => {
    if (bridge.http) return { port: bridge.port, http: bridge.http, wss: bridge.wss };
    bridge.startedAt = Date.now();

    const http = createServer(createHttpHandler(bridge));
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
      const device = verifyBridgeToken(bridge, requestToken);
      if (url.pathname !== '/ws' || !device) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        ws.ghostDevice = device;
        wss.emit('connection', ws, req);
      });
    });

    wss.on('connection', (socket) => {
      const device = socket.ghostDevice;
      const label = device && !device.master ? `（${device.name}）` : '';
      bridge.log(`client connected (${bridge.sessions.size + 1})${label}`);
      createSession(bridge, socket);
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
      http.listen(bridge.port, bridge.host);
    });

    bridge.http = http;
    bridge.wss = wss;
    bridge.log(`ws://${bridge.host}:${bridge.port}/ws`);
    bridge.log(`http://${bridge.host}:${bridge.port}/api/health`);
    return { port: bridge.port, http, wss };
  };

  bridge.close = async () => {
    if (bridge.closing) return;
    bridge.closing = true;

    for (const session of bridge.sessions) {
      for (const timer of session.timers) clearTimeout(timer);
      try {
        session.socket.close(1001, 'server shutdown');
      } catch {
        /* 忽略 */
      }
    }
    bridge.sessions.clear();

    for (const pending of bridge.rpcPending.values()) {
      clearTimeout(pending.timer);
      pending.reject(Object.assign(new Error('服务关闭'), { code: 'NO_CLIENT', status: 503 }));
    }
    bridge.rpcPending.clear();

    for (const pending of bridge.pluginPending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('服务关闭'));
    }
    bridge.pluginPending.clear();

    const wss = bridge.wss;
    const http = bridge.http;
    bridge.wss = null;
    bridge.http = null;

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
    bridge.closing = false;
  };

  return bridge;
}

/** 设备配对：后台签发配对码、列出与撤销设备；传输层细节留在 pairing.mjs。 */
export {
  createPairingCode,
  readPairingCode,
  listPairedDevices,
  publicDevices,
  revokePairedDevice,
  PAIR_CODE_TTL_MS,
  MAX_PAIRED_DEVICES,
} from './pairing.mjs';
