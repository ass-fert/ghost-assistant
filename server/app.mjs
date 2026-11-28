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
import { loadConfig } from './config.mjs';

/**
 * @param {object} [options]
 * @param {ReturnType<typeof loadConfig>} [options.config]
 * @param {Console} [options.logger]
 */
export async function createApp({ config = loadConfig(), logger = console } = {}) {
  let store = null;
  let bridge = null;
  let admin = null;
  let market = null;
  let closed = false;

  async function close() {
    if (closed) return;
    closed = true;
    await Promise.allSettled([admin?.close?.(), market?.close?.(), bridge?.close?.()]);
    try {
      store?.close?.();
    } catch (error) {
      logger.warn?.('数据层关闭失败', { error: error.message });
    }
  }

  try {
    store = await openStore({ dataDir: config.dataDir });

    const agent = new Agent({ store, llm: config.llm, logger });
    bridge = createBridge({
      port: config.bridgePort,
      token: config.bridgeToken,
      store,
      agent,
      logger,
    });
    await bridge.start();

    admin = await startAdmin({
      port: config.adminPort,
      store,
      password: config.adminPassword,
      bridge,
      marketUrl: `http://127.0.0.1:${config.marketPort}`,
    });

    market = await startMarket({
      port: config.marketPort,
      marketDir: config.marketDir,
      store,
    });

    return { config, store, agent, bridge, admin, market, close };
  } catch (error) {
    await close();
    throw error;
  }
}
