/**
 * 插件市场服务（默认端口 8091）。
 *
 * - 首次启动生成 ECDSA P-256 密钥对，私钥只留在 market/keys/；
 * - 扫描 market/packages/*.zip，读取 manifest.json，做 SHA-256 + ECDSA 签名；
 * - 撤销列表使用同一私钥签名；
 * - 仅暴露公钥与签名，下载路径只走内存索引，避免路径穿越。
 */
import { createServer } from 'node:http';
import { createReadStream, mkdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sign } from 'node:crypto';
import { KEY_ALGORITHM, ensureKeys, ensureRevocations } from './keys.mjs';
import {
  compareVersion,
  ensureSamplePackage,
  listItems,
  safeId,
  scanPackages,
} from './catalog.mjs';

export { createZip, readZipEntries } from './zip.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_MARKET_DIR = resolve(HERE, '..', '..', 'market');

function sendJson(res, status, body, extraHeaders = {}) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'access-control-allow-origin': '*',
    ...extraHeaders,
  });
  res.end(text);
}

const fail = (res, status, code, message) => sendJson(res, status, { error: { code, message } });

/**
 * 启动市场服务。
 * @param {object} options { port, marketDir, store }
 */
export async function startMarket(options = {}) {
  const marketDir = resolve(options.marketDir ?? DEFAULT_MARKET_DIR);
  const packagesDir = join(marketDir, 'packages');
  const keysDir = join(marketDir, 'keys');
  const indexDir = join(marketDir, 'index');
  mkdirSync(packagesDir, { recursive: true });
  mkdirSync(keysDir, { recursive: true });
  mkdirSync(indexDir, { recursive: true });

  const keys = ensureKeys(keysDir);
  ensureSamplePackage(packagesDir);
  const { packages } = scanPackages(packagesDir, keys, join(indexDir, 'signatures.json'));
  const revocationData = ensureRevocations(marketDir);

  const revocationPayload = JSON.stringify({
    revoked: revocationData.revoked,
    updatedAt: revocationData.updatedAt,
  });
  const revocationSignature = sign('sha256', Buffer.from(revocationPayload, 'utf8'), keys.privateKey).toString('base64');

  const port = Number(options.port ?? process.env.MARKET_PORT ?? 8091);
  const host = String(options.host ?? '0.0.0.0');
  const store = options.store ?? null;
  const startedAt = Date.now();

  const http = createServer((req, res) => {
    let url;
    try {
      url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    } catch {
      fail(res, 400, 'BAD_URL', '请求地址不合法');
      return;
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET, OPTIONS',
        'access-control-allow-headers': 'content-type',
        'access-control-max-age': '86400',
      });
      res.end();
      return;
    }
    if (req.method !== 'GET') {
      fail(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET');
      return;
    }

    try {
      if (url.pathname === '/market/health') {
        sendJson(res, 200, {
          ok: true,
          plugins: listItems(packages).length,
          keyId: keys.keyId,
          uptime: Date.now() - startedAt,
        });
        return;
      }
      if (url.pathname === '/market/list') {
        sendJson(res, 200, {
          ok: true,
          keyId: keys.keyId,
          updatedAt: new Date().toISOString(),
          items: listItems(packages),
        });
        return;
      }
      if (url.pathname === '/market/keys') {
        sendJson(res, 200, {
          ok: true,
          keyId: keys.keyId,
          algorithm: KEY_ALGORITHM,
          publicKey: keys.publicPem,
          createdAt: keys.createdAt,
        });
        return;
      }
      if (url.pathname === '/market/revocation') {
        sendJson(res, 200, {
          ok: true,
          algorithm: KEY_ALGORITHM,
          keyId: keys.keyId,
          payload: revocationData.revoked,
          updatedAt: revocationData.updatedAt,
          signature: revocationSignature,
        });
        return;
      }
      const pluginMatch = /^\/market\/plugin\/([^/]+)$/.exec(url.pathname);
      if (pluginMatch) {
        const id = safeId(decodeURIComponent(pluginMatch[1]));
        const versions = id ? packages.get(id) : null;
        if (!versions || !versions.size) {
          fail(res, 404, 'PLUGIN_NOT_FOUND', '插件不存在');
          return;
        }
        const requested = url.searchParams.get('version');
        const item = requested ? versions.get(requested) : [...versions.values()].sort((a, b) => compareVersion(b.version, a.version))[0];
        if (!item) {
          fail(res, 404, 'VERSION_NOT_FOUND', '插件版本不存在');
          return;
        }
        sendJson(res, 200, {
          ok: true,
          id: item.id,
          name: item.name,
          version: item.version,
          description: item.description,
          author: item.author,
          permissions: item.permissions,
          trust: item.trust,
          manifest: item.manifest,
          manifestSha256: item.manifestSha256,
          packageSha256: item.packageSha256,
          signature: item.signature,
          keyId: item.keyId,
          updatedAt: item.updatedAt,
          downloadUrl: `/market/download/${encodeURIComponent(item.id)}/${encodeURIComponent(item.version)}`,
        });
        return;
      }
      const downloadMatch = /^\/market\/download\/([^/]+)\/([^/]+)$/.exec(url.pathname);
      if (downloadMatch) {
        const id = safeId(decodeURIComponent(downloadMatch[1]));
        const version = decodeURIComponent(downloadMatch[2]);
        const versions = id ? packages.get(id) : null;
        const item = versions?.get(version);
        if (!item) {
          fail(res, 404, 'PACKAGE_NOT_FOUND', '安装包不存在');
          return;
        }
        const stat = statSync(item.file);
        const safeVersion = String(item.version).replace(/[^0-9A-Za-z._+-]/g, '_');
        res.writeHead(200, {
          'content-type': 'application/zip',
          'content-length': stat.size,
          'content-disposition': `attachment; filename="${item.id}-${safeVersion}.zip"`,
          'x-checksum-sha256': item.packageSha256,
          'cache-control': 'public, max-age=300',
          'x-content-type-options': 'nosniff',
          'access-control-allow-origin': '*',
        });
        createReadStream(item.file).pipe(res);
        try {
          store?.addAudit?.({
            tool: 'market.download',
            args: { id: item.id, version: item.version },
            result: { ok: true, size: stat.size },
            source: 'market',
            durationMs: 0,
          });
        } catch {
          /* 审计失败不影响下载 */
        }
        return;
      }
      fail(res, 404, 'NOT_FOUND', '接口不存在');
    } catch (error) {
      console.error('[market] 请求处理失败', error);
      fail(res, 500, 'INTERNAL_ERROR', '市场服务内部错误');
    }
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
    http.listen(port, host);
  });

  console.log(`[market] http://${host}:${port}/market/list（keyId ${keys.keyId}）`);

  return {
    port,
    http,
    keys: { keyId: keys.keyId, publicKey: keys.publicPem, algorithm: KEY_ALGORITHM },
    packages,
    list: () => listItems(packages),
    close: async () => {
      await new Promise((resolvePromise) => {
        http.close(() => resolvePromise());
        setTimeout(resolvePromise, 500).unref?.();
      });
    },
  };
}

export default { startMarket };
