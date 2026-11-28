/**
 * AstrBot android_bridge（兼容入口）
 *
 * 实现《API 规范》第四章 WebSocket 事件：
 * 上行 wake_up / asr_result / device_state / risk_confirm / live2d_tap / alert / admin_response / plugin_*
 * 下行 tts_speak / live2d_motion / live2d_param / device_control / dialog_state / admin_request / tool_call
 *
 * 真正的实现是 bridge/index.mjs 的 createBridge() 实例；这里只为「单进程默认桥」
 * 保留 startBridge/closeBridge 等便捷函数，供 start.mjs、selftest 与直接运行使用。
 */
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { openStore } from './store.mjs';
import { Agent } from './agent.mjs';
import { createBridge } from './bridge/index.mjs';

export { createBridge };

let singleton = null;
let ownedStore = false;

export async function startBridge(options = {}) {
  if (singleton) return singleton;
  const store = options.store ?? (await openStore());
  const agent = options.agent ?? new Agent({ store });
  ownedStore = !options.store;
  singleton = createBridge({
    port: options.port,
    token: options.token,
    store,
    agent,
  });
  await singleton.start();
  return singleton;
}

export function getBridge() {
  return singleton;
}

export function isClientOnline() {
  return singleton?.isClientOnline() ?? false;
}

export function getClientCount() {
  return singleton?.getClientCount() ?? 0;
}

export function getDevices() {
  return singleton?.getDevices() ?? [];
}

export function getRuntimeInfo() {
  return singleton?.getRuntimeInfo() ?? {
    port: 0,
    token: '',
    clients: 0,
    devices: 0,
    startedAt: 0,
    agent: null,
  };
}

export function sendRpc(method, params = {}, options) {
  if (!singleton) {
    const error = new Error('桥未启动');
    error.code = 'NO_CLIENT';
    error.status = 503;
    return Promise.reject(error);
  }
  return singleton.sendRpc(method, params, options);
}

export async function closeBridge() {
  const bridge = singleton;
  singleton = null;
  if (!bridge) return;
  await bridge.close();
  if (ownedStore) {
    try {
      bridge.store?.close();
    } catch {
      /* 忽略 */
    }
    ownedStore = false;
  }
}

/* ------------------------------ 直接运行 ------------------------------ */

const isMain = (() => {
  try {
    return Boolean(process.argv[1]) && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
  } catch {
    return false;
  }
})();

if (isMain) {
  startBridge()
    .then(() => {
      console.log('[bridge] 按 Ctrl+C 结束');
    })
    .catch((error) => {
      console.error('[bridge] 启动失败', error);
      process.exitCode = 1;
    });
  const shutdown = () => {
    closeBridge()
      .catch(() => {})
      .finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
