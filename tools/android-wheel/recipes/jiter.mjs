/** jiter：workspace 工程，Python 扩展在 crates/jiter-python（lib 名 jiter_python）。 */
export default {
  name: 'jiter',
  packageName: 'jiter',
  version: '0.19.0',
  soName: 'jiter_python',
  soDest: 'jiter.cpython-312.so',
  manifest: 'crates/jiter-python/Cargo.toml',
  moduleSources: [],
  pythonVersion: '3.12',
  abi3: false,
  summary: 'Fast JSON iterating (Android build)',
};
