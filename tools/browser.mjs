/**
 * 浏览器定位（e2e / smoke 共用）。
 *
 * 不再硬编码某一个安装路径：优先 `BROWSER_PATH`，其次按平台探测常见位置。
 * 找不到时给出可操作的错误，而不是 spawn 一个不存在的文件。
 */
import { existsSync } from 'node:fs';

const WINDOWS_CANDIDATES = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
];

const POSIX_CANDIDATES = [
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];

export function browserPath({ env = process.env, platform = process.platform } = {}) {
  const explicit = String(env.BROWSER_PATH ?? '').trim();
  if (explicit) {
    if (!existsSync(explicit)) throw new Error(`BROWSER_PATH 指向的文件不存在：${explicit}`);
    return explicit;
  }
  const candidates = platform === 'win32' ? WINDOWS_CANDIDATES : POSIX_CANDIDATES;
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) {
    throw new Error('找不到 Chrome / Edge。请安装浏览器，或设置 BROWSER_PATH 指向可执行文件。');
  }
  return found;
}

/** 无头浏览器通用参数：固定视口、软件渲染、独立 profile。 */
export function headlessArgs({ port, profile, width = 1280, height = 800 }) {
  return [
    '--headless=new',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    `--window-size=${width},${height}`,
    '--force-device-scale-factor=1',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist',
    '--no-first-run',
    '--no-default-browser-check',
    '--hide-scrollbars',
    '--disable-extensions',
    'about:blank',
  ];
}
