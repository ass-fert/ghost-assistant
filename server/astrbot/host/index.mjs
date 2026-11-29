/**
 * 宿主工厂：决定「AstrBot 怎么跑」。
 *
 *   process   —— 独立 Python 子进程（桌面默认；Windows / macOS / Linux）
 *   inprocess —— 同一个进程内的 Python 运行时（Android + Chaquopy），
 *                由平台层注入 pythonHost，见 ./inprocess-host.mjs 的契约注释。
 *
 * 这是一个二选一的分派点，不包含任何策略逻辑：
 * 平台层（server/app.mjs 或 Android 胶水）负责传 pythonHost；
 * 没有 pythonHost 就只能是 process，不要静默降级。
 */
import { createProcessHost } from './process-host.mjs';
import { createInProcessHost } from './inprocess-host.mjs';
import { createPythonBridgeHost, PYTHON_BRIDGE_PROTOCOL } from './python-bridge.mjs';

export const HOST_KINDS = Object.freeze({
  process: 'process',
  inprocess: 'inprocess',
});

export const HOST_KIND_LIST = Object.freeze([HOST_KINDS.process, HOST_KINDS.inprocess]);

/**
 * @param {string} kind
 * @param {object} options 两个宿主共用的字段：rootDir / port / baseUrl / logger
 *                         process 额外：vendorDir / spawnFn / probeFn
 *                         inprocess 额外：pythonHost / dataDir / readyTimeoutMs
 */
export function createHost(kind = HOST_KINDS.process, options = {}) {
  if (!HOST_KIND_LIST.includes(kind)) {
    throw new Error(`未知的 AstrBot 宿主类型：${kind}（可选 ${HOST_KIND_LIST.join(' / ')}）`);
  }
  if (kind === HOST_KINDS.inprocess) return createInProcessHost(options);
  return createProcessHost(options);
}

export { createProcessHost, createInProcessHost, createPythonBridgeHost, PYTHON_BRIDGE_PROTOCOL };
export default createHost;
