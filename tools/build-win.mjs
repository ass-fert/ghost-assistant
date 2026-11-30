#!/usr/bin/env node
/**
 * Windows 安装包构建：把「内置 Node + server + web + vendor」打成一个 setup.exe。
 *
 * 一次构建做四件事（都可以重复执行，产物落在 build/win 与 dist/）：
 *   1. 准备外部工具：WebView2 SDK（微软 NuGet，固定版本 + SHA-256 校验）、NSIS（便携版）；
 *   2. 组装安装目录：node.exe + app/{server,web,market,vendor,node_modules}；
 *   3. 用框架自带的 csc.exe 编译桌面启动器（WebView2 窗口 + 托盘 + 托管 Node）；
 *   4. 用 makensis 生成安装程序，输出 dist/ghost-assistant-<version>-win-x64-setup.exe。
 *
 * 用法：
 *   npm run build:win
 *   node tools/build-win.mjs --version 0.5.1 --out dist/custom.exe
 *   node tools/build-win.mjs --stage-only      # 只组装安装目录，不编译/打包（调试启动器用）
 *
 * 环境变量：
 *   GHOST_NODE_EXE   指定要内置的 node.exe（默认用当前运行 build 脚本的 Node）
 *   GHOST_WEBVIEW2_DIR  已有 WebView2 SDK 目录（含 net462 DLL 与 x64 Loader），跳过下载
 *   NSIS_HOME        已有 NSIS 安装/解压目录（含 makensis.exe），跳过下载
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const BUILD = join(ROOT, 'build', 'win');
const CACHE = join(BUILD, 'cache');
const PAYLOAD = join(BUILD, 'payload');
const GENERATED = join(BUILD, 'generated');
const DIST = join(ROOT, 'dist');

const WEBVIEW2_VERSION = '1.0.2903.40';
const WEBVIEW2_SHA256 = 'ef128016dd1e51c59178c827ed5b8aa3322c57afa8675d930f8109505542ad74';
const WEBVIEW2_URL = `https://www.nuget.org/api/v2/package/Microsoft.Web.WebView2/${WEBVIEW2_VERSION}`;

const NSIS_VERSION = '3.10';
const NSIS_SHA256 = 'fcdce3229717a2a148e7cda0ab5bdb667f39d8fb33ede1da8dabc336bd5ad110';
const NSIS_URL = 'https://sourceforge.net/projects/nsis/files/NSIS%203/3.10/nsis-3.10.zip/download';

const CORE_SOURCES = ['Program.cs', 'DesktopConfig.cs', 'ServerHost.cs', 'MainForm.cs', 'ServiceControl.cs'];
const SERVICE_SOURCES = ['GhostService.cs', 'DesktopConfig.cs', 'ServerHost.cs', 'ServiceControl.cs'];

function log(message) {
  console.log(`[win] ${message}`);
}

function fail(message) {
  console.error(`[win] ✗ ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const options = { version: '', out: '', stageOnly: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--version') options.version = argv[++i] ?? '';
    else if (arg === '--out') options.out = argv[++i] ?? '';
    else if (arg === '--stage-only') options.stageOnly = true;
    else if (arg === '--help' || arg === '-h') {
      console.log('用法：node tools/build-win.mjs [--version x.y.z] [--out dist/xxx.exe] [--stage-only]');
      process.exit(0);
    } else {
      fail(`不认识的参数：${arg}`);
    }
  }
  return options;
}

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function sizeText(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function run(command, args, cwd = ROOT) {
  const printable = [command, ...args].map((item) => (/\s/.test(item) ? `"${item}"` : item)).join(' ');
  log(`· ${printable}`);
  execFileSync(command, args, { cwd, stdio: 'inherit' });
}

function downloadPinned(url, target, expected) {
  mkdirSync(dirname(target), { recursive: true });
  if (existsSync(target) && sha256(target) === expected) {
    log(`已缓存 ${relative(ROOT, target)}`);
    return;
  }
  rmSync(target, { force: true });
  log(`下载 ${url}`);
  run('curl.exe', ['-sSL', '--fail', '--retry', '3', '--retry-delay', '2', '-o', target, url]);
  const actual = sha256(target);
  if (actual !== expected) {
    fail(`下载内容校验失败：${relative(ROOT, target)}\n  期望 ${expected}\n  实际 ${actual}`);
  }
}

function extractZip(zip, target) {
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  try {
    run('tar.exe', ['-xf', zip, '-C', target]);
    return;
  } catch (error) {
    log(`tar 解压失败，改用 PowerShell：${error.message}`);
  }
  run('powershell.exe', [
    '-NoProfile',
    '-Command',
    `Expand-Archive -LiteralPath '${zip}' -DestinationPath '${target}' -Force`,
  ]);
}

function ensureWebView2Sdk() {
  if (process.env.GHOST_WEBVIEW2_DIR) {
    const base = resolve(process.env.GHOST_WEBVIEW2_DIR);
    const files = resolveSdkFiles(base);
    if (files) {
      log(`使用外部 WebView2 SDK：${base}`);
      return files;
    }
    fail(`GHOST_WEBVIEW2_DIR 里找不到 net462 DLL 与 x64 WebView2Loader.dll：${base}`);
  }

  const sdkDir = join(CACHE, `webview2-${WEBVIEW2_VERSION}`);
  const marker = join(sdkDir, '.ready');
  if (existsSync(marker)) {
    const files = resolveSdkFiles(sdkDir);
    if (files) return files;
  }

  const packageFile = join(CACHE, `microsoft.web.webview2.${WEBVIEW2_VERSION}.nupkg`);
  downloadPinned(WEBVIEW2_URL, packageFile, WEBVIEW2_SHA256);
  log('解压 WebView2 SDK…');
  extractZip(packageFile, sdkDir);
  const files = resolveSdkFiles(sdkDir);
  if (!files) fail('WebView2 SDK 包里缺少预期文件');
  writeFileSync(marker, WEBVIEW2_VERSION);
  return files;
}

function resolveSdkFiles(base) {
  const candidates = [
    join(base, 'lib', 'net462'),
    join(base, 'lib', 'net45'),
    join(base, 'lib'),
  ];
  const lib = candidates.find((dir) => existsSync(join(dir, 'Microsoft.Web.WebView2.Core.dll'))
    && existsSync(join(dir, 'Microsoft.Web.WebView2.WinForms.dll')));
  const loaders = [
    join(base, 'runtimes', 'win-x64', 'native', 'WebView2Loader.dll'),
    join(base, 'build', 'native', 'x64', 'WebView2Loader.dll'),
  ];
  const loader = loaders.find((file) => existsSync(file));
  if (!lib || !loader) return null;
  return {
    core: join(lib, 'Microsoft.Web.WebView2.Core.dll'),
    winforms: join(lib, 'Microsoft.Web.WebView2.WinForms.dll'),
    loader,
  };
}

function ensureNsis() {
  const envHome = process.env.NSIS_HOME ? resolve(process.env.NSIS_HOME) : '';
  if (envHome) {
    const found = [join(envHome, 'makensis.exe'), join(envHome, 'Bin', 'makensis.exe')]
      .find((file) => existsSync(file));
    if (found) return found;
    fail(`NSIS_HOME 里找不到 makensis.exe：${envHome}`);
  }

  const installDir = join(CACHE, `nsis-${NSIS_VERSION}`);
  const makensis = join(installDir, 'makensis.exe');
  if (existsSync(makensis)) return makensis;

  const zip = join(CACHE, `nsis-${NSIS_VERSION}.zip`);
  downloadPinned(NSIS_URL, zip, NSIS_SHA256);
  log('解压 NSIS（便携版，保留 Stubs/Include/Plugins 目录结构）…');
  // 先解到临时目录，再整体搬到固定位置；不能直接解到 cache（会清空已缓存的压缩包）
  const staging = join(CACHE, 'nsis-extract');
  extractZip(zip, staging);
  rmSync(installDir, { recursive: true, force: true });
  const unpacked = join(staging, `nsis-${NSIS_VERSION}`);
  cpSync(existsSync(unpacked) ? unpacked : staging, installDir, { recursive: true });
  rmSync(staging, { recursive: true, force: true });
  if (!existsSync(makensis)) fail(`NSIS 包里找不到 ${makensis}`);
  return makensis;
}

function findCsc() {
  const framework = join(process.env.WINDIR ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319');
  const csc = join(framework, 'csc.exe');
  if (!existsSync(csc)) fail(`找不到 .NET Framework 4.x 的 csc.exe：${csc}`);
  return csc;
}

/** 复制目录，跳过不需要进安装包的部分（运行时数据、开发依赖缓存）。 */
function copyTree(from, to, skip = () => false) {
  cpSync(from, to, {
    recursive: true,
    filter: (source) => {
      const rel = relative(from, source).split('\\').join('/');
      if (!rel) return true;
      return !skip(rel);
    },
  });
}

