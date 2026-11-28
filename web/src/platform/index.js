/**
 * 平台适配层入口。
 * 上层只依赖这里返回的接口，浏览器 / Android 两套实现的差异全部封在内部。
 */
import { createAndroidPlatform } from './android.js';
import { createBrowserPlatform } from './browser.js';

export function createPlatform(shell = globalThis.GhostShell) {
  return shell ? createAndroidPlatform(shell) : createBrowserPlatform();
}
