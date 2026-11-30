/**
 * 桌面壳的服务端入口（Windows 安装包双击后由 launcher 启动）。
 *
 * 与 `start.mjs` / `npm run web` 的区别只有两点：
 *   1. 同一个进程里既起静态界面（默认只监听 127.0.0.1），又起 WS / 后台 / 市场；
 *   2. 静态界面返回 HTML 时注入一段「本机连接」引导脚本，把 wsUrl 与令牌写进页面
 *      localStorage，用户不用手填「设置 → 连接」。
 *
 * 其余行为完全复用 `config.mjs` / `app.mjs` / `serve.mjs`：桌面模式不复制业务逻辑，
 * 也不绕过生产模式的安全要求（TOKEN / ADMIN_PASSWORD 由安装器首次启动时随机生成）。
 */
import { networkInterfaces } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createApp } from './app.mjs';
import { loadConfig } from './config.mjs';
import { createStaticServer } from './serve.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');

/** localStorage 里前端设置使用的键；与 web/src/app/settings.js 保持一致。 */
export const SETTINGS_KEY = 'ghost.settings.v1';
/** 同一次安装只引导一次：用户之后在设置里改服务器，不再被覆盖。 */
export const SEEDED_KEY = 'ghost.desktop.seeded.v2';

/** 把任意值安全地放进内联 `<script>`（避免提前闭合标签与行分隔符问题）。 */
function safeJson(value) {
  return JSON.stringify(value)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('\u2028', '\\u2028')
    .replaceAll('\u2029', '\\u2029');
}

/**
 * 生成注入到界面 `<head>` 的引导脚本。
 * 只在「还没被这次安装引导过」时写连接设置，因此：
 *   - 首次打开就是「内置服务」，零配置直连本机（与平板 APK 的内置服务一致）；
 *   - 用户手动切到远程服务后，刷新不会被打回本机；
 *   - 重装 / 重新生成令牌后（seed 标记不同）会重新引导。
 */
export function buildBootstrapScript({ wsUrl, token }) {
  const boot = safeJson({ wsUrl, token, mode: 'desktop' });
  const seed = safeJson(String(token).slice(-12));
  return [
    '<script id="ghost-desktop-boot" data-ghost="desktop">',
    `(function(){var boot=${boot};window.__GHOST_DESKTOP__=boot;try{`,
    `var seedKey=${JSON.stringify(`${SEEDED_KEY}:`)} + ${seed};`,
    `if(!localStorage.getItem(seedKey)){`,
    `var raw=localStorage.getItem(${JSON.stringify(SETTINGS_KEY)});`,
    'var cur=null;try{cur=JSON.parse(raw||"null")}catch(e){cur=null}',
    'if(!cur||typeof cur!=="object")cur={};',
    'cur.serverMode="builtin";delete cur.wsUrl;delete cur.wsToken;',
    `localStorage.setItem(${JSON.stringify(SETTINGS_KEY)},JSON.stringify(cur));`,
    'localStorage.setItem(seedKey,"1");}',
    '}catch(e){window.__GHOST_DESKTOP_ERROR__=String(e&&e.message||e)}})();',
    '</script>',
  ].join('');
}

/** 把引导脚本插到 `<head>` 之后；没有 head 的页面退化为插到最前面。 */
export function injectBootstrap(html, script) {
  const source = String(html ?? '');
  const head = /<head[^>]*>/i.exec(source);
  if (!head) return `${script}${source}`;
  const at = head.index + head[0].length;
  return `${source.slice(0, at)}${script}${source.slice(at)}`;
}

function parseWebPort(raw) {
  if (raw === undefined || raw === null || raw === '') return 8099;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new Error(`WEB_PORT 必须是 1-65535 的整数，当前值：${raw}`);
  }
  return value;
}

function lanAddress() {
  for (const list of Object.values(networkInterfaces())) {
    for (const item of list ?? []) {
      if (item.family === 'IPv4' && !item.internal) return item.address;
    }
  }
  return '127.0.0.1';
}

/**
 * 启动桌面服务端（不负责窗口与托盘，那是 launcher 的事）。
 *
 * @param {{
 *   env?: NodeJS.ProcessEnv,
 *   logger?: Pick<Console,'log'|'warn'|'error'>,
 *   webRoot?: string,
 * }} [options]
 */
export async function startDesktop({ env = process.env, logger = console, webRoot = resolve(ROOT, 'web') } = {}) {
  const config = loadConfig(env);
  const webPort = parseWebPort(env.WEB_PORT);
  const webHost = String(env.WEB_HOST ?? '127.0.0.1').trim() || '127.0.0.1';
  const wsUrl = `ws://127.0.0.1:${config.bridgePort}/ws`;
  const script = buildBootstrapScript({ wsUrl, token: config.bridgeToken });

  const staticServer = createStaticServer({
    root: webRoot,
    logger,
    transformHtml: ({ html }) => injectBootstrap(html, script),
  });

  let app = null;
  try {
    await staticServer.listen(webPort, webHost);
    app = await createApp({ config, logger });
  } catch (error) {
    await staticServer.close().catch(() => {});
    throw error;
  }

  const close = async () => {
    await Promise.allSettled([staticServer.close(), app?.close?.()]);
  };

  return {
    config,
    app,
    staticServer,
    webPort,
    webHost,
    url: `http://${webHost}:${webPort}/`,
    wsUrl,
    lanUrl: `ws://${lanAddress()}:${config.bridgePort}/ws`,
    close,
  };
}

async function main() {
  let desktop = null;
  let closing = false;

  const shutdown = async (code = 0) => {
    if (closing) return;
    closing = true;
    console.log('[desktop] 正在关闭服务…');
    try {
      await desktop?.close?.();
    } catch (error) {
      console.error('[desktop] 关闭时出错：', error);
    }
    process.exit(code);
  };

  process.on('SIGINT', () => void shutdown(0));
  process.on('SIGTERM', () => void shutdown(0));
  // launcher 退出时通过 stdin 发 quit：先优雅关闭 SQLite / AstrBot，再由父进程兜底强杀。
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    if (String(chunk).includes('quit')) void shutdown(0);
  });
  process.stdin.on('end', () => void shutdown(0));
  process.stdin.on('error', () => {});

  try {
    desktop = await startDesktop();
  } catch (error) {
    if (error?.code === 'EADDRINUSE') {
      console.error('[desktop] 端口被占用：', error.message);
      process.exit(3);
    }
    console.error('[desktop] 启动失败：', error?.message ?? error);
    process.exit(1);
  }

  const { config } = desktop;
  console.log('');
  console.log('  幽灵 · AI 管家（桌面版）已启动');
  console.log(`  界面            : ${desktop.url}`);
  console.log(`  平板端 WebSocket: ${desktop.lanUrl}`);
  console.log(`  接入 Token      : ${config.production ? '（生产模式不打印，见安装目录旁的桌面配置）' : config.bridgeToken}`);
  console.log(`  局域网管理后台  : http://${lanAddress()}:${config.adminPort}/admin`);
  console.log(`  数据目录        : ${config.dataDir}`);
  console.log(`  AstrBot         : ${config.astrbot.enabled ? `${config.astrbot.baseUrl}（后台可安装依赖）` : '已禁用'}`);
  console.log('');
  console.log('[desktop] READY');
}

const isMain = Boolean(process.argv[1]) && fileURLToPath(import.meta.url) === resolve(process.argv[1]);

if (isMain) {
  await main();
}
