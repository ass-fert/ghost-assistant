/**
 * wheel 命名与元数据：纯函数，方便单测。
 *
 * 规则来自 PEP 427/PEP 425；Android 平台标签取自 Chaquopy 的
 * `pip_install.py:250`：`android_{min_api}_{abi}`，ABI 里的 `-`/`.` 换成 `_`。
 */

export const DEFAULT_PYTHON_TAG = 'cp312';
export const DEFAULT_MIN_API = 30;
export const MACHINE_ABI = Object.freeze({
  'arm64-v8a': 'arm64_v8a',
  'x86_64': 'x86_64',
});

/** `arm64-v8a` → `android_30_arm64_v8a` */
export function platformTag(abi, minApi = DEFAULT_MIN_API) {
  const machine = MACHINE_ABI[abi];
  if (!machine) throw new Error(`未知 ABI：${abi}（可选 ${Object.keys(MACHINE_ABI).join(' / ')}）`);
  return `android_${minApi}_${machine}`;
}

/** cp312-cp312-android_30_x86_64 */
export function wheelTag({ abi, minApi = DEFAULT_MIN_API, python = DEFAULT_PYTHON_TAG, abiTag = DEFAULT_PYTHON_TAG }) {
  return `${python}-${abiTag}-${platformTag(abi, minApi)}`;
}

/** PEP 427 文件名：名字里的 `-` 归一化成 `_` */
export function wheelFilename({ name, version, abi, minApi = DEFAULT_MIN_API }) {
  const normalized = String(name).replace(/[-.]+/g, '_').toLowerCase();
  return `${normalized}-${version}-${wheelTag({ abi, minApi })}.whl`;
}

/** sha256=<urlsafe-b64 去掉填充> */
export function hashLine(sha256Base64Url) {
  return `sha256=${sha256Base64Url}`;
}

/**
 * @param {Array<{ path: string, sha256: string, size: number }>} entries 已排序
 */
export function buildRecord(entries) {
  const lines = entries.map((entry) => `${entry.path},${hashLine(entry.sha256)},${entry.size}`);
  lines.push('');
  return lines.join('\n');
}

export function buildWheelMetadata(tags, { generator = 'ghost-android-wheel' } = {}) {
  return [
    'Wheel-Version: 1.0',
    `Generator: ${generator}`,
    'Root-Is-Purelib: false',
    ...tags.map((tag) => `Tag: ${tag}`),
    '',
  ].join('\n');
}

export function buildMetadata({ name, version, summary = '' }) {
  return ['Metadata-Version: 2.1', `Name: ${name}`, `Version: ${version}`, `Summary: ${summary}`, ''].join('\n');
}

export default { platformTag, wheelTag, wheelFilename, buildRecord, buildWheelMetadata, buildMetadata };
