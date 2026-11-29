/** ELF 对齐检查：用最小 ELF64 构造用例，避免依赖真实 .so。 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkFile, minLoadAlign, readLoadSegments } from './elf-align.mjs';

/** 造一个只有程序头的最小 ELF64（小端 aarch64），loads 为 p_align 数组。 */
function fakeElf64(aligns, { magic = 0x7f454c46, little = true } = {}) {
  const phoff = 64;
  const phentsize = 56;
  const buf = Buffer.alloc(phoff + phentsize * aligns.length);
  buf.writeUInt32BE(magic, 0);
  buf[4] = 2; // ELF64
  buf[5] = little ? 1 : 2;
  buf.writeUInt16LE(0xb7, 18); // aarch64
  buf.writeBigUInt64LE(BigInt(phoff), 32);
  buf.writeUInt16LE(phentsize, 54);
  buf.writeUInt16LE(aligns.length, 56);
  aligns.forEach((align, index) => {
    const off = phoff + index * phentsize;
    buf.writeUInt32LE(1, off); // PT_LOAD
    buf.writeBigUInt64LE(0n, off + 8);
    buf.writeBigUInt64LE(0n, off + 16);
    buf.writeBigUInt64LE(0x1000n, off + 32);
    buf.writeBigUInt64LE(0x1000n, off + 40);
    buf.writeBigUInt64LE(BigInt(align), off + 48);
  });
  return buf;
}

test('elf-align: 4 KB 对齐判为不合格', () => {
  assert.equal(minLoadAlign(fakeElf64([0x1000, 0x1000])), 0x1000);
});

test('elf-align: 16 KB 对齐通过', () => {
  assert.equal(minLoadAlign(fakeElf64([0x4000, 0x4000, 0x4000])), 0x4000);
});

test('elf-align: 取最小对齐，混合时以最差为准', () => {
  assert.equal(minLoadAlign(fakeElf64([0x4000, 0x1000, 0x4000])), 0x1000);
});

test('elf-align: 非 ELF 与非小端被拒绝', () => {
  assert.throws(() => readLoadSegments(fakeElf64([0x4000], { magic: 0xdeadbeef })), /魔数/);
  assert.throws(() => readLoadSegments(fakeElf64([0x4000], { little: false })), /小端/);
  assert.throws(() => readLoadSegments(Buffer.alloc(8)), /太小/);
});

test('elf-align: 文件不存在时不通过', () => {
  assert.throws(() => checkFile('does-not-exist.so'), /ENOENT|no such file/i);
});
