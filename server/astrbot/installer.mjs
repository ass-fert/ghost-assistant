/**
 * 内嵌 AstrBot 安装器：在数据目录内创建独立 venv，安装内嵌源码所需的依赖，
 * 并完成 `astrbot init`（写入 Dashboard 初始密码）。
 *
 * 设计取舍：
 *   - AstrBot 源码随仓库内嵌在 vendor/astrbot，不 pip 安装 astrbot 包；
 *   - 依赖仍装进 <AstrBot 根目录>/venv，跨平台使用预编译 wheel；
 *   - 安装属于显式动作（后台按钮或 ASTRBOT_AUTO_INSTALL=1），启动主流程不阻塞；
 *   - 只通过参数数组调用外部命令，密码通过子进程环境变量传递，不写进日志。
 */
import { delimiter, join } from 'node:path';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { runCommand } from './exec.mjs';
import { VENDOR_DIR, inspectVendor } from './vendor.mjs';

export const INSTALL_INFO_FILE = 'install.json';
export const MIN_PYTHON = [3, 12];

export function venvDir(rootDir) {
  return join(rootDir, 'venv');
}

export function venvPython(rootDir) {
  return process.platform === 'win32'
    ? join(venvDir(rootDir), 'Scripts', 'python.exe')
    : join(venvDir(rootDir), 'bin', 'python');
}

/** 读取安装标记；不存在或损坏返回 null。 */
export function readInstallInfo(rootDir) {
  const file = join(rootDir, INSTALL_INFO_FILE);
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'));
    return data && typeof data === 'object' ? data : null;
  } catch {
    return null;
  }
}

export function writeInstallInfo(rootDir, info) {
  mkdirSync(rootDir, { recursive: true });
  writeFileSync(join(rootDir, INSTALL_INFO_FILE), JSON.stringify(info, null, 2), 'utf8');
}

/** 让 Python 优先从内嵌源码导入 astrbot。 */
export function pythonPathEnv(vendorDir = VENDOR_DIR, baseEnv = process.env) {
  return [vendorDir, baseEnv.PYTHONPATH].filter(Boolean).join(delimiter);
}

/**
 * 同步检查一个目录里的 AstrBot 状态（不执行 Python，状态接口可高频调用）。
 * @param {string} rootDir
 * @param {{ vendorDir?: string }} [options]
 */
export function inspectInstallation(rootDir, { vendorDir = VENDOR_DIR } = {}) {
  const python = venvPython(rootDir);
  const info = readInstallInfo(rootDir);
  const vendor = inspectVendor(vendorDir);
  const hasVenv = existsSync(python);
  const hasAstrBotRoot = existsSync(join(rootDir, '.astrbot'));
  const installed =
    vendor.present &&
    vendor.hasRequirements &&
    hasVenv &&
    hasAstrBotRoot &&
    Boolean(info?.version) &&
    info.version === vendor.version;
  return {
    rootDir,
    installed,
    hasVenv,
    hasAstrBotRoot,
    python: hasVenv ? python : '',
    version: info?.version ?? '',
    installedAt: info?.installedAt ?? null,
    pythonVersion: info?.pythonVersion ?? '',
    source: info?.source ?? '',
    vendor,
  };
}

async function checkPython(command, prefixArgs = []) {
  try {
    const result = await runCommand(
      command,
      [...prefixArgs, '-c', 'import sys; print(sys.version_info[0], sys.version_info[1], sys.executable)'],
      { timeoutMs: 10000 },
    );
    if (result.code !== 0) return null;
    const parts = result.stdout.trim().split(/\s+/);
    const major = Number(parts[0]);
    const minor = Number(parts[1]);
    if (!Number.isInteger(major) || !Number.isInteger(minor)) return null;
    return {
      command,
      prefixArgs,
      version: `${major}.${minor}`,
      executable: parts.slice(2).join(' ') || command,
      supported: major > MIN_PYTHON[0] || (major === MIN_PYTHON[0] && minor >= MIN_PYTHON[1]),
    };
  } catch {
    return null;
  }
}

