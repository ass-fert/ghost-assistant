#!/usr/bin/env node
/**
 * Android wheel CLI：把「配方 + crate 目录」编译成 per-ABI wheel。
 *
 *   node tools/android-wheel/cli.mjs --recipe pydantic-core \
 *     --crate <sdist 解压目录> --out android/app/wheels
 *
 * 通用参数（recipe 未提供的可在这里覆盖）：
 *   --package --version --so --dest --src（可重复，相对 crate 目录）--abis --python
 *
 * 环境前提：cargo/rustup 已装、目标 target 已 add、NDK 与 Chaquopy target
 * 的 libpython 已就位（见 docs/ASTRBOT-INPROCESS.md 7.1）。
 */
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { buildRustWheel } from './index.mjs';

function parseArgs(argv) {
  const args = { abis: ['arm64-v8a', 'x86_64'] };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    if (key === 'src') {
      args.src = args.src ?? [];
      args.src.push(argv[++index]);
      continue;
    }
    const value = argv[index + 1];
    if (key === 'abis') args.abis = String(value).split(',').map((item) => item.trim());
    else if (key === 'src') args.src = [value];
    else args[key] = value;
    index += 1;
  }
  return args;
}

async function loadRecipe(name) {
  if (!name) return null;
  const file = resolve(import.meta.dirname, 'recipes', `${name}.mjs`);
  if (!existsSync(file)) throw new Error(`找不到配方：${file}`);
  return (await import(pathToFileURL(file).href)).default;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const recipe = await loadRecipe(args.recipe);
  if (!recipe && !args.package) throw new Error('需要 --recipe，或显式提供 --package/--version/--so/--dest');
  const defaults = recipe
    ? {
        package: recipe.packageName,
        version: recipe.version,
        so: recipe.soName,
        dest: recipe.soDest,
        summary: recipe.summary,
        python: recipe.pythonVersion,
        abi3: recipe.abi3,
        manifest: recipe.manifest,
      }
    : {};
  const merged = { ...defaults, ...args };
  const crateDir = args.crate;
  const outDir = args.out ?? 'android/app/wheels';
  if (!crateDir || !existsSync(crateDir)) throw new Error(`--crate 目录不存在：${crateDir}`);
  mkdirSync(outDir, { recursive: true });

  const sources = (args.src ?? recipe?.moduleSources ?? []).map((dir) => join(crateDir, dir));
  const results = args.abis.map((abi) =>
    buildRustWheel({
      crateDir,
      abi,
      packageName: merged.package,
      version: merged.version,
      soName: merged.so,
      soDest: merged.dest,
      moduleSources: sources,
      outDir,
      pythonVersion: merged.python ?? recipe?.pythonVersion ?? '3.12',
      abi3: merged.abi3 === true || merged.abi3 === 'true',
      ndkDir: merged.ndk,
      libDir: merged.libs ? join(merged.libs, abi === 'arm64-v8a' ? 'arm64' : 'x86_64', 'lib') : undefined,
      manifest: merged.manifest,
      summary: merged.summary ?? recipe?.summary ?? '',
    }),
  );
  for (const result of results) console.log(`[android-wheel] ${result.outFile}`);
}

main().catch((error) => {
  console.error(`[android-wheel] ${error.message}`);
  process.exitCode = 1;
});
