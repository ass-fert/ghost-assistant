/**
 * 平台适配层入口。
 * 上层只依赖这里返回的接口，浏览器 / Android / Windows 桌面三套实现的差异全部封在内部。
 */
import { createAndroidPlatform } from './android.js';
import { createBrowserPlatform } from './browser.js';
import { createDesktopPlatform } from './desktop.js';

export function createPlatform(shell = globalThis.GhostShell) {
  if (shell) return createAndroidPlatform(shell);
  // 桌面安装包由 server/desktop.mjs 注入连接信息；浏览器预览没有这个对象
  if (globalThis.__GHOST_DESKTOP__) return createDesktopPlatform();
  return createBrowserPlatform();
}
