/**
 * 生成示例插件：
 *  1) 用 wabt 把 plugin.wat 编译成 plugin.wasm（导出一个返回固定 JSON 的工具）
 *  2) 生成演示用 ECDSA P-256 密钥，对 manifest 签名
 *  3) 打 zip 到 web/plugins/demo-night.zip
 *  4) 写出公钥，供客户端内置为「官方演示密钥」
 *
 * 这是开发工具，演示私钥仅用于本地联调，不得用于生产。
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { generateKeyPairSync, sign, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import wabtInit from 'wabt';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const OUT_PLUGIN = `${ROOT}web/plugins`;
mkdirSync(OUT_PLUGIN, { recursive: true });

/* ---------- 1. WAT -> WASM ---------- */
const wabt = await wabtInit();
const wat = readFileSync(new URL('./sample/plugin.wat', import.meta.url), 'utf8');
const parsed = wabt.parseWat('plugin.wat', wat);
const { buffer: wasm } = parsed.toBinary({});

/* ---------- 2. 密钥 ---------- */
const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const publicPem = publicKey.export({ type: 'spki', format: 'pem' });
const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' });
writeFileSync(new URL('./demo-private.pem', import.meta.url), privatePem);
writeFileSync(`${OUT_PLUGIN}/demo-public.pem`, publicPem);

/* ---------- 3. 页面与文件摘要 ---------- */
const ui = {
  type: 'page',
  schemaVersion: 1,
  title: '夜晚助眠',
  children: [
    { type: 'text', title: '23:00 自动调暗', content: '床头灯从 23:00 起用 20 分钟缓慢熄灭，空调维持 26°C。' },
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
const uiJson = JSON.stringify(ui, null, 2);
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const files = {
  'ui/page.json': sha256(Buffer.from(uiJson)),
  'plugin.wasm': sha256(Buffer.from(wasm)),
};

/* ---------- 4. manifest ---------- */
const manifest = {
  id: 'demo.night',
  name: '夜晚助眠',
  version: '1.0.0',
  apiVersion: 1,
  type: 'ui_page',
  description: '示例插件：床头灯渐暗 + 室温曲线 + 一个 WASM 工具；同时演示下载面板',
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
  files,
  keyId: 'demo-official',
};

const stable = (value) => {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stable(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
};

const signature = sign('sha256', Buffer.from(stable(manifest)), {
  key: privatePem,
  dsaEncoding: 'ieee-p1363',
}).toString('base64');
manifest.signature = signature;

/* ---------- 5. ZIP ---------- */
const crcTable = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (data) => {
  let crc = 0xffffffff;
  for (const byte of data) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
};

function zip(files) {
  const encoder = new TextEncoder();
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const [name, value] of Object.entries(files)) {
    const nameBytes = encoder.encode(name);
    const data = typeof value === 'string' ? encoder.encode(value) : new Uint8Array(value);
    const crc = crc32(data);
    const local = new Uint8Array(30 + nameBytes.length + data.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(data, 30 + nameBytes.length);

    const entry = new Uint8Array(46 + nameBytes.length);
    const ev = new DataView(entry.buffer);
    ev.setUint32(0, 0x02014b50, true);
    ev.setUint16(4, 20, true);
    ev.setUint16(6, 20, true);
    ev.setUint32(16, crc, true);
    ev.setUint32(20, data.length, true);
    ev.setUint32(24, data.length, true);
    ev.setUint16(28, nameBytes.length, true);
    ev.setUint32(42, offset, true);
    entry.set(nameBytes, 46);

    chunks.push(local);
    central.push(entry);
    offset += local.length;
  }
  const centralSize = central.reduce((sum, e) => sum + e.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, central.length, true);
  ev.setUint16(10, central.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + centralSize + 22);
  let pos = 0;
  for (const chunk of [...chunks, ...central, eocd]) { out.set(chunk, pos); pos += chunk.length; }
  return out;
}

const zipBytes = zip({
  'manifest.json': JSON.stringify(manifest, null, 2),
  'ui/page.json': uiJson,
  'plugin.wasm': wasm,
});
writeFileSync(`${OUT_PLUGIN}/demo-night.zip`, zipBytes);

writeFileSync(`${OUT_PLUGIN}/demo-key.json`, JSON.stringify({
  keyId: manifest.keyId,
  name: '官方演示密钥',
  official: true,
  pem: publicPem,
  sha256: createHash('sha256').update(zipBytes).digest('hex'),
}, null, 2));

console.log('zip bytes', zipBytes.length);
console.log('manifest sha256', createHash('sha256').update(stable(manifest)).digest('hex'));
console.log('demo key written to web/plugins/demo-key.json');
