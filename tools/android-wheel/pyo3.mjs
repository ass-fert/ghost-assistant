/**
 * PyO3 交叉编译配置：生成 `PYO3_CONFIG_FILE` 的内容。
 *
 * 为什么需要它：PyO3 在没有目标 Python 解释器时可读一个显式配置文件，
 * 这样非 abi3 的扩展（pydantic-core）也能在没有 Android Python 的构建机上编译。
 * 字段含义见 PyO3 的 build-config 文档；`lib_name` 必须与 Chaquopy target
 * 里的 `libpython3.12.so` 一致，否则链接会找 `-lpython3.12` 失败。
 */

/**
 * @param {object} options
 * @param {string} [options.version] Python 版本，例如 3.12
 * @param {string} [options.libName] 例如 python3.12
 * @param {number} [options.pointerWidth]
 * @param {boolean} [options.abi3]
 */
export function pyo3Config({ version = '3.12', libName = 'python3.12', pointerWidth = 64, abi3 = false } = {}) {
  return [
    'implementation=CPython',
    `version=${version}`,
    'shared=true',
    `abi3=${abi3}`,
    `lib_name=${libName}`,
    `pointer_width=${pointerWidth}`,
    'build_flags=',
    'suppress_build_script_link_lines=false',
    '',
  ].join('\n');
}

/** 交叉编译时注入给 cargo 的环境变量（纯函数，便于单测）。 */
export function pyo3Env({ version = '3.12', implementation = 'CPython', configFile } = {}) {
  if (!configFile) throw new Error('pyo3Env 需要 configFile');
  return {
    PYO3_CROSS: '1',
    PYO3_CROSS_PYTHON_VERSION: version,
    PYO3_CROSS_PYTHON_IMPLEMENTATION: implementation,
    PYO3_CONFIG_FILE: configFile,
  };
}

export default { pyo3Config, pyo3Env };
