/** Android wheel 构建工具的单测：命名/元数据/zip 均为纯逻辑，不需要 cargo。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { platformTag, wheelTag, wheelFilename, buildRecord, buildMetadata, buildWheelMetadata } from './android-wheel/wheel.mjs';
import { pyo3Config, pyo3Env } from './android-wheel/pyo3.mjs';
import { rustTargetOf, RUST_TARGETS } from './android-wheel/cargo.mjs';
import { createZip, crc32 } from './android-wheel/zip.mjs';
import { collectTree, packWheel } from './android-wheel/index.mjs';
import { androidEnv, ABI_TRIPLE } from './android-wheel/android.mjs';

const tempDirs = [];
function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'ghost-wheel-'));
  tempDirs.push(dir);
  return dir;
}
process.on('exit', () => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

/** 读 EOCD 里的条目数，验证我们写的 zip 结构自洽。 */
function zipEntryCount(file) {
  const data = readFileSync(file);
  const eocd = data.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(eocd >= 0, 'EOCD 不存在');
  return data.readUInt16LE(eocd + 10);
}

test('平台标签：Chaquopy 的 android_{api}_{abi} 规则', () => {
  assert.equal(platformTag('arm64-v8a', 30), 'android_30_arm64_v8a');
  assert.equal(platformTag('x86_64'), 'android_30_x86_64');
  assert.throws(() => platformTag('mips'), /未知 ABI/);
});

test('wheel 标签与文件名：名字归一化、ABI 后缀正确', () => {
  assert.equal(wheelTag({ abi: 'x86_64' }), 'cp312-cp312-android_30_x86_64');
  assert.equal(
    wheelFilename({ name: 'pydantic-core', version: '2.41.5', abi: 'arm64-v8a' }),
    'pydantic_core-2.41.5-cp312-cp312-android_30_arm64_v8a.whl',
  );
});

test('元数据：WHEEL/METADATA/RECORD 结构符合 PEP 427', () => {
  const wheel = buildWheelMetadata(['cp312-cp312-android_30_x86_64']);
  assert.match(wheel, /^Wheel-Version: 1\.0/m);
  assert.match(wheel, /^Root-Is-Purelib: false/m);
  assert.match(wheel, /^Tag: cp312-cp312-android_30_x86_64/m);

  const metadata = buildMetadata({ name: 'pydantic-core', version: '2.41.5' });
  assert.match(metadata, /^Name: pydantic-core/m);
  assert.match(metadata, /^Version: 2\.41\.5/m);

  const record = buildRecord([{ path: 'a/b.so', sha256: 'abc', size: 12 }]);
  assert.equal(record, 'a/b.so,sha256=abc,12\n');
});

test('PyO3 配置：非 abi3 也可生成，缺配置文件直接拒绝', () => {
  const config = pyo3Config({ version: '3.12' });
  assert.match(config, /^implementation=CPython/m);
  assert.match(config, /^abi3=false/m);
  assert.match(config, /^lib_name=python3\.12/m);

  const env = pyo3Env({ configFile: '/tmp/x.cfg' });
  assert.equal(env.PYO3_CROSS, '1');
  assert.equal(env.PYO3_CONFIG_FILE, '/tmp/x.cfg');
  assert.throws(() => pyo3Env({}), /需要 configFile/);
});

test('Rust target 映射：未知 ABI 明确报错', () => {
  assert.deepEqual(Object.keys(RUST_TARGETS).sort(), ['arm64-v8a', 'x86_64']);
  assert.equal(rustTargetOf('arm64-v8a'), 'aarch64-linux-android');
  assert.equal(rustTargetOf('x86_64'), 'x86_64-linux-android');
  assert.throws(() => rustTargetOf('x86'), /未知 ABI/);
});

test('zip 写入：CRC 与 EOCD 条目数正确', () => {
  assert.equal(crc32(Buffer.from('123456789')).toString(16), 'cbf43926'); // 标准测试向量
  const dir = tempDir();
  const file = join(dir, 'x.zip');
  writeFileSync(
    file,
    createZip([
      { name: 'a.txt', data: 'hello' },
      { name: 'b/c.bin', data: Buffer.from([1, 2, 3]) },
    ]),
  );
  assert.equal(zipEntryCount(file), 2);
  const head = readFileSync(file).subarray(0, 4);
  assert.equal(head.readUInt32LE(0), 0x04034b50);
});

test('Android 工具链：linker/rustflags 环境变量命名与缺失检查', () => {
  const dir = tempDir();
  const fakeNdk = join(dir, 'ndk');
  const bin = join(fakeNdk, 'toolchains', 'llvm', 'prebuilt', 'windows-x86_64', 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'x86_64-linux-android30-clang.cmd'), '');

  const env = androidEnv({ abi: 'x86_64', ndkDir: fakeNdk, libDir: '/libs/x86_64/lib' });
  assert.equal(env.CARGO_TARGET_X86_64_LINUX_ANDROID_LINKER, join(bin, 'x86_64-linux-android30-clang.cmd'));
  assert.equal(env.CARGO_TARGET_X86_64_LINUX_ANDROID_RUSTFLAGS, '-L /libs/x86_64/lib');
  assert.throws(() => androidEnv({ abi: 'mips', ndkDir: fakeNdk }), /未知 ABI/);
  assert.throws(() => androidEnv({ abi: 'x86_64', ndkDir: join(dir, 'missing') }), /找不到 NDK clang/);
  assert.deepEqual(ABI_TRIPLE['arm64-v8a'], 'aarch64-linux-android');
});

test('collectTree 与 packWheel：包体路径正确且可被 zip 读取', () => {
  const dir = tempDir();
  const pkg = join(dir, 'src', 'pydantic_core');
  mkdirSync(join(pkg, 'sub'), { recursive: true });
  writeFileSync(join(pkg, '__init__.py'), '');
  writeFileSync(join(pkg, 'sub', 'x.pyi'), 'x: int');
  const tree = collectTree(pkg, { prefix: 'pydantic_core' });
  assert.deepEqual(tree.map((entry) => entry.path).sort(), ['pydantic_core/__init__.py', 'pydantic_core/sub/x.pyi']);

  const outDir = join(dir, 'wheels');
  const packed = packWheel({
    abi: 'x86_64',
    packageName: 'pydantic-core',
    version: '2.41.5',
    soData: Buffer.from('ELF'),
    soDest: 'pydantic_core/_pydantic_core.cpython-312.so',
    extraFiles: tree,
    outDir,
  });
  assert.equal(packed.filename, 'pydantic_core-2.41.5-cp312-cp312-android_30_x86_64.whl');
  // .so + __init__.py + x.pyi + METADATA + WHEEL + RECORD = 6
  assert.equal(zipEntryCount(packed.outFile), 6);
});
