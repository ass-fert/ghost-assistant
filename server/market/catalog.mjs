/** 市场包索引：示例包、manifest 读取、SHA-256 + ECDSA 签名、列表聚合。 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { createHash, sign } from 'node:crypto';
import { createZip, readZipEntries } from './zip.mjs';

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

export function ensureSamplePackage(packagesDir) {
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

const semverParts = (version) =>
  String(version)
    .split(/[.+-]/)
    .map((part) => Number.parseInt(part, 10))
    .map((n) => (Number.isFinite(n) ? n : 0));

export function compareVersion(a, b) {
  const left = semverParts(a);
  const right = semverParts(b);
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return String(a).localeCompare(String(b));
}

export function safeId(value) {
  const id = String(value ?? '');
  return /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(id) ? id : null;
}

export function readManifestFromZip(buffer) {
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

export function listItems(packages) {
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
