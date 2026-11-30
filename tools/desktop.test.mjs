/**
 * 桌面入口（server/desktop.mjs）回归测试：
 * 单进程同时提供界面与 WS/后台，且 HTML 注入了本机连接（不把令牌拼进 URL）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { buildBootstrapScript, injectBootstrap } from '../server/desktop.mjs';
import { builtinWsUrl, createDesktopPlatform } from '../web/src/platform/desktop.js';

const ROOT = resolve(import.meta.dirname, '..');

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

function get(url, timeoutMs = 5000) {
  return new Promise((resolvePromise, rejectPromise) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('请求超时')), timeoutMs);
    fetch(url, { signal: controller.signal })
      .then(async (response) => {
        const body = await response.text();
        clearTimeout(timer);
        resolvePromise({ status: response.status, body });
      })
      .catch((error) => {
        clearTimeout(timer);
        rejectPromise(error);
      });
  });
}

test('buildBootstrapScript 输出可直接执行的内联脚本并转义危险字符', () => {
  const script = buildBootstrapScript({ wsUrl: 'ws://127.0.0.1:8899/ws', token: 'a</script><b>' });
  assert.match(script, /^<script /);
  assert.match(script, /<\/script>$/);
  assert.ok(!script.includes('</script><b>'), '令牌里的闭合标签必须被转义');
  assert.match(script, /ghost\.settings\.v1/);
  assert.match(script, /serverMode="builtin"/);
  assert.match(script, /delete cur\.wsUrl/);
});

test('桌面平台把注入的地址与令牌暴露为「内置服务」', () => {
  const platform = createDesktopPlatform({ wsUrl: 'ws://127.0.0.1:8899/ws', token: 'a b/c' });
  assert.equal(platform.kind, 'desktop');
  assert.equal(platform.isNative, false);
  assert.equal(platform.builtinServer.available(), true);
  assert.equal(platform.defaultWsUrl(), 'ws://127.0.0.1:8899/ws');
  assert.equal(platform.builtinServer.url(), 'ws://127.0.0.1:8899/ws?token=a+b%2Fc');
  // 浏览器能力原样继承：桌面没有原生 TTS / 模型导入
  assert.equal(platform.tts, null);
  assert.equal(platform.modelImport.supported, false);

  const bare = createDesktopPlatform({});
  assert.equal(bare.kind, 'desktop');
  assert.equal(bare.builtinServer.available(), false);
  assert.equal(bare.builtinServer.url(), '');
  assert.equal(builtinWsUrl({ wsUrl: '', token: 'x' }), '');
});

test('injectBootstrap 插在 head 之后，没有 head 时退化为前置', () => {
  assert.equal(
    injectBootstrap('<html><head><title>x</title></head></html>', '<script>1</script>'),
    '<html><head><script>1</script><title>x</title></head></html>',
  );
  assert.equal(injectBootstrap('<p>hi</p>', '<script>1</script>'), '<script>1</script><p>hi</p>');
});

test('桌面入口单进程起界面与后台，退出码为 0', { timeout: 60000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ghost-desktop-'));
  const ports = {
    bridge: await freePort(),
    admin: await freePort(),
    market: await freePort(),
    web: await freePort(),
  };
  const token = 'test-token-0123456789';
  const password = 'test-password-0123';
  const env = {
    ...process.env,
    GHOST_ENV: 'production',
    TOKEN: token,
    ADMIN_PASSWORD: password,
    GHOST_DATA_DIR: join(dir, 'data'),
    ASTRBOT_HOME: join(dir, 'astrbot'),
    ASTRBOT_ENABLED: '0',
    BIND_HOST: '127.0.0.1',
    BRIDGE_PORT: String(ports.bridge),
    ADMIN_PORT: String(ports.admin),
    MARKET_PORT: String(ports.market),
    WEB_PORT: String(ports.web),
  };

  const child = spawn(process.execPath, [join(ROOT, 'server', 'desktop.mjs')], {
    cwd: ROOT,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });

  const exited = new Promise((resolvePromise) => child.once('exit', (code) => resolvePromise(code)));

  try {
    const deadline = Date.now() + 30000;
    while (!stdout.includes('[desktop] READY') && Date.now() < deadline && child.exitCode === null) {
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 100));
    }
    assert.match(stdout, /\[desktop\] READY/, `桌面入口未就绪\nstdout:\n${stdout}\nstderr:\n${stderr}`);

    const page = await get(`http://127.0.0.1:${ports.web}/`);
    assert.equal(page.status, 200);
    assert.match(page.body, /ghost-desktop-boot/);
    assert.ok(page.body.includes(`ws://127.0.0.1:${ports.bridge}/ws`), '注入的 ws 地址应与实际端口一致');
    assert.ok(page.body.includes(token.slice(-12)), '注入的令牌应与启动参数一致');

    // 前端脚本真的要能解析这段注入：取出脚本体交给 Function 语法检查
    const match = /<script id="ghost-desktop-boot"[^>]*>([\s\S]*?)<\/script>/.exec(page.body);
    assert.ok(match, '页面里应有注入脚本');
    assert.doesNotThrow(() => new Function(match[1]), '注入脚本必须是合法 JS');

    const health = await get(`http://127.0.0.1:${ports.admin}/health`);
    assert.equal(health.status, 200);

    child.stdin.write('quit\n');
    assert.equal(await exited, 0, `桌面入口应以 0 退出\nstderr:\n${stderr}`);
  } finally {
    if (child.exitCode === null) child.kill('SIGKILL');
    await rm(dir, { recursive: true, force: true });
  }
});
