#!/usr/bin/env node
/**
 * 重新生成内置示例插件 `web/plugins/demo-night.zip`。
 *
 * 为什么需要脚本：示例包带官方演示签名，manifest 增加 `ui.panel` 后必须重新签名；
 * 私钥是仓库内的演示密钥（tools/wasm/demo-private.pem），与 web/plugins/demo-public.pem 配对。
 *
 * 用法：node tools/make-demo-plugin.mjs [--key tools/wasm/demo-private.pem]
 */
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createZip, readZipEntries } from '../server/market/index.mjs';
import { canonicalize, stripSignature } from '../web/src/core/plugins/index.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_KEY = resolve(ROOT, 'tools/wasm/demo-private.pem');
const OUTPUT = resolve(ROOT, 'web/plugins/demo-night.zip');
const PUBLIC_KEY = resolve(ROOT, 'web/plugins/demo-public.pem');

const keyArgIndex = process.argv.indexOf('--key');
const keyPath = keyArgIndex > 0 ? resolve(process.argv[keyArgIndex + 1]) : DEFAULT_KEY;

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const utf8 = (text) => new TextEncoder().encode(text);

function readExistingWasm() {
  const zip = readFileSync(OUTPUT);
  const entries = readZipEntries(zip);
  const wasm = entries.get('plugin.wasm');
  if (!wasm) throw new Error('现有示例包缺少 plugin.wasm，无法复用');
  return wasm;
}

const PAGE = {
  type: 'page',
  schemaVersion: 1,
  title: '夜晚助眠',
  children: [
    {
      type: 'text',
      title: '23:00 自动调暗',
      content: '床头灯从 23:00 起用 20 分钟缓慢熄灭，空调保持 26°C。',
    },
    {
      type: 'card',
      title: '床头灯',
      children: [
        { type: 'switch', title: '电源', bind: 'state://light_bed_01/state', action: 'device://light_bed_01/power' },
        { type: 'slider', title: '亮度', min: 0, max: 100, bind: 'state://light_bed_01/value', action: 'device://light_bed_01/brightness' },
      ],
    },
    { type: 'chart', title: '过去 24 小时室温', mode: 'line', queryKey: 'history://sensor_living_01?field=temp&range=24h&agg=avg' },
    { type: 'button', title: '切换客厅主灯', action: 'device://light_living_01/power' },
  ],
};

function main() {
  const privatePem = readFileSync(keyPath, 'utf8');
  const wasm = readExistingWasm();
  const pageBytes = utf8(JSON.stringify(PAGE, null, 2));

  const manifest = {
    id: 'demo.night',
    name: '夜晚助眠',
    version: '1.0.0',
    apiVersion: 1,
    type: 'ui_page',
    description: '示例插件：床头灯渐暗 + 室温曲线 + 一个 WASM 工具；同时演示下载面板。',
    permissions: ['device:control:*', 'device:state:*', 'storage:read', 'storage:write', 'ui:panel'],
    entry: { ui: 'ui/page.json', wasm: 'plugin.wasm' },
    ui: { panel: { title: '助眠', icon: '🌙', order: 20 } },
    tools: [
      {
        name: 'answer',
        description: '示例工具，返回固定的演示结果',
        parameters: { type: 'object', properties: {} },
        riskLevel: 'low',
      },
    ],
    files: {
      'ui/page.json': sha256(pageBytes),
      'plugin.wasm': sha256(wasm),
    },
    keyId: 'demo-official',
  };

  const signature = sign('sha256', Buffer.from(canonicalize(stripSignature(manifest))), {
    key: createPrivateKey(privatePem),
    dsaEncoding: 'ieee-p1363',
  });
  manifest.signature = signature.toString('base64');

  const zip = createZip([
    { name: 'manifest.json', data: JSON.stringify(manifest, null, 2) },
    { name: 'ui/page.json', data: pageBytes },
    { name: 'plugin.wasm', data: wasm },
  ]);
  writeFileSync(OUTPUT, zip);

  const derived = createPublicKey(createPrivateKey(privatePem)).export({ type: 'spki', format: 'pem' });
  const expected = readFileSync(PUBLIC_KEY, 'utf8');
  const normalized = (value) => value.replace(/\s+/g, '');
  if (normalized(derived) !== normalized(expected)) {
    throw new Error('私钥与 web/plugins/demo-public.pem 不匹配，示例包会验签失败');
  }

  console.log(`[demo] 已写入 ${OUTPUT}（${zip.length} 字节）`);
  console.log(`[demo] keyId=${manifest.keyId} ui.panel=${JSON.stringify(manifest.ui.panel)}`);
}

main();