function stagePayload(nodeExe) {
  log(`组装安装目录 → ${relative(ROOT, PAYLOAD)}`);
  rmSync(PAYLOAD, { recursive: true, force: true });
  mkdirSync(join(PAYLOAD, 'node'), { recursive: true });
  mkdirSync(join(PAYLOAD, 'app'), { recursive: true });

  if (!existsSync(nodeExe)) fail(`找不到要内置的 node.exe：${nodeExe}`);
  cpSync(nodeExe, join(PAYLOAD, 'node', 'node.exe'));
  log(`内置运行时 node.exe ${sizeText(statSync(nodeExe).size)}`);

  // 服务端：排除运行时数据目录（用户数据放在 %LOCALAPPDATA%，不能进安装包）
  copyTree(join(ROOT, 'server'), join(PAYLOAD, 'app', 'server'), (rel) => rel === 'data' || rel.startsWith('data/'));
  copyTree(join(ROOT, 'web'), join(PAYLOAD, 'app', 'web'));
  // 市场只带样例包与撤销列表；签名密钥/索引是首次启动生成的运行时数据，不进安装包
  copyTree(join(ROOT, 'market'), join(PAYLOAD, 'app', 'market'), (rel) => (
    rel === 'keys' || rel.startsWith('keys/') || rel === 'index' || rel.startsWith('index/')
  ));
  copyTree(join(ROOT, 'vendor'), join(PAYLOAD, 'app', 'vendor'));
  mkdirSync(join(PAYLOAD, 'app', 'node_modules'), { recursive: true });
  copyTree(join(ROOT, 'node_modules', 'ws'), join(PAYLOAD, 'app', 'node_modules', 'ws'));
  cpSync(join(ROOT, 'package.json'), join(PAYLOAD, 'app', 'package.json'));
}

