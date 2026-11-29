/**
 * 静态服务器回归测试（M0）：畸形 URL 不再打挂进程，路径穿越用 path.relative 判定。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { get } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createStaticServer, resolveStaticPath } from '../server/serve.mjs';

function request(port, path) {
  return new Promise((resolvePromise, rejectPromise) => {
    const req = get({ host: '127.0.0.1', port, path }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolvePromise({ status: res.statusCode, body }));
    });
    req.on('error', rejectPromise);
    req.setTimeout(3000, () => req.destroy(new Error('请求超时')));
  });
}

test('resolveStaticPath 拒绝畸形百分号编码', () => {
  assert.throws(() => resolveStaticPath('web', '/%E0%A4%A'), (error) => error.status === 400);
  assert.throws(() => resolveStaticPath('web', '/%'), (error) => error.status === 400);
});

test('resolveStaticPath 拒绝路径穿越与 Windows 分隔符', () => {
  // 字面量 /../ 会被 URL 解析器规范化，真正危险的是编码后的点段与反斜杠
  for (const path of ['/..%2fpackage.json', '/%2e%2e%2fpackage.json', '/..%5cpackage.json', '/C:/Windows']) {
    assert.throws(
      () => resolveStaticPath('web', path),
      (error) => error.status === 403,
      `${path} 应被拒绝`,
    );
  }
});

test('resolveStaticPath 把目录内路径解析为根目录下的绝对路径', () => {
  const target = resolveStaticPath('web', '/src/main.js?x=1');
  assert.equal(target.pathname, '/src/main.js');
  assert.ok(target.filePath.endsWith(join('web', 'src', 'main.js')), target.filePath);
  assert.equal(resolveStaticPath('web', '/').pathname, '/index.html');
});

test('静态服务器对畸形 URL 返回 400 且进程继续服务', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ghost-static-'));
  await writeFile(join(dir, 'index.html'), '<h1>幽灵</h1>');

  const app = createStaticServer({ root: dir, logger: { log() {} } });
  try {
    const address = await app.listen(0, '127.0.0.1');
    const port = address.port;

    const bad = await request(port, '/%E0%A4%A');
    assert.equal(bad.status, 400, '畸形编码不应打挂进程');

    const ok = await request(port, '/');
    assert.equal(ok.status, 200);
    assert.match(ok.body, /幽灵/);

    const missing = await request(port, '/nope.txt');
    assert.equal(missing.status, 404);

    const traversal = await request(port, '/..%5cindex.html');
    assert.equal(traversal.status, 403);
  } finally {
    await app.close();
  }
});
