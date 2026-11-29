/**
 * 内嵌 AstrBot 源码定位：唯一知道 vendor/astrbot 布局的模块。
 *
 * Node 侧运行时、安装器、监管器都通过这里取路径，避免各自拼相对路径。
 * 第三方源码不参与 web/server 模块矩阵，由 README 与 docs/MODULES.md 说明边界。
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

/** vendor/astrbot：Python 导入根（其下就是 astrbot/ 包）。 */
export const VENDOR_DIR = resolve(HERE, '..', '..', 'vendor', 'astrbot');
export const VENDOR_PACKAGE_DIR = join(VENDOR_DIR, 'astrbot');
export const VENDOR_VERSION_FILE = join(VENDOR_DIR, 'VERSION');
export const VENDOR_REQUIREMENTS_FILE = join(VENDOR_DIR, 'requirements.txt');
export const VENDOR_DASHBOARD_DIR = join(VENDOR_PACKAGE_DIR, 'dashboard', 'dist');

export function readVendorVersion(vendorDir = VENDOR_DIR) {
  try {
    return readFileSync(join(vendorDir, 'VERSION'), 'utf8').trim();
  } catch {
    return '';
  }
}

/**
 * 检查内嵌源码是否完整（源码、Dashboard 静态资源、依赖清单）。
 * @param {string} [vendorDir]
 */
export function inspectVendor(vendorDir = VENDOR_DIR) {
  const packageDir = join(vendorDir, 'astrbot');
  const version = readVendorVersion(vendorDir);
  const requirements = join(vendorDir, 'requirements.txt');
  return {
    dir: vendorDir,
    present: existsSync(join(packageDir, '__init__.py')),
    packageDir,
    version,
    requirements,
    hasRequirements: existsSync(requirements),
    dashboard: existsSync(join(packageDir, 'dashboard', 'dist')),
    license: existsSync(join(vendorDir, 'LICENSE')),
  };
}

export default inspectVendor;
