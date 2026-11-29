/**
 * AstrBot 模块公共入口。
 *
 * 外部（组合根 / 后台路由 / 测试）只能从这里引用，禁止深入实现文件。
 * 典型装配：
 *   const astrbot = createAstrBotRuntime({ store, defaults, dataDir });
 *   await astrbot.start();           // 由 server/app.mjs 负责失败回滚
 *   agent = new Agent({ store, astrbot });
 */
export { createAstrBotRuntime } from './runtime.mjs';
export { createAstrBotClient, AstrBotError, readSse, reduceChatEvent, extractContentText, isProviderMissingReply } from './client.mjs';
export {
  createHost,
  HOST_KINDS,
  HOST_KIND_LIST,
  createProcessHost,
  createInProcessHost,
  createPythonBridgeHost,
  PYTHON_BRIDGE_PROTOCOL,
} from './host/index.mjs';
export { createTransport, TRANSPORT_KINDS, TRANSPORT_KIND_LIST, createHttpTransport, createDirectTransport } from './transport/index.mjs';
export {
  applyDashboardBinding,
  readAstrBotConfig,
  readDashboardUsername,
  syncLlmProvider,
} from './astrbot-config.mjs';
export { createSupervisor } from './supervisor.mjs';
export {
  ASTRBOT_DEFAULTS,
  ASTRBOT_MODES,
  MASK,
  SECRET_FIELDS,
  SETTINGS_KEY,
  normalizeSettings,
  validateSettings,
  publicSettings,
} from './settings.mjs';
export { detectPython, inspectInstallation, installAstrBot } from './installer.mjs';
export {
  VENDOR_DIR,
  VENDOR_DASHBOARD_DIR,
  VENDOR_PACKAGE_DIR,
  VENDOR_REQUIREMENTS_FILE,
  VENDOR_VERSION_FILE,
  inspectVendor,
  readVendorVersion,
} from './vendor.mjs';

export { createAstrBotRuntime as default } from './runtime.mjs';
