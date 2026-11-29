/**
 * Android 工具链环境变量：把 NDK clang 与 Chaquopy 的 libpython 位置转成 cargo 认识的环境变量。
 *
 * 为什么用环境变量而不是往第三方 crate 里写 `.cargo/config.toml`：
 * 源码目录必须保持只读（sdist 解压出来的是上游代码），配置由构建器从外部注入。
 *
 * 变量名规则：`CARGO_TARGET_<TRIPLE>_LINKER` / `_RUSTFLAGS`（triple 大写、`-` → `_`）。
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export const ABI_TRIPLE = Object.freeze({
  'arm64-v8a': 'aarch64-linux-android',
  x86_64: 'x86_64-linux-android',
});

const envKey = (triple, name) => `CARGO_TARGET_${triple.toUpperCase().replace(/-/g, '_')}_${name}`;

/**
 * @param {object} options
 * @param {string} options.abi
 * @param {string} options.ndkDir NDK 根目录（含 toolchains/llvm/prebuilt/<host>/bin）
 * @param {string} [options.libDir] 含 libpython3.12.so 的目录（Chaquopy target 的 libs）
 * @param {number} [options.minApi]
 * @param {string} [options.hostTag] 默认 windows-x86_64
 */
export function androidEnv({ abi, ndkDir, libDir, minApi = 30, hostTag = 'windows-x86_64' } = {}) {
  const triple = ABI_TRIPLE[abi];
  if (!triple) throw new Error(`未知 ABI：${abi}（可选 ${Object.keys(ABI_TRIPLE).join(' / ')}）`);
  if (!ndkDir) throw new Error('androidEnv 需要 ndkDir');

  const clang = join(ndkDir, 'toolchains', 'llvm', 'prebuilt', hostTag, 'bin', `${triple}${minApi}-clang.cmd`);
  if (!existsSync(clang)) throw new Error(`找不到 NDK clang：${clang}`);

  const env = { [envKey(triple, 'LINKER')]: clang };
  if (libDir) env[envKey(triple, 'RUSTFLAGS')] = `-L ${libDir}`;
  return env;
}

/** 从常见位置猜 NDK 与 Chaquopy lib 目录（CI 里应显式传参）。 */
export function defaultPaths({ abi, env = process.env } = {}) {
  const ndkDir = env.GHOST_NDK ?? (env.ANDROID_HOME
    ? join(env.ANDROID_HOME, 'ndk', '27.2.12479018')
    : null);
  const libsRoot = env.GHOST_ANDROID_LIBS ?? null;
  const libDir = libsRoot ? join(libsRoot, abi === 'arm64-v8a' ? 'arm64' : 'x86_64', 'lib') : undefined;
  return { ndkDir, libDir };
}

export default { androidEnv, defaultPaths, ABI_TRIPLE };
