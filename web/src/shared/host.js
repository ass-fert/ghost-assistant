/**
 * 服务地址推导：页面在 Android 本地 AssetServer（appassets）里时，
 * 回退到 127.0.0.1；浏览器里直接用页面 hostname。
 */
export const ASSET_HOST = 'appassets.androidplatform.net';

export function serviceHost(loc = globalThis.location) {
  const host = loc?.hostname;
  return host && host !== ASSET_HOST ? host : '127.0.0.1';
}
