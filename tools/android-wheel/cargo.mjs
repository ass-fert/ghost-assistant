/**
 * cargo 调用层：只负责「在什么环境里跑哪条命令」，不关心轮子。
 *
 * 用 `stdio: 'inherit'`：编译日志直接进控制台，也避免在受限环境里抓管道。
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export const RUST_TARGETS = Object.freeze({
  'arm64-v8a': 'aarch64-linux-android',
  x86_64: 'x86_64-linux-android',
});

export function rustTargetOf(abi) {
  const target = RUST_TARGETS[abi];
  if (!target) throw new Error(`未知 ABI：${abi}（可选 ${Object.keys(RUST_TARGETS).join(' / ')}）`);
  return target;
}

/**
 * @param {object} options
 * @param {string} options.crateDir
 * @param {string} options.abi
 * @param {Record<string,string>} [options.env]
 * @param {string} [options.cargoBin] 默认 cargo（需在 PATH）
 */
export function cargoBuild({ crateDir, abi, env = {}, cargoBin = 'cargo', manifest } = {}) {
  if (!existsSync(join(crateDir, 'Cargo.toml')) && !manifest) {
    throw new Error(`不是 Cargo 工程（缺 Cargo.toml）：${crateDir}`);
  }
  const rustTarget = rustTargetOf(abi);
  const args = ['build', '--release', '--target', rustTarget];
  if (manifest) args.push('--manifest-path', join(crateDir, manifest));
  const result = spawnSync(cargoBin, args, {
    cwd: crateDir,
    env: { ...process.env, ...env, CARGO_TERM_COLOR: 'never' },
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`cargo build 失败（${abi}，exit=${result.status}）`);
  return join(crateDir, 'target', rustTarget, 'release');
}

export default { cargoBuild, rustTargetOf, RUST_TARGETS };
