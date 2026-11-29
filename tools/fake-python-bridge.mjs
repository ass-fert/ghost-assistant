/**
 * 测试夹具：扮演 Java 侧 `PythonBridgeServer` 的最小回环服务。
 *
 * 只实现线协议与状态机（starting → running → stopped），不做任何业务判断；
 * `tools/python-bridge.test.mjs` 用它验证 JS 客户端，`tools/android-boot.test.mjs`
 * 用它验证「设备入口 + 进程内 AstrBot」的装配。
 */
import { createServer } from 'node:net';

/**
 * @param {object} [options]
 * @param {string} [options.token] 与客户端共享的 token
 * @param {number} [options.readyAfterPolls] 第几次 status 轮询后从 starting 变 running
 * @returns {Promise<{port: number, state: object, calls: object[], close: () => Promise<void>}>}
 */
export function startFakePythonBridge({ token = 'a'.repeat(32), readyAfterPolls = 2 } = {}) {
  const state = { status: 'stopped', pid: 4242, startedAt: null, readyAt: null, lastError: '', polls: 0 };
  const calls = [];
  const logs = [];

  const server = createServer((socket) => {
    let buffer = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => {
      buffer += chunk;
      const end = buffer.indexOf('\n');
      if (end < 0) return;
      let request;
      try {
        request = JSON.parse(buffer.slice(0, end));
      } catch (error) {
        socket.end(`${JSON.stringify({ ok: false, error: error.message, code: 'BRIDGE_BAD_REQUEST' })}\n`);
        return;
      }
      calls.push(request);
      const reply = (body) => socket.end(`${JSON.stringify(body)}\n`);

      if (request.v !== 1) return reply({ ok: false, error: '协议版本不匹配', code: 'BRIDGE_BAD_VERSION' });
      if (request.token !== token) return reply({ ok: false, error: 'token 不匹配', code: 'BRIDGE_UNAUTHORIZED' });

      const params = request.params ?? {};
      switch (request.op) {
        case 'start':
          state.status = 'starting';
          state.startedAt = Date.now();
          logs.push({ ts: 1, level: 'info', message: `启动进程内 AstrBot（rootDir=${params.rootDir ?? ''}）` });
          return reply({ ok: true, data: { ...state } });
        case 'status':
          state.polls += 1;
          if (state.status === 'starting' && state.polls >= readyAfterPolls) {
            state.status = 'running';
            state.readyAt = Date.now();
            logs.push({ ts: 2, level: 'info', message: '进程内 AstrBot 已就绪' });
          }
          return reply({ ok: true, data: { ...state } });
        case 'logs':
          return reply({ ok: true, data: logs });
        case 'chat':
          logs.push({ ts: Date.now(), level: 'info', message: `对话：${params.text}` });
          return reply({
            ok: true,
            data: { text: `桥回复：${params.text}`, sessionId: params.sessionId ?? 'ghost-main' },
          });
        case 'stop':
          state.status = 'stopped';
          state.pid = null;
          return reply({ ok: true, data: { ...state } });
        default:
          return reply({ ok: false, error: `未知操作：${request.op}`, code: 'BRIDGE_BAD_OP' });
      }
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        state,
        calls,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

export default startFakePythonBridge;
