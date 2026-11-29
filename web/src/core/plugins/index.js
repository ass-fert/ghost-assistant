/**
 * 插件子系统公共入口。
 * 外部（main / 页面 / 测试）只能引用本文件，不能深入 zip/verify/runtime/manager。
 */
export { PluginManager, normalizeNetArgs, fetchTextLimited } from './manager.js';
export { WasmSandbox } from './runtime.js';
export { readZip, writeZip } from './zip.js';
export {
  evaluateTrust,
  sha256Hex,
  verifyFileDigests,
  verifyRawSignature,
  derSignatureToP1363,
  assertManifestCoverage,
  canonicalize,
  stripSignature,
} from './verify.js';
export { checkHostCall, parsePermissions, scopeAllowed } from './permissions.js';