function writeVersionInfo(version) {
  mkdirSync(GENERATED, { recursive: true });
  const parts = version.split('.').map((item) => (/^\d+$/.test(item) ? Number(item) : 0));
  while (parts.length < 4) parts.push(0);
  const assemblyVersion = parts.join('.');
  const template = (title, description) => `using System.Reflection;

[assembly: AssemblyTitle("${title}")]
[assembly: AssemblyDescription("${description}")]
[assembly: AssemblyCompany("Ghost Assistant")]
[assembly: AssemblyProduct("Ghost Assistant")]
[assembly: AssemblyCopyright("Copyright © Ghost Assistant")]
[assembly: AssemblyVersion("${assemblyVersion}")]
[assembly: AssemblyFileVersion("${assemblyVersion}")]
`;
  const app = join(GENERATED, 'VersionInfo.cs');
  writeFileSync(app, template('幽灵 · AI 管家', '幽灵 · AI 管家 Windows 桌面版'), 'utf8');
  const service = join(GENERATED, 'VersionInfoService.cs');
  writeFileSync(service, template('幽灵 · AI 管家 系统服务', '幽灵 · AI 管家 Windows 后台服务'), 'utf8');
  return { app, service };
}

function compileLauncher(sdk, version) {
  const csc = findCsc();
  const versionInfo = writeVersionInfo(version);
  const common = [
    '/nologo',
    '/platform:x64',
    '/codepage:65001',
    '/optimize+',
    '/debug-',
  ];
  const references = [
    '/reference:System.dll',
    '/reference:System.Core.dll',
    '/reference:System.Drawing.dll',
    '/reference:System.Windows.Forms.dll',
    '/reference:System.ServiceProcess.dll',
    `/reference:${sdk.core}`,
    `/reference:${sdk.winforms}`,
  ];

  // 托盘程序：WebView2 窗口 + 托盘 + 连通性检查
  run(csc, [
    ...common,
    '/target:winexe',
    `/win32icon:${join(ROOT, 'desktop', 'assets', 'ghost.ico')}`,
    `/win32manifest:${join(ROOT, 'desktop', 'launcher', 'App.manifest')}`,
    `/out:${join(PAYLOAD, 'GhostAssistant.exe')}`,
    ...references,
    ...CORE_SOURCES.map((name) => join(ROOT, 'desktop', 'launcher', name)),
    versionInfo.app,
  ]);

  // Windows 服务：只托管 Node，不带界面与 WebView2 依赖
  run(csc, [
    ...common,
    '/target:exe',
    `/win32icon:${join(ROOT, 'desktop', 'assets', 'ghost.ico')}`,
    `/out:${join(PAYLOAD, 'GhostAssistantService.exe')}`,
    '/reference:System.dll',
    '/reference:System.Core.dll',
    '/reference:System.ServiceProcess.dll',
    ...SERVICE_SOURCES.map((name) => join(ROOT, 'desktop', 'launcher', name)),
    versionInfo.service,
  ]);

  cpSync(sdk.core, join(PAYLOAD, 'Microsoft.Web.WebView2.Core.dll'));
  cpSync(sdk.winforms, join(PAYLOAD, 'Microsoft.Web.WebView2.WinForms.dll'));
  cpSync(sdk.loader, join(PAYLOAD, 'WebView2Loader.dll'));
  log('桌面启动器 + Windows 服务编译完成');
}

