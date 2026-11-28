/**
 * 插件市场服务（默认端口 8091）
 *
 * - 首次启动生成 ECDSA P-256 密钥对，私钥只留在 market/keys/；
 * - 扫描 market/packages/*.zip，读取 manifest.json，做 SHA-256 + ECDSA 签名；
 * - 撤销列表使用同一私钥签名；
 * - 仅暴露公钥与签名，下载路径只走内存索引，避免路径穿越。
 */
import { createServer } from 'node:http';
import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { deflateRawSync, inflateRawSync } from 'node:zlib';

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_MARKET_DIR = resolve(HERE, '..', 'market');
const KEY_ALGORITHM = 'ES256';
const MAX_ZIP_ENTRIES = 2000;

/* ------------------------------ ZIP 读写 ------------------------------ */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let value = i;
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[i] = value >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

const DOS_TIME = 0;
const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;

/** 用 Node 内置 zlib 生成标准 ZIP（deflate），避免引入依赖。 */
export function createZip(files) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name, 'utf8');
    const data = Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data, 'utf8');
    const compressed = deflateRawSync(data, { level: 9 });
    const checksum = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, name, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);

    offset += local.length + name.length + compressed.length;
  }
  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

/**
 * 读取 ZIP 条目（支持 store / deflate）。
 * only 可限制只解压指定条目，避免为大资源或压缩炸弹分配内存。
 */
export function readZipEntries(buffer, { only = null, maxEntryBytes = 64 * 1024 * 1024 } = {}) {
  const minEocd = 22;
  let eocdOffset = -1;
  const start = Math.max(0, buffer.length - 65557);
  for (let i = buffer.length - minEocd; i >= start; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error('ZIP 缺少中央目录');
  const count = buffer.readUInt16LE(eocdOffset + 10);
  if (count > MAX_ZIP_ENTRIES) throw new Error('ZIP 条目过多');
  const centralOffset = buffer.readUInt32LE(eocdOffset + 16);
  if (centralOffset >= buffer.length) throw new Error('ZIP 中央目录越界');

  const entries = new Map();
  let cursor = centralOffset;
  for (let index = 0; index < count; index += 1) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error('ZIP 中央目录损坏');
    }
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.toString('utf8', cursor + 46, cursor + 46 + nameLength);
    cursor += 46 + nameLength + extraLength + commentLength;
    if (only && !only.includes(name)) continue;
    if (compressedSize > maxEntryBytes || uncompressedSize > maxEntryBytes) {
      throw new Error(`ZIP 条目过大：${name}`);
    }
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error('ZIP 本地头损坏');
    }
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    if (dataStart + compressedSize > buffer.length) throw new Error('ZIP 数据越界');
    const packed = buffer.subarray(dataStart, dataStart + compressedSize);
    let data;
    if (method === 0) data = Buffer.from(packed);
    else if (method === 8) data = inflateRawSync(packed, { maxOutputLength: maxEntryBytes });
    else throw new Error(`不支持的 ZIP 压缩方式：${method}`);
    entries.set(name, data);
  }
  return entries;
}

/* ------------------------------ 示例包 ------------------------------ */

const SAMPLE_ID = 'ghost.example.lighting';
const SAMPLE_VERSION = '1.0.0';

const SAMPLE_MANIFEST = {
  id: SAMPLE_ID,
  name: '暖光氛围灯',
  version: SAMPLE_VERSION,
  description: '把客厅灯调成暖色，并按时间自动降低亮度。示例插件用于验证市场签名与安装流程。',
  author: 'Ghost Labs',
  license: 'MIT',
  trust: 'official',
  entry: 'index.js',
  minAppVersion: '0.1.0',
  permissions: ['device.read', 'device.control', 'sensor.read'],
  uiSchema: {
    type: 'page',
    title: '暖光氛围灯',
    children: [
      { type: 'text', text: '根据环境光自动调节客厅灯亮度。' },
      { type: 'card', title: '客厅主灯', children: [{ type: 'switch', label: '开关', bind: 'device://light_living_01/state' }] },
      { type: 'slider', label: '亮度', min: 0, max: 100, bind: 'device://light_living_01/value' },
      { type: 'chart', title: '照度趋势', source: 'history://sensor_living_01/illuminance?range=6h' },
    ],
  },
};

