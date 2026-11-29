#!/usr/bin/env node
/**
 * ELF 段对齐检查（Android 16 KB 页）。
 *
 * 为什么需要：Android 15 起，targetSdk ≥ 35 的应用在 16 KB 页设备上要求所有原生库
 * 的 PT_LOAD 段按 16 KB 对齐；4 KB 对齐的 .so 会在这些设备上加载失败，
 * 且不会在本机编译器日志里体现。所以它必须是发版前置门禁，而不是靠人眼看。
 *
 * 判定规则（与 Google 的 check_elf_alignment.sh 一致）：
 *   每个 PT_LOAD 的 p_align 必须 ≥ 16384（0x4000）。
 *
 * 用法：
 *   node tools/elf-align.mjs <file.so|file.APK...> [--require 16384]
 *   node tools/elf-align.mjs --probe <file.so>     # 输出表格但不作为门禁
 */
import { readFileSync, statSync } from 'node:fs';

const PT_LOAD = 1;
const EM_ARM = 0x28;
const EM_AARCH64 = 0xb7;
const EM_X86_64 = 0x3e;
const MACHINE_NAMES = { [EM_ARM]: 'arm', [EM_AARCH64]: 'aarch64', [EM_X86_64]: 'x86-64' };

/**
 * 解析 ELF32/ELF64 的 PT_LOAD 段，返回对齐信息。
 * @param {Buffer} buf
 */
export function readLoadSegments(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 52) throw new Error('不是 ELF：文件太小');
  if (buf.readUInt32BE(0) !== 0x7f454c46) throw new Error('不是 ELF：魔数不匹配');
  const is64 = buf[4] === 2;
  const little = buf[5] === 1;
  if (!little) throw new Error('仅支持小端 ELF（Android 全部为小端）');

  const machine = is64 ? buf.readUInt16LE(18) : buf.readUInt16LE(18);
  const phoff = is64 ? Number(buf.readBigUInt64LE(32)) : buf.readUInt32LE(28);
  const phentsize = is64 ? buf.readUInt16LE(54) : buf.readUInt16LE(42);
  const phnum = is64 ? buf.readUInt16LE(56) : buf.readUInt16LE(44);
  if (!phnum) throw new Error('ELF 没有程序头（不是可加载的 .so？）');

  const loads = [];
  for (let i = 0; i < phnum; i += 1) {
    const off = phoff + i * phentsize;
    if (off + (is64 ? 56 : 32) > buf.length) throw new Error('程序头越界，文件可能被截断');
    const type = buf.readUInt32LE(off);
    if (type !== PT_LOAD) continue;
    if (is64) {
      loads.push({
        offset: Number(buf.readBigUInt64LE(off + 8)),
        vaddr: Number(buf.readBigUInt64LE(off + 16)),
        filesz: Number(buf.readBigUInt64LE(off + 32)),
        memsz: Number(buf.readBigUInt64LE(off + 40)),
        align: Number(buf.readBigUInt64LE(off + 48)),
      });
    } else {
      loads.push({
        offset: buf.readUInt32LE(off + 4),
        vaddr: buf.readUInt32LE(off + 8),
        filesz: buf.readUInt32LE(off + 16),
        memsz: buf.readUInt32LE(off + 20),
        align: buf.readUInt32LE(off + 28),
      });
    }
  }
  return { is64, machine, machineName: MACHINE_NAMES[machine] ?? `0x${machine.toString(16)}`, loads };
}

/**
 * 最小对齐值：所有 PT_LOAD 的 p_align 取最小值。
 * 没有 LOAD 段时视为不可判定，返回 0。
 */
export function minLoadAlign(buf) {
  const { loads } = readLoadSegments(buf);
  if (!loads.length) return 0;
  return loads.reduce((min, load) => Math.min(min, load.align), Number.POSITIVE_INFINITY);
}

export function checkFile(path, { requireAlign = 16384 } = {}) {
  const buf = readFileSync(path);
  const parsed = readLoadSegments(buf);
  const min = minLoadAlign(buf);
  return {
    path,
    machine: parsed.machineName,
    loads: parsed.loads.length,
    minAlign: min,
    ok: min >= requireAlign && parsed.loads.length > 0,
  };
}

function hex(value) {
  return `0x${value.toString(16)}`;
}

function main(argv) {
  const args = argv.slice(2);
  const probe = args.includes('--probe');
  const requireIndex = args.indexOf('--require');
  const requireAlign = requireIndex >= 0 ? Number(args[requireIndex + 1]) : 16384;
  const files = args.filter((arg, index) => !arg.startsWith('--') && !(requireIndex >= 0 && index === requireIndex + 1));
  if (!files.length) {
    console.error('用法：node tools/elf-align.mjs <file.so ...> [--require 16384]');
    process.exitCode = 2;
    return;
  }
  if (!Number.isInteger(requireAlign) || requireAlign <= 0) {
    console.error(`--require 必须是正整数，当前：${args[requireIndex + 1]}`);
    process.exitCode = 2;
    return;
  }

  let failed = 0;
  for (const file of files) {
    let stat;
    try {
      stat = statSync(file);
    } catch {
      console.error(`✗ ${file}：文件不存在`);
      failed += 1;
      continue;
    }
    if (!stat.isFile()) {
      console.error(`✗ ${file}：不是文件`);
      failed += 1;
      continue;
    }
    try {
      const result = checkFile(file, { requireAlign });
      const mark = result.ok ? '✓' : '✗';
      const verdict = result.ok
        ? `满足 ${hex(requireAlign)} 对齐`
        : `未对齐（最小 ${hex(result.minAlign)}，要求 ${hex(requireAlign)}）`;
      console.log(`${mark} ${file}  ${result.machine}  ${result.loads} 个 LOAD  ${verdict}`);
      if (!result.ok) failed += 1;
    } catch (error) {
      console.error(`✗ ${file}：${error.message}`);
      failed += 1;
    }
  }

  if (failed && !probe) {
    console.error(`\n共 ${failed} 个文件不满足 ${hex(requireAlign)} 对齐`);
    process.exitCode = 1;
  }
}

const invokedDirectly = process.argv[1]?.replace(/\\/g, '/').endsWith('tools/elf-align.mjs');
if (invokedDirectly) main(process.argv);
