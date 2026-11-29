/**
 * Android wheel 构建器：Rust(cdylib) → per-ABI wheel。
 *
 * 分层：
 *   cargo.mjs  只跑 cargo（不关心轮子）
 *   pyo3.mjs   只生成 PyO3 交叉配置（纯函数）
 *   wheel.mjs  只做命名/元数据/RECORD（纯函数）
 *   zip.mjs    只写 zip
 *   index.mjs  编排（本文件）
 *
 * 用法（构建 pydantic-core 的示例见 docs/ASTRBOT-INPROCESS.md 7.2）：
 *   buildRustWheel({
 *     crateDir, abi: 'x86_64', packageName: 'pydantic-core', version: '2.41.5',
 *     soName: '_pydantic_core', soDest: '_pydantic_core.cpython-312.so',
 *     moduleSources: [pythonPkgDir], outDir: 'android/app/wheels',
 *   })
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

import { cargoBuild, rustTargetOf } from './cargo.mjs';
import { pyo3Config, pyo3Env } from './pyo3.mjs';
import { androidEnv, defaultPaths } from './android.mjs';
import { buildMetadata, buildRecord, buildWheelMetadata, wheelFilename, wheelTag } from './wheel.mjs';
import { createZip } from './zip.mjs';

const normalizeName = (name) => String(name).replace(/[-.]+/g, '_').toLowerCase();

/** 目录 → [{ path, data }]（路径相对该目录，统一用 /）。 */
export function collectTree(root, { prefix = '' } = {}) {
  const entries = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      const stat = statSync(full);
      if (stat.isDirectory()) walk(full);
      else if (stat.isFile()) {
        const rel = relative(root, full).split(sep).join('/');
        entries.push({ path: prefix ? `${prefix}/${rel}` : rel, data: readFileSync(full) });
      }
    }
  };
  if (existsSync(root)) walk(root);
  return entries;
}

function sha256B64Url(buffer) {
  return createHash('sha256').update(buffer).digest('base64url');
}

/**
 * 把「已编译的 .so + 可选 Python 源码」打成 wheel。
 */
export function packWheel({
  abi,
  packageName,
  version,
  soData,
  soDest,
  extraFiles = [],
  outDir,
  minApi = 30,
  summary = '',
}) {
  const distInfo = `${normalizeName(packageName)}-${version}.dist-info`;
  const tag = wheelTag({ abi, minApi });
  const entries = [{ path: soDest, data: soData }, ...extraFiles]
    .filter((entry) => entry.path !== soDest)
    .sort((a, b) => a.path.localeCompare(b.path))
    .concat([{ path: soDest, data: soData }]);

  const metaFiles = [
    { path: `${distInfo}/METADATA`, data: Buffer.from(buildMetadata({ name: packageName, version, summary })) },
    { path: `${distInfo}/WHEEL`, data: Buffer.from(buildWheelMetadata([tag])) },
  ];
  const all = [...entries, ...metaFiles].sort((a, b) => a.path.localeCompare(b.path));
  const record = buildRecord(
    all.map((entry) => ({ path: entry.path, sha256: sha256B64Url(entry.data), size: entry.data.length })),
  );
  all.push({ path: `${distInfo}/RECORD`, data: Buffer.from(record) });

  const filename = wheelFilename({ name: packageName, version, abi, minApi });
  mkdirSync(outDir, { recursive: true });
  const outFile = join(outDir, filename);
  writeFileSync(outFile, createZip(all));
  return { outFile, filename, tag, bytes: statSync(outFile).size };
}

/**
 * 编译 + 打包一个 ABI 的 Rust 轮子。
 * @returns {{ outFile: string, filename: string, tag: string, bytes: number }}
 */
export function buildRustWheel({
  crateDir,
  abi,
  packageName,
  version,
  soName,
  soDest,
  moduleSources = [],
  outDir,
  minApi = 30,
  summary = '',
  pythonVersion = '3.12',
  abi3 = false,
  ndkDir,
  libDir,
  manifest,
  cargoBin = 'cargo',
  env = {},
  log = console.log,
} = {}) {
  if (!crateDir || !abi || !packageName || !version || !soName || !soDest || !outDir) {
    throw new Error('buildRustWheel 缺少必填参数（crateDir/abi/packageName/version/soName/soDest/outDir）');
  }
  const resolvedOut = resolve(outDir);
  const configFile = join(resolvedOut, `.pyo3-config-${abi}.cfg`);
  mkdirSync(resolvedOut, { recursive: true });
  writeFileSync(configFile, pyo3Config({ version: pythonVersion, abi3 }));

  log(`[android-wheel] cargo build ${packageName} @ ${abi} (${rustTargetOf(abi)})`);
  const fallback = defaultPaths({ abi });
  const toolchain = androidEnv({
    abi,
    ndkDir: ndkDir ?? fallback.ndkDir,
    libDir: libDir ?? fallback.libDir,
    minApi,
  });
  const releaseDir = cargoBuild({
    crateDir,
    abi,
    cargoBin,
    manifest,
    env: { ...pyo3Env({ version: pythonVersion, configFile }), ...toolchain, ...env },
  });

  const soPath = join(releaseDir, `lib${soName}.so`);
  if (!existsSync(soPath)) throw new Error(`找不到编译产物：${soPath}`);
  const extraFiles = moduleSources.flatMap((dir) => collectTree(dir, { prefix: normalizeName(packageName) }));
  const packed = packWheel({
    abi,
    packageName,
    version,
    soData: readFileSync(soPath),
    soDest,
    extraFiles,
    outDir: resolvedOut,
    minApi,
    summary,
  });
  log(`[android-wheel] ${packed.filename} (${Math.round(packed.bytes / 1024)} KB)`);
  return packed;
}

/** 逐个 ABI 构建，返回全部结果。 */
export function buildRustWheels({ abis = ['arm64-v8a', 'x86_64'], ...options } = {}) {
  return abis.map((abi) => buildRustWheel({ ...options, abi }));
}

export default { buildRustWheel, buildRustWheels, packWheel, collectTree };