/**
 * 查找可用的 Python 3.12+。显式配置优先，其次 py -3.12 / python / python3。
 * @param {string} pythonPath
 */
export async function detectPython(pythonPath = '') {
  const candidates = [];
  const configured = String(pythonPath ?? '').trim();
  if (configured) candidates.push({ command: configured, prefixArgs: [] });
  if (process.platform === 'win32') {
    candidates.push({ command: 'py', prefixArgs: ['-3.12'] });
    candidates.push({ command: 'py', prefixArgs: ['-3'] });
  }
  candidates.push({ command: 'python', prefixArgs: [] });
  candidates.push({ command: 'python3', prefixArgs: [] });

  let fallback = null;
  for (const candidate of candidates) {
    const found = await checkPython(candidate.command, candidate.prefixArgs);
    if (!found) continue;
    if (found.supported) return found;
    fallback ??= found;
  }
  if (fallback) {
    throw new Error(
      `AstrBot 需要 Python ${MIN_PYTHON.join('.')}+，当前探测到 ${fallback.version}。请在配置里填写 Python 3.12+ 路径。`,
    );
  }
  throw new Error('未找到 Python 3.12+。请安装 Python 或在配置里填写解释器路径。');
}

/**
 * 安装（或补齐）内嵌 AstrBot 的依赖与数据目录。重复调用是幂等的。
 *
 * @param {object} options
 * @param {string} options.rootDir
 * @param {string} [options.vendorDir]
 * @param {string} [options.pythonPath]
 * @param {string} [options.mirror]
 * @param {string} options.dashboardPassword
 * @param {(progress: { phase: string, message: string, percent: number }) => void} [options.onProgress]
 * @param {(line: string, stream: string) => void} [options.onLine]
 * @param {AbortSignal} [options.signal]
 */
