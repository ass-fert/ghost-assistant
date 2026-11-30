/**
 * 极简静态服务器：为平板端 UI 提供本地资源。
 * 仅用于开发与局域网演示，生产部署可放入 Nginx 或 Android WebView assets。
 *
 * 结构：
 *   - `resolveStaticPath()` 纯函数：请求路径 → 磁盘路径，畸形 URL / 路径穿越都在这里被拒绝；
 *   - `createStaticServer()` 只负责 HTTP 语义，不读环境变量，便于单测直接调用；
 *   - 直接 `node server/serve.mjs web` 时才是 CLI（读 PORT / argv 并监听）。
 */
import { createReadStream, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, isAbsolute, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.moc3': 'application/octet-stream',
  '.wasm': 'application/wasm',
};

/** 拒绝请求：只带状态码与原因，由调用方决定响应体。 */
class StaticError extends Error {
  constructor(status, reason) {
    super(reason);
    this.status = status;
  }
}

/**
 * 把 URL 的 pathname 解析为根目录内的绝对路径。
 * @param {string} root 静态根目录
 * @param {string} requestUrl 原始 `req.url`
 * @returns {{ pathname: string, filePath: string }}
 */
export function resolveStaticPath(root, requestUrl) {
  const rootDir = resolve(root);
  let url;
  try {
    url = new URL(requestUrl ?? '/', 'http://localhost');
  } catch {
    throw new StaticError(400, '请求地址不合法');
  }

  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    // 形如 /%E0%A4%A 的畸形转义：以前会在这里抛异常并打挂整个进程
    throw new StaticError(400, '请求地址不是合法的 URI 编码');
  }
  if (pathname === '/') pathname = '/index.html';
  if (pathname.includes('\0')) throw new StaticError(400, '请求地址包含非法字符');
  // Windows 下反斜杠与盘符同样是分隔符/绝对路径，必须先拒绝再拼接
  if (pathname.includes('\\') || pathname.includes(':')) {
    throw new StaticError(403, '路径不在静态目录内');
  }

  const filePath = resolve(rootDir, `.${pathname}`);
  const rel = relative(rootDir, filePath);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    throw new StaticError(403, '路径不在静态目录内');
  }
  return { pathname, filePath };
}

/**
 * 创建静态服务器（不监听）。
 *
 * `transformHtml` 是给桌面壳用的唯一挂钩：桌面端需要在页面脚本执行前注入
 * 「本机服务地址 + 令牌」，又不想改前端代码或把令牌塞进 URL。默认不注入，
 * `npm run web` 的行为完全不变。
 *
 * @param {{
 *   root?: string,
 *   logger?: Pick<Console,'log'|'error'>,
 *   transformHtml?: ((input: { pathname: string, html: string }) => string|Buffer)|null,
 * }} [options]
 */
export function createStaticServer({ root = 'web', logger = console, transformHtml = null } = {}) {
  const rootDir = resolve(root);

  const server = createServer((req, res) => {
    let target;
    try {
      target = resolveStaticPath(rootDir, req.url);
    } catch (error) {
      const status = error instanceof StaticError ? error.status : 500;
      res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' }).end(error.message ?? '请求失败');
      return;
    }

    let stat;
    try {
      stat = statSync(target.filePath);
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('not found');
      return;
    }
    if (stat.isDirectory()) {
      res.writeHead(302, { location: `${target.pathname.replace(/\/$/, '')}/index.html` }).end();
      return;
    }

    if (transformHtml && target.pathname.toLowerCase().endsWith('.html')) {
      let body;
      try {
        const html = readFileSync(target.filePath, 'utf8');
        body = Buffer.from(String(transformHtml({ pathname: target.pathname, html })), 'utf8');
      } catch (error) {
        logger.error?.(`[web] 页面处理失败 ${target.pathname}：${error.message}`);
        res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' }).end('页面处理失败');
        return;
      }
      res.writeHead(200, {
        'content-type': MIME['.html'],
        'content-length': body.length,
        'cache-control': 'no-store',
      });
      res.end(body);
      return;
    }

    res.writeHead(200, {
      'content-type': MIME[extname(target.filePath).toLowerCase()] ?? 'application/octet-stream',
      'content-length': stat.size,
      'cache-control': target.pathname.startsWith('/live2d/') ? 'public, max-age=86400' : 'no-cache',
    });
    const stream = createReadStream(target.filePath);
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  });

  server.on('clientError', (error, socket) => {
    // 畸形请求行不应影响其它连接
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
  });

  return {
    root: rootDir,
    server,
    listen(port, host = '0.0.0.0') {
      return new Promise((resolvePromise, rejectPromise) => {
        const onError = (error) => {
          server.removeListener('listening', onListening);
          rejectPromise(error);
        };
        const onListening = () => {
          server.removeListener('error', onError);
          resolvePromise(server.address());
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(port, host, () => logger.log(`[web] http://${host}:${port} -> ${rootDir}`));
      });
    },
    close() {
      return new Promise((resolvePromise) => {
        server.close(() => resolvePromise());
        // 先放掉空闲的 keep-alive 连接，再给在途请求一点点时间；静态资源都很小，
        // 250ms 足够，避免桌面退出时被浏览器/WebView 的空闲连接拖到 keep-alive 超时。
        server.closeIdleConnections?.();
        const timer = setTimeout(() => server.closeAllConnections?.(), 250);
        timer.unref?.();
      });
    },
  };
}

const isMain = Boolean(process.argv[1]) && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isMain) {
  const root = resolve(process.argv[2] ?? 'web');
  const port = Number(process.env.PORT ?? 8099);
  await createStaticServer({ root }).listen(port);
}
