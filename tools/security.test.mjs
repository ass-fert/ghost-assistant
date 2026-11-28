/**
 * 插件验签与代码覆盖的安全回归测试。
 *
 * 这些用例保护的是产品底线：
 *   - 签名无效必须硬失败，不能被降级成 self_signed；
 *   - 已签名插件必须覆盖包内全部文件，否则签名不覆盖代码；
 *   - 仓库内置的示例插件必须真的通过校验（防止文档/资产漂移）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateKeyPairSync } from 'node:crypto';
import {
  assertManifestCoverage,
  canonicalize,
  evaluateTrust,
  readZip,
  sha256Hex,
  stripSignature,
  verifyFileDigests,
} from '../web/src/core/plugins/index.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const encoder = new TextEncoder();

const BASE_MANIFEST = {
  id: 'test.plugin',
  name: '测试插件',
  version: '1.0.0',
  apiVersion: 1,
  type: 'ui_page',
  entry: { ui: 'ui/page.json', wasm: 'plugin.wasm' },
  permissions: [],
  keyId: 'test-key',
};

async function createKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const pem = publicKey.export({ type: 'spki', format: 'pem' });
  const key = await crypto.subtle.importKey(
    'pkcs8',
    privateKey.export({ type: 'pkcs8', format: 'der' }),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
  return { pem, key };
}

async function signManifest(manifest, { bad = false } = {}) {
  const { pem, key } = await createKeyPair();
  const data = encoder.encode(canonicalize(stripSignature(manifest)));
  const signature = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, data));
  if (bad) signature[signature.length - 1] ^= 0xff;
  return {
    pem,
    manifest: { ...manifest, signature: Buffer.from(signature).toString('base64') },
  };
}

test('有效自签名 => self_signed 且 verified', async () => {
  const { pem, manifest } = await signManifest(BASE_MANIFEST);
  const trust = await evaluateTrust(manifest, { 'test-key': { pem, official: false } });
  assert.equal(trust.trust, 'self_signed');
  assert.equal(trust.verified, true);
});

test('有效官方签名 => official', async () => {
  const { pem, manifest } = await signManifest(BASE_MANIFEST);
  const trust = await evaluateTrust(manifest, { 'test-key': { pem, official: true } });
  assert.equal(trust.trust, 'official');
  assert.equal(trust.verified, true);
});

test('签名无效 => 硬失败为 unsigned，不能降级为 self_signed', async () => {
  const { pem, manifest } = await signManifest(BASE_MANIFEST, { bad: true });
  const trust = await evaluateTrust(manifest, { 'test-key': { pem, official: true } });
  assert.equal(trust.trust, 'unsigned');
  assert.equal(trust.verified, false);
  assert.match(trust.reason, /签名校验失败/);
});

test('未导入的密钥在非开发者模式 => unsigned', async () => {
  const { manifest } = await signManifest(BASE_MANIFEST);
  const trust = await evaluateTrust(manifest, {});
  assert.equal(trust.trust, 'unsigned');
  assert.equal(trust.verified, false);
});

test('未导入的密钥在开发者模式 => self_signed 但 verified=false', async () => {
  const { manifest } = await signManifest(BASE_MANIFEST);
  const trust = await evaluateTrust(manifest, {}, { devmode: true });
  assert.equal(trust.trust, 'self_signed');
  assert.equal(trust.verified, false);
});

test('已签名插件必须覆盖包内全部文件', async () => {
  const entries = new Map([
    ['manifest.json', Buffer.from('{}')],
    ['ui/page.json', Buffer.from('{}')],
    ['plugin.wasm', Buffer.from('wasm')],
  ]);
  const manifest = {
    files: {
      'ui/page.json': await sha256Hex(entries.get('ui/page.json')),
      'plugin.wasm': await sha256Hex(entries.get('plugin.wasm')),
    },
  };
  assert.doesNotThrow(() => assertManifestCoverage(manifest, entries));

  delete manifest.files['plugin.wasm'];
  assert.throws(() => assertManifestCoverage(manifest, entries), /未覆盖 plugin\.wasm/);
});

test('缺少 files 摘要的已签名插件必须拒绝', () => {
  const entries = new Map([
    ['manifest.json', Buffer.from('{}')],
    ['plugin.wasm', Buffer.from('wasm')],
  ]);
  assert.throws(() => assertManifestCoverage({}, entries), /manifest\.files/);
});

test('文件摘要不一致必须被检测', async () => {
  const manifest = { files: { 'plugin.wasm': '0'.repeat(64) } };
  const entries = new Map([['plugin.wasm', Buffer.from('tampered')]]);
  const result = await verifyFileDigests(manifest, entries);
  assert.equal(result.ok, false);
  assert.match(result.reason, /文件校验失败/);
});

test('仓库内置示例插件通过验签、覆盖与摘要校验', async () => {
  const zipBytes = readFileSync(resolve(ROOT, 'web/plugins/demo-night.zip'));
  const buffer = zipBytes.buffer.slice(zipBytes.byteOffset, zipBytes.byteOffset + zipBytes.byteLength);
  const entries = await readZip(buffer);
  const manifest = JSON.parse(new TextDecoder().decode(entries.get('manifest.json')));
  const demoKey = JSON.parse(readFileSync(resolve(ROOT, 'web/plugins/demo-key.json'), 'utf8'));

  const trust = await evaluateTrust(manifest, {
    [demoKey.keyId]: { pem: demoKey.pem, official: true },
  });
  assert.equal(trust.trust, 'official', `示例插件验签失败：${trust.reason}`);
  assert.equal(trust.verified, true);

  assert.doesNotThrow(() => assertManifestCoverage(manifest, entries));
  const digest = await verifyFileDigests(manifest, entries);
  assert.equal(digest.ok, true, digest.reason);
});