function ensureSamplePackage(packagesDir) {
  const target = join(packagesDir, `${SAMPLE_ID}-${SAMPLE_VERSION}.zip`);
  if (existsSync(target)) return target;
  const zip = createZip([
    { name: 'manifest.json', data: `${JSON.stringify(SAMPLE_MANIFEST, null, 2)}\n` },
    {
      name: 'index.js',
      data: [
        '// 示例插件入口：真实运行时由 WASM / 沙盒加载，这里只演示结构。',
        'export const manifest = { id: "ghost.example.lighting", version: "1.0.0" };',
        'export function onDeviceState(event, api) {',
        '  if (event.deviceId !== "light_living_01") return;',
        '  const want = event.value > 70 ? 70 : event.value;',
        '  if (want !== event.value) api.controlDevice("light_living_01", { state: "on", value: want });',
        '}',
        '',
      ].join('\n'),
    },
    {
      name: 'README.md',
      data: '# 暖光氛围灯\n\n示例插件，供幽灵管家插件市场联调使用。\n',
    },
  ]);
  writeFileSync(target, zip);
  return target;
}

/* ------------------------------ 密钥 ------------------------------ */

function ensureKeys(keysDir) {
  mkdirSync(keysDir, { recursive: true });
  const privatePath = join(keysDir, 'market-private.pem');
  const publicPath = join(keysDir, 'market-public.pem');
  const metaPath = join(keysDir, 'meta.json');
  let privatePem;
  let publicPem;
  let meta = null;
  if (existsSync(metaPath)) {
    try {
      meta = JSON.parse(readFileSync(metaPath, 'utf8'));
    } catch {
      meta = null;
    }
  }
  if (existsSync(privatePath)) {
    privatePem = readFileSync(privatePath, 'utf8');
  } else {
    const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    privatePem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' });
    publicPem = pair.publicKey.export({ type: 'spki', format: 'pem' });
    writeFileSync(privatePath, privatePem, { encoding: 'utf8', mode: 0o600 });
    writeFileSync(publicPath, publicPem, { encoding: 'utf8', mode: 0o644 });
  }
  const privateKey = createPrivateKey(privatePem);
  const publicKey = createPublicKey(privateKey);
  publicPem = publicKey.export({ type: 'spki', format: 'pem' });
  const keyId = `mk_${createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 16)}`;
  if (!meta || meta.keyId !== keyId || meta.algorithm !== KEY_ALGORITHM) {
    meta = { keyId, algorithm: KEY_ALGORITHM, createdAt: meta?.createdAt ?? new Date().toISOString() };
    writeFileSync(metaPath, `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
  }
  if (!existsSync(publicPath)) writeFileSync(publicPath, publicPem, { encoding: 'utf8', mode: 0o644 });
  return { privateKey, publicPem, keyId: meta.keyId, createdAt: meta.createdAt };
}

/* ------------------------------ 包索引 ------------------------------ */

const semverParts = (version) =>
  String(version)
    .split(/[.+-]/)
    .map((part) => Number.parseInt(part, 10))
    .map((n) => (Number.isFinite(n) ? n : 0));

function compareVersion(a, b) {
  const left = semverParts(a);
  const right = semverParts(b);
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return String(a).localeCompare(String(b));
}

function safeId(value) {
  const id = String(value ?? '');
  return /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(id) ? id : null;
}

function readManifestFromZip(buffer) {
  const entries = readZipEntries(buffer, {
    only: ['manifest.json', 'plugin.json'],
    maxEntryBytes: 1024 * 1024,
  });
  const raw = entries.get('manifest.json') ?? entries.get('plugin.json');
  if (!raw) throw new Error('包内缺少 manifest.json');
  if (raw.length > 512 * 1024) throw new Error('manifest 过大');
  let manifest;
  try {
    manifest = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new Error('manifest.json 不是合法 JSON');
  }
  const id = safeId(manifest.id);
  if (!id) throw new Error('manifest.id 不合法');
  const version = String(manifest.version ?? '').trim();
  if (!version || version.length > 64) throw new Error('manifest.version 不能为空且不超过 64 字符');
  if (!String(manifest.name ?? '').trim()) throw new Error('manifest.name 不能为空');
  return { manifest: { ...manifest, id }, raw };
}

export function scanPackages(packagesDir, keys, cacheFile) {
  let cache = {};
  if (cacheFile && existsSync(cacheFile)) {
    try {
      cache = JSON.parse(readFileSync(cacheFile, 'utf8'));
    } catch {
      cache = {};
    }
  }
  const packages = new Map(); // id -> Map(version -> item)
  if (!existsSync(packagesDir)) return { packages, cache };
  const files = readdirSync(packagesDir).filter((name) => name.toLowerCase().endsWith('.zip'));
  for (const file of files.sort()) {
    const fullPath = join(packagesDir, file);
    let buffer;
    try {
      buffer = readFileSync(fullPath);
      const stat = statSync(fullPath);
      const { manifest, raw } = readManifestFromZip(buffer);
      const packageSha256 = createHash('sha256').update(buffer).digest('hex');
      const manifestSha256 = createHash('sha256').update(raw).digest('hex');
      const cacheKey = `${manifest.id}@${manifest.version}`;
      const cached = cache[cacheKey];
      let signature;
      if (cached && cached.packageSha256 === packageSha256 && cached.manifestSha256 === manifestSha256 && cached.keyId === keys.keyId) {
        signature = cached.signature;
      } else {
        signature = sign('sha256', raw, keys.privateKey).toString('base64');
        cache[cacheKey] = {
          packageSha256,
          manifestSha256,
          signature,
          keyId: keys.keyId,
          signedAt: new Date().toISOString(),
        };
      }
      const item = {
        id: manifest.id,
        version: String(manifest.version),
        name: String(manifest.name),
        description: String(manifest.description ?? ''),
        author: String(manifest.author ?? '未知作者'),
        permissions: Array.isArray(manifest.permissions) ? manifest.permissions.map(String) : [],
        trust: String(manifest.trust ?? 'community'),
        manifest,
        manifestSha256,
        packageSha256,
        signature,
        keyId: keys.keyId,
        size: stat.size,
        file: fullPath,
        fileName: file,
        updatedAt: new Date(stat.mtimeMs).toISOString(),
      };
      if (!packages.has(item.id)) packages.set(item.id, new Map());
      packages.get(item.id).set(item.version, item);
    } catch (error) {
      console.warn(`[market] 跳过 ${file}：${error.message}`);
    }
  }
  if (cacheFile) {
    mkdirSync(dirname(cacheFile), { recursive: true });
    writeFileSync(cacheFile, `${JSON.stringify(cache, null, 2)}\n`, 'utf8');
  }
  return { packages, cache };
}

function listItems(packages) {
  const items = [];
  for (const versions of packages.values()) {
    const all = [...versions.values()].sort((a, b) => compareVersion(b.version, a.version));
    if (!all.length) continue;
    const latest = all[0];
    items.push({
      id: latest.id,
      name: latest.name,
      version: latest.version,
      description: latest.description,
      author: latest.author,
      permissions: latest.permissions,
      trust: latest.trust,
      size: latest.size,
      sha256: latest.manifestSha256,
      packageSha256: latest.packageSha256,
      signature: latest.signature,
      keyId: latest.keyId,
      updatedAt: latest.updatedAt,
      versions: all.map((item) => item.version),
      downloadUrl: `/market/download/${encodeURIComponent(latest.id)}/${encodeURIComponent(latest.version)}`,
    });
  }
  items.sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh-CN'));
  return items;
}

/* ------------------------------ 撤销列表 ------------------------------ */

function ensureRevocations(marketDir) {
  const file = join(marketDir, 'revocations.json');
  if (existsSync(file)) {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'));
      if (Array.isArray(parsed.revoked)) return { ...parsed, file };
    } catch {
      /* 重建 */
    }
  }
  const payload = {
    revoked: [
      {
        id: 'ghost.example.legacy',
        version: '0.8.0',
        reason: '示例：旧版本存在权限越界，已停止分发',
        revokedAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    updatedAt: new Date().toISOString(),
  };
  writeFileSync(file, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return { ...payload, file };
}

/* ------------------------------ HTTP ------------------------------ */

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
  const marketDir = resolve(options.marketDir ?? process.env.MARKET_DIR ?? DEFAULT_MARKET_DIR);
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
    http.listen(port, '0.0.0.0');
  });

  console.log(`[market] http://0.0.0.0:${port}/market/list（keyId ${keys.keyId}）`);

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

export default { startMarket, createZip, readZipEntries, scanPackages, DEFAULT_MARKET_DIR };
