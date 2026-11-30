/**
 * 服务端组合根：唯一负责创建资源、按依赖顺序装配、失败回滚与关闭的地方。
 *
 * 领域模块（store / agent / bridge / admin / market）不自行创建其它领域、
 * 不读 process.env；所有依赖由这里显式注入。
 */
import { openStore } from './store/index.mjs';
import { Agent } from './agent/index.mjs';
import { createBridge } from './bridge/index.mjs';
import { startAdmin } from './admin/index.mjs';
import { startMarket } from './market/index.mjs';
import { createAstrBotRuntime } from './astrbot/index.mjs';
import { loadConfig } from './config.mjs';

/**
 * @param {object} [options]
 * @param {ReturnType<typeof loadConfig>} [options.config]
 * @param {Console} [options.logger]
 * @param {object|null} [options.pythonHost] 平台层（Android + Chaquopy）注入的进程内 AstrBot 宿主；
 *   传了它，AstrBot 就以 inprocess 宿主 + direct 传输运行，不 spawn 子进程
 * @param {{installation?: Function, vendor?: Function}|null} [options.astrbotPlatform]
 *   平台自带的 AstrBot 自检：APK 内 Python 依赖随包分发，install / vendor 的判定必须由平台给出
 */
export async function createApp({
  config = loadConfig(),
  logger = console,
  pythonHost = null,
  astrbotPlatform = null,
} = {}) {
  let store = null;
  let bridge = null;
  let admin = null;
  let market = null;
  let astrbot = null;
  let closed = false;

  async function close() {
    if (closed) return;
    closed = true;
    await Promise.allSettled([admin?.close?.(), market?.close?.(), bridge?.close?.()]);
    // AstrBot 停止要等桥关闭之后：避免正在进行的对话被提前打断。
    try {
      await astrbot?.close?.();
    } catch (error) {
      logger.warn?.('AstrBot 关闭失败', { error: error.message });
    }
    try {
      store?.close?.();
    } catch (error) {
      logger.warn?.('数据层关闭失败', { error: error.message });
    }
  }

  try {
    store = await openStore({ dataDir: config.dataDir });

    // AstrBot 是可选的内置子运行时：启动失败不能拖垮主服务，状态由后台展示。
    astrbot = createAstrBotRuntime({
      store,
      defaults: config.astrbot ?? { enabled: false },
      dataDir: config.dataDir,
      provider: config.llm,
      pythonHost,
      installationInspector: astrbotPlatform?.installation,
      vendorInspector: astrbotPlatform?.vendor,
      logger,
    });

    const agent = new Agent({ store, llm: config.llm, tts: config.tts, astrbot, logger });
    bridge = createBridge({
      port: config.bridgePort,
      host: config.bindHost ?? '0.0.0.0',
      token: config.bridgeToken,
      store,
      agent,
      logger,
    });
    await bridge.start();

    admin = await startAdmin({
      port: config.adminPort,
      host: config.bindHost ?? '0.0.0.0',
      store,
      password: config.adminPassword,
      bridge,
      agent,
      astrbot,
      marketUrl: `http://127.0.0.1:${config.marketPort}`,
    });

    market = await startMarket({
      port: config.marketPort,
      host: config.bindHost ?? '0.0.0.0',
      marketDir: config.marketDir,
      store,
    });

    if (astrbot.shouldAutoStart()) {
      void astrbot.start().catch((error) => {
        logger.warn?.(`[astrbot] 自动启动失败：${error.message}（可在后台重试或安装）`);
      });
    }

    return { config, store, agent, bridge, admin, market, astrbot, close };
  } catch (error) {
    await close();
    throw error;
  }
}
