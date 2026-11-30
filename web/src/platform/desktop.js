/**
 * 桌面壳平台实现（Windows 安装包）。
 *
 * 和浏览器平台的唯一区别：多一个「内置服务」——服务端由桌面程序托管在本机回环，
 * 地址与令牌来自 server/desktop.mjs 注入的 `window.__GHOST_DESKTOP__`。
 * 于是设置里显示「内置服务」，用户不需要填服务器地址或令牌，令牌也不会进地址栏。
 */
import { createBrowserPlatform } from './browser.js';

/** 把注入的地址与令牌拼成实际连接 URL（令牌只在本页 JS 里存在）。 */
export function builtinWsUrl({ wsUrl = '', token = '' } = {}) {
  const address = String(wsUrl ?? '').trim();
  if (!address) return '';
  const secret = String(token ?? '').trim();
  if (!secret) return address;
  try {
    const url = new URL(address);
    url.searchParams.set('token', secret);
    return url.toString();
  } catch {
    return address;
  }
}

export function createDesktopPlatform(boot = globalThis.__GHOST_DESKTOP__) {
  const base = createBrowserPlatform();
  const wsUrl = String(boot?.wsUrl ?? '');
  const token = String(boot?.token ?? '');

  return {
    ...base,
    kind: 'desktop',
    defaultWsUrl: () => wsUrl,
    builtinServer: {
      available: () => Boolean(wsUrl),
      url: () => builtinWsUrl({ wsUrl, token }),
    },
  };
}