export async function installAstrBot({
  rootDir,
  vendorDir = VENDOR_DIR,
  pythonPath = '',
  mirror = '',
  dashboardPassword,
  onProgress = null,
  onLine = null,
  signal = null,
} = {}) {
  if (!rootDir) throw new Error('缺少 AstrBot 安装目录');
  if (!dashboardPassword) throw new Error('缺少 Dashboard 初始密码');
  const vendor = inspectVendor(vendorDir);
  if (!vendor.present || !vendor.hasRequirements) {
    throw new Error(`内嵌 AstrBot 源码不完整：${vendorDir}（需要 astrbot/ 与 requirements.txt）`);
  }
  mkdirSync(rootDir, { recursive: true });

  const report = (phase, message, percent) => onProgress?.({ phase, message, percent });
  const info = inspectInstallation(rootDir, { vendorDir });
  if (info.installed) {
    report('done', `AstrBot ${info.version}（内嵌源码）已安装`, 100);
    return info;
  }

  report('python', '探测 Python 3.12+…', 2);
  let python = null;
  if (existsSync(venvPython(rootDir))) {
    python = await checkPython(venvPython(rootDir));
  }
  if (!python) python = await detectPython(pythonPath);
  if (!python.supported) {
    throw new Error(
      `AstrBot 需要 Python ${MIN_PYTHON.join('.')}+，当前虚拟环境是 ${python.version}。请删除 venv 或指定新的解释器。`,
    );
  }
  report('python', `使用 Python ${python.version}（${python.executable}）`, 6);

  if (!existsSync(venvPython(rootDir))) {
    report('venv', '创建独立虚拟环境…', 10);
    const created = await runCommand(
      python.command,
      [...python.prefixArgs, '-m', 'venv', venvDir(rootDir)],
      { timeoutMs: 120000, onLine: (line, stream) => onLine?.(line, stream), signal },
    );
    if (created.code !== 0 || !existsSync(venvPython(rootDir))) {
      throw new Error(`创建 venv 失败：${created.stderr.trim().slice(-500) || `退出码 ${created.code}`}`);
    }
  } else {
    report('venv', '复用已有虚拟环境', 10);
  }

  report('pip', '安装内嵌 AstrBot 的 Python 依赖（首次约数百 MB，请耐心等待）…', 15);
  const pipArgs = ['-m', 'pip', 'install', '--disable-pip-version-check', '--no-input'];
  if (mirror) pipArgs.push('-i', mirror);
  pipArgs.push('-r', vendor.requirements);
  const installed = await runCommand(venvPython(rootDir), pipArgs, {
    timeoutMs: 30 * 60 * 1000,
    onLine: (line, stream) => {
      // pip 输出非常长：只保留进度/错误，避免把“Requirement already satisfied”刷满日志。
      if (!/Collecting |Downloading |Installing collected|Successfully installed|ERROR|error:|WARNING/i.test(line)) return;
      if (/Collecting|Downloading|Installing collected|Successfully installed/i.test(line)) {
        report('pip', line.slice(0, 240), 40);
      }
      onLine?.(line, stream);
    },
    signal,
  });
  if (installed.code !== 0) {
    throw new Error(`依赖安装失败：${installed.stderr.trim().slice(-800) || `退出码 ${installed.code}`}`);
  }

  // 用内嵌源码做一次导入检查，确保运行时不会误用 venv 里可能存在的旧 astrbot 包。
  const importEnv = {
    ASTRBOT_ROOT: rootDir,
    PYTHONPATH: pythonPathEnv(vendorDir),
    PYTHONDONTWRITEBYTECODE: '1',
    PYTHONIOENCODING: 'utf-8',
  };
  const importResult = await runCommand(
    venvPython(rootDir),
    ['-c', 'import astrbot; print(astrbot.__file__)'],
    { timeoutMs: 60000, env: importEnv, signal },
  );
  const importedFrom = importResult.stdout.trim();
  const expectedPrefix = vendor.packageDir;
  const importedVendor =
    process.platform === 'win32'
      ? importedFrom.toLowerCase().startsWith(expectedPrefix.toLowerCase())
      : importedFrom.startsWith(expectedPrefix);
  if (importResult.code !== 0 || !importedVendor) {
    throw new Error(`无法从内嵌源码导入 astrbot：${importedFrom || importResult.stderr.trim().slice(-500)}`);
  }

  report('init', '初始化 AstrBot 数据目录…', 92);
  const env = {
    ASTRBOT_ROOT: rootDir,
    ASTRBOT_DASHBOARD_INITIAL_PASSWORD: dashboardPassword,
    PYTHONPATH: pythonPathEnv(vendorDir),
    PYTHONDONTWRITEBYTECODE: '1',
    PYTHONUNBUFFERED: '1',
    PYTHONIOENCODING: 'utf-8',
  };
  const command = astrbotCommand(rootDir);
  const initResult = await runCommand(command.command, [...command.args, 'init', '-y'], {
    cwd: rootDir,
    env,
    timeoutMs: 180000,
    onLine: (line, stream) => onLine?.(line, stream),
    signal,
  });
  if (initResult.code !== 0 || !existsSync(join(rootDir, '.astrbot'))) {
    throw new Error(`astrbot init 失败：${initResult.stderr.trim().slice(-800) || `退出码 ${initResult.code}`}`);
  }

  const installInfo = {
    version: vendor.version,
    pythonVersion: python.version,
    python: venvPython(rootDir),
    installedAt: new Date().toISOString(),
    rootDir,
    vendorDir,
    source: 'vendored',
  };
  writeInstallInfo(rootDir, installInfo);
  report('done', `AstrBot ${vendor.version}（内嵌源码）安装完成`, 100);
  return { ...inspectInstallation(rootDir, { vendorDir }), ...installInfo };
}

/** 运行内嵌 AstrBot 的命令行：始终用 venv Python + PYTHONPATH 指向 vendor。 */
export function astrbotCommand(rootDir) {
  return { command: venvPython(rootDir), args: ['-m', 'astrbot.cli'] };
}

export default installAstrBot;
