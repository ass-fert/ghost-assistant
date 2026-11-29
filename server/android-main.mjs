/**
 * Android 应用内服务端入口（进程内 Node 线程）。
 *
 * 与 `start.mjs` 的区别只有「进程外壳」这一层：
 *   - 配置来自平台层（Java）传入的一段 JSON，而不是用户环境变量；
 *   - 三个端口都只绑回环，Token/密码由应用首次启动时随机生成；
 *   - 不打印局域网地址（平板不是服务器），只输出一行 READY 供 logcat / 原生侧解析；
 *   - 不 `process.exit`：Node 跑在 App 线程里，退出即闪退，只把退出码交给上层。
 *
 * 桌面端与 Android 端共用同一份 `config.mjs` / `app.mjs`，因此 `npm test` 覆盖到的组合根
 * 就是设备上跑的那一个。
 */
import { readFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { loadConfig } from './config.mjs';
import { createApp } from './app.mjs';
import { createPythonBridgeHost } from './astrbot/index.mjs';

const MIN_TOKEN = 16;
const MIN_PASSWORD = 12;
const DEMO_TOKENS = new Set(['', 'ghost-demo']);
const DEMO_PASSWORDS = new Set(['', 'ghost-admin']);

/**
 * 随 APK 分发的 AstrBot 版本；与 `vendor/astrbot/VERSION` 一致。
 * 设备上没有 vendor 目录（Python 包在 Chaquopy 的 asset 里），所以这里必须带一个常量，
 * `tools/android-boot.test.mjs` 会断言它与仓库内 VERSION 相同，防止升级时漂移。
 */
export const BUNDLED_ASTRBOT_VERSION = '4.29.4';

/** 进程内 AstrBot 的安装自检：依赖随包分发，没有 venv，也不允许再「安装」。 */
export function bundledAstrBotPlatform() {
  return {
    installation: (rootDir) => ({
      rootDir,
      installed: true,
      hasVenv: false,
      hasAstrBotRoot: true,
      python: 'bundled:chaquopy',
      version: BUNDLED_ASTRBOT_VERSION,
      installedAt: null,
      pythonVersion: '3.12',
      source: 'android-inprocess',
      vendor: bundledVendor(),
    }),
    vendor: bundledVendor,
  };
}

function bundledVendor() {
  return {
    dir: 'bundled:astrbot',
    present: true,
    packageDir: 'bundled:astrbot/astrbot',
    version: BUNDLED_ASTRBOT_VERSION,
    requirements: 'bundled:astrbot/requirements.txt',
    hasRequirements: true,
    dashboard: true,
    license: true,
    bundled: true,
  };
}

function fail(message) {
  throw new Error(`[android] ${message}`);
}

function port(value, fallback, name) {
  if (value === undefined || value === null || value === '') return fallback;
  const num = Number(value);
  if (!Number.isInteger(num) || num < 1 || num > 65535) fail(`${name} 必须是 1-65535 的整数，当前值：${value}`);
  return num;
}

/**
 * 校验平台层传来的启动参数，补默认值。
 *
 * @param {object|string} raw 对象，或 `android-main.mjs` 收到的 JSON 字符串
 * @returns {Readonly<object>}
 */
export function parseLaunch(raw) {
  let input = raw;
  if (typeof raw === 'string') {
    try {
      input = JSON.parse(raw);
    } catch (error) {
      fail(`启动参数不是合法 JSON：${error.message}`);
    }
  }
  if (!input || typeof input !== 'object') fail('缺少启动参数');

  const dataDir = String(input.dataDir ?? '').trim();
  if (!dataDir) fail('dataDir 必填（Android filesDir）');
  if (!isAbsolute(dataDir)) fail(`dataDir 必须是绝对路径：${dataDir}`);

  const token = String(input.token ?? '').trim();
  if (DEMO_TOKENS.has(token) || token.length < MIN_TOKEN) {
    fail(`token 至少 ${MIN_TOKEN} 位，且不能用演示值`);
  }
  const adminPassword = String(input.adminPassword ?? '');
  if (DEMO_PASSWORDS.has(adminPassword) || adminPassword.length < MIN_PASSWORD) {
    fail(`adminPassword 至少 ${MIN_PASSWORD} 位，且不能用演示值`);
  }

  const bridgePort = port(input.bridgePort, 8899, 'bridgePort');
  const adminPort = port(input.adminPort, 8090, 'adminPort');
  const marketPort = port(input.marketPort, 8091, 'marketPort');
  if (new Set([bridgePort, adminPort, marketPort]).size !== 3) fail('三个端口不能重复');

  const llmInput = input.llm && typeof input.llm === 'object' ? input.llm : null;
  const llmUrl = String(llmInput?.baseUrl ?? '').trim();
  if (llmUrl) {
    let parsed;
    try {
      parsed = new URL(llmUrl);
    } catch {
      fail(`llm.baseUrl 不是合法 URL：${llmUrl}`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') fail('llm.baseUrl 只支持 http/https');
  }

  // 平台 Python 桥：Java 侧先在 127.0.0.1 上起一个 JSON 服务，Node 通过它调到 Chaquopy。
  // 没有它就只能关掉 AstrBot（进程内宿主不允许静默降级）。
  let pythonBridge = null;
  if (input.pythonBridge && typeof input.pythonBridge === 'object') {
    const rawPort = input.pythonBridge.port;
    if (rawPort === undefined || rawPort === null || rawPort === '') fail('pythonBridge.port 必填');
    const bridgePort = port(rawPort, 0, 'pythonBridge.port');
    const bridgeToken = String(input.pythonBridge.token ?? '');
    if (bridgeToken.length < MIN_TOKEN) fail(`pythonBridge.token 至少 ${MIN_TOKEN} 位`);
    pythonBridge = Object.freeze({ port: bridgePort, token: bridgeToken });
  }

  return Object.freeze({
    dataDir,
    marketDir: resolve(String(input.marketDir ?? resolve(dataDir, 'market'))),
    token,
    adminPassword,
    bridgePort,
    adminPort,
    marketPort,
    pythonBridge,
    /** 有 Python 桥就启用 AstrBot；没有时保持关闭，避免启动一个注定失败的运行时。 */
    astrbot: input.astrbot === true || Boolean(pythonBridge),
    llm: llmUrl
      ? Object.freeze({
          baseUrl: llmUrl,
          apiKey: String(llmInput.apiKey ?? '').trim(),
          model: String(llmInput.model ?? '').trim(),
        })
      : null,
  });
}

/**
 * 启动参数 → `config.mjs` 认的环境对象。
 * 生产模式是刻意的：Token/密码由应用随机生成，不该走演示默认值那条告警分支。
 */
export function launchEnv(launch) {
  const env = {
    GHOST_ENV: 'production',
    BIND_HOST: '127.0.0.1',
    GHOST_DATA_DIR: launch.dataDir,
    GHOST_MARKET_DIR: launch.marketDir,
    TOKEN: launch.token,
    ADMIN_PASSWORD: launch.adminPassword,
    BRIDGE_PORT: String(launch.bridgePort),
    ADMIN_PORT: String(launch.adminPort),
    MARKET_PORT: String(launch.marketPort),
    ASTRBOT_ENABLED: launch.astrbot ? '1' : '0',
    ASTRBOT_AUTO_START: launch.astrbot ? '1' : '0',
    ASTRBOT_MODE: 'local',
    // 必须落在应用私有数据目录：默认值 server/data/astrbot 在设备上位于 nodejs-project 内，
    // 而那个目录会随 APK 版本戳整体重拷，配置与会话会被清空。
    ASTRBOT_HOME: join(launch.dataDir, 'astrbot'),
  };
  if (launch.llm) {
    env.LLM_BASE_URL = launch.llm.baseUrl;
    env.LLM_API_KEY = launch.llm.apiKey;
    env.LLM_MODEL = launch.llm.model;
  }
  return env;
}

/**
 * 在设备上把服务拉起来。
 *
 * @param {object|string} raw 平台层启动参数
 * @param {object} [options]
 * @param {Console} [options.logger]
 * @param {object|null} [options.pythonHost] Chaquopy 注入的进程内 AstrBot 宿主
 * @param {{installation?: Function, vendor?: Function}|null} [options.astrbotPlatform] 平台自检
 */
export async function startAndroidServer(
  raw,
  { logger = console, pythonHost = null, astrbotPlatform = null } = {},
) {
  const launch = parseLaunch(raw);
  const config = loadConfig(launchEnv(launch));
  // 平台层显式注入优先；否则按启动参数里的 Python 桥自建客户端。
  const bridgeHost =
    pythonHost ??
    (launch.pythonBridge
      ? createPythonBridgeHost({
          port: launch.pythonBridge.port,
          token: launch.pythonBridge.token,
          logger,
        })
      : null);
  const platform = astrbotPlatform ?? (bridgeHost ? bundledAstrBotPlatform() : null);
  const app = await createApp({
    config,
    logger,
    pythonHost: bridgeHost ?? globalThis.__ghostPythonHost ?? null,
    astrbotPlatform: platform,
  });

  const ready = {
    bridgePort: config.bridgePort,
    adminPort: config.adminPort,
    marketPort: config.marketPort,
    dataDir: config.dataDir,
    store: app.store?.kind ?? 'json',
    astrbot: config.astrbot.enabled ? 'enabled' : 'disabled',
    astrbotHost: bridgeHost ? 'inprocess' : 'none',
    // 设备上的运行时探针：libnode 用 --with-intl=none 构建，Intl 缺失会影响 toLocaleString/localeCompare
    node: process.version,
    intl: typeof Intl !== 'undefined' ? 'yes' : 'no',
  };
  // 单行、可 grep：原生侧与真机验收脚本只认这一行。
  logger.log(`[ghost] READY ${JSON.stringify(ready)}`);
  return { app, config, ready };
}

/**
 * 把进程信号接到组合根的关闭流程上；Android 侧 kill 进程时用它优雅收尾。
 * @returns {Promise<number>} 退出码
 */
export function wireShutdown({ app, logger = console }) {
  return new Promise((resolveCode) => {
    let closing = false;
    const close = () => {
      if (closing) return;
      closing = true;
      Promise.resolve(app?.close?.())
        .catch((error) => logger.error(`[ghost] 关闭失败：${error.message}`))
        .finally(() => resolveCode(0));
    };
    process.once('SIGTERM', close);
    process.once('SIGINT', close);
  });
}

function readLaunchArg(argv) {
  const first = argv[2];
  if (!first) fail('缺少启动参数：node android-main.mjs \'{"dataDir":...}\'');
  if (first.trimStart().startsWith('{')) return first;
  return readFileSync(first, 'utf8');
}

async function main() {
  const { app } = await startAndroidServer(readLaunchArg(process.argv));
  await wireShutdown({ app });
}

/**
 * 是否作为入口脚本运行。
 * 不能只比 pathToFileURL(argv[1])：nodejs-mobile 传进来的 argv[1] 可能是相对路径或带软链，
 * 判断失败会「静默退出、退出码 0」，设备上极难排查。用文件名判断更稳。
 */
function invokedAsEntry(argv = process.argv) {
  const script = String(argv[1] ?? '');
  if (!script) return false;
  const base = script.split(/[\\/]/).pop();
  return base === 'android-main.mjs';
}

if (invokedAsEntry()) {
  main().catch((error) => {
    console.error(error?.message ?? error);
    process.exitCode = 1;
  });
}
