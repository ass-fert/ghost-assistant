/** watchfiles：Rust 扩展 `watchfiles._rust_notify` + Python 包 watchfiles/。 */
export default {
  name: 'watchfiles',
  packageName: 'watchfiles',
  version: '1.3.0',
  soName: '_rust_notify',
  soDest: 'watchfiles/_rust_notify.cpython-312.so',
  moduleSources: ['watchfiles'],
  pythonVersion: '3.12',
  abi3: true,
  summary: 'File watching with Rust (Android build)',
};