function buildInstaller(makensis, version, outFile) {
  // makensis 3 要求脚本是 UTF-8 BOM（或 ANSI）；仓库里的源文件保持无 BOM，
  // 这里生成一份带 BOM 的副本再编译，避免编辑器差异导致构建时好时坏。
  const source = readFileSync(join(ROOT, 'desktop', 'installer.nsi'), 'utf8');
  const script = join(GENERATED, 'installer.nsi');
  mkdirSync(GENERATED, { recursive: true });
  writeFileSync(script, `\uFEFF${source}`, 'utf8');

  const args = [
    '/V2',
    `/DAPP_VERSION=${version}`,
    `/DPAYLOAD_DIR=${PAYLOAD}`,
    `/DOUTFILE=${outFile}`,
    `/DASSETS=${join(ROOT, 'desktop', 'assets')}`,
    script,
  ];
  run(makensis, args);
  if (!existsSync(outFile)) fail(`makensis 没有产出 ${outFile}`);
  const info = statSync(outFile);
  const hash = sha256(outFile);
  writeFileSync(`${outFile}.sha256`, `${hash}  ${relative(DIST, outFile)}\n`, 'utf8');
  return { size: info.size, hash };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const version = options.version || pkg.version || '0.0.0';
  const nodeExe = process.env.GHOST_NODE_EXE || process.execPath;
  const outFile = resolve(ROOT, options.out || join('dist', `ghost-assistant-${version}-win-x64-setup.exe`));

  log(`幽灵 · AI 管家 Windows 安装包 ${version}`);
  log(`Node 运行时：${nodeExe}（${process.version}）`);

  const sdk = ensureWebView2Sdk();
  stagePayload(nodeExe);

  if (options.stageOnly) {
    log(`已组装 ${relative(ROOT, PAYLOAD)}（--stage-only，未编译启动器）`);
    return;
  }

  compileLauncher(sdk, version);
  const makensis = ensureNsis();
  const payloadSize = dirSize(PAYLOAD);
  log(`安装目录 ${sizeText(payloadSize)} → 打包中（LZMA 压缩需要一点时间）…`);

  mkdirSync(dirname(outFile), { recursive: true });
  const result = buildInstaller(makensis, version, outFile);

  log('');
  log(`✓ ${relative(ROOT, outFile)}`);
  log(`  大小 ${sizeText(result.size)}（安装后 ${sizeText(payloadSize)}）`);
  log(`  SHA-256 ${result.hash}`);
  log(`  校验文件 ${relative(ROOT, outFile)}.sha256`);
}

function dirSize(dir) {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const child = join(dir, entry.name);
    if (entry.isDirectory()) total += dirSize(child);
    else if (entry.isFile()) total += statSync(child).size;
  }
  return total;
}

main().catch((error) => fail(error?.stack ?? String(error)));
