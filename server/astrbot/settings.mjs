/**
 * AstrBot 内置运行时配置：默认值、归一化、校验与脱敏。
 *
 * 这一层只做纯函数计算，不读环境变量、不访问磁盘/网络：
 * 环境变量由 server/config.mjs 读取，持久化由运行时写入 store，调用方显式传入。
 */

export const SETTINGS_KEY = 'astrbot.config';

export const ASTRBOT_MODES = Object.freeze(['local', 'remote']);

export const SECRET_FIELDS = Object.freeze(['apiKey', 'dashboardPassword']);

export const MASK = '******';

/** 配置项白名单；未列出的键一律忽略，避免把 UI 输入写进持久层。 */
export const ASTRBOT_DEFAULTS = Object.freeze({
  enabled: true,
  /** local：由本进程托管 Python AstrBot；remote：连接已有 AstrBot OpenAPI。 */
  mode: 'local',
  autoStart: true,
  /** 首次启动自动安装依赖（较慢）；关闭时由控制台手动安装。 */
  autoInstall: false,
  /** AstrBot 根目录（含 .astrbot/data）；空串表示 <dataDir>/astrbot。 */
  rootDir: '',
  /** 可选 Python 解释器；空串表示自动探测 3.12+。 */
  pythonPath: '',
  /** AstrBot Dashboard / OpenAPI 端口。 */
  port: 6185,
  /** Dashboard 监听地址；默认仅本机，改为 0.0.0.0 才允许局域网访问。 */
  dashboardHost: '127.0.0.1',
  /** remote 模式使用；local 模式留空则按 port 推导。 */
  baseUrl: '',
  /** OpenAPI Key（abk_...）；local 模式由本进程自动创建。 */
  apiKey: '',
  /** AstrBot Dashboard 密码；local 模式自动生成并保存，用于换取 API Key。 */
  dashboardPassword: '',
  /** OpenAPI 调用方的稳定用户名与会话 ID。 */
  username: 'ghost',
  sessionId: 'ghost-main',
  /** 连接/管理请求超时。 */
  requestTimeoutMs: 20000,
  /** 单轮对话超时（AstrBot Agent 可能较慢）。 */
  chatTimeoutMs: 120000,
  /** pip 镜像前缀，例如 https://pypi.tuna.tsinghua.edu.cn/simple 。 */
  installMirror: '',
});

const BOOLEAN_KEYS = new Set(['enabled', 'autoStart', 'autoInstall']);
const INTEGER_KEYS = new Set(['port', 'requestTimeoutMs', 'chatTimeoutMs']);

function toBoolean(value, fallback) {
  if (typeof value === 'boolean') return value;
  if (value === 1 || value === '1' || value === 'true') return true;
  if (value === 0 || value === '0' || value === 'false') return false;
  return fallback;
}

function toInteger(value, fallback) {
  const number = Number(value);
  return Number.isInteger(number) ? number : fallback;
}

/**
 * 规范化 base URL：只允许 http/https，去掉末尾斜杠与查询串。
 * @param {string} raw
 * @param {string} fallback
 */
export function normalizeBaseUrl(raw, fallback = '') {
  const text = String(raw ?? '').trim();
  if (!text) return fallback;
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new Error(`AstrBot 地址不是合法 URL：${text}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('AstrBot 地址只支持 http/https');
  }
  if (url.username || url.password) throw new Error('AstrBot 地址不能包含用户名或密码');
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

/**
 * 合并默认值、环境默认值与用户补丁。
 * 密钥字段收到脱敏占位符时保留原值，表示“不修改”。
 *
 * @param {object} input 用户补丁
 * @param {object} base 默认值（通常来自 server/config.mjs）
 */
export function normalizeSettings(input = {}, base = ASTRBOT_DEFAULTS) {
  const source = input && typeof input === 'object' ? input : {};
  const merged = { ...ASTRBOT_DEFAULTS, ...base };

  for (const key of Object.keys(ASTRBOT_DEFAULTS)) {
    if (!(key in source)) continue;
    const value = source[key];
    if (value === undefined) continue;
    // 密钥字段：留空或收到脱敏占位符都表示“保持原值”，避免误清空。
    if (SECRET_FIELDS.includes(key) && (value === MASK || value === '' || value === null)) continue;
    if (BOOLEAN_KEYS.has(key)) {
      merged[key] = toBoolean(value, merged[key]);
      continue;
    }
    if (INTEGER_KEYS.has(key)) {
      merged[key] = toInteger(value, merged[key]);
      continue;
    }
    merged[key] = typeof value === 'string' ? value.trim() : value;
  }

  merged.mode = ASTRBOT_MODES.includes(merged.mode) ? merged.mode : 'local';
  merged.port = merged.port > 0 ? merged.port : 6185;
  merged.baseUrl = normalizeBaseUrl(
    merged.baseUrl,
    merged.mode === 'local' ? `http://127.0.0.1:${merged.port}` : '',
  );
  if (!merged.username) merged.username = 'ghost';
  if (!merged.sessionId) merged.sessionId = 'ghost-main';
  if (!merged.dashboardHost) merged.dashboardHost = '127.0.0.1';
  if (!merged.requestTimeoutMs) merged.requestTimeoutMs = 20000;
  if (!merged.chatTimeoutMs) merged.chatTimeoutMs = 120000;

  return merged;
}

/**
 * 校验已归一化的配置；失败抛中文错误，直接回显到后台表单。
 * @param {ReturnType<typeof normalizeSettings>} settings
 */
export function validateSettings(settings) {
  if (!ASTRBOT_MODES.includes(settings.mode)) {
    throw new Error('AstrBot 模式只能是 local / remote');
  }
  if (!Number.isInteger(settings.port) || settings.port < 1 || settings.port > 65535) {
    throw new Error('AstrBot 端口必须是 1-65535 的整数');
  }
  if (!['127.0.0.1', 'localhost', '0.0.0.0', '::1'].includes(settings.dashboardHost)) {
    throw new Error('AstrBot Dashboard 监听地址只能是 127.0.0.1 / localhost / ::1 / 0.0.0.0');
  }
  if (settings.mode === 'remote' && !settings.baseUrl) {
    throw new Error('远程模式必须填写 AstrBot 地址，例如 http://192.168.1.10:6185');
  }
  if (settings.requestTimeoutMs < 1000 || settings.requestTimeoutMs > 120000) {
    throw new Error('请求超时必须在 1-120 秒之间');
  }
  if (settings.chatTimeoutMs < 5000 || settings.chatTimeoutMs > 600000) {
    throw new Error('对话超时必须在 5-600 秒之间');
  }
  if (settings.rootDir && /(^|[\\/])\.\.([\\/]|$)/.test(settings.rootDir)) {
    throw new Error('AstrBot 根目录不能包含 ..');
  }
  if (settings.pythonPath && /[\r\n]/.test(settings.pythonPath)) {
    throw new Error('Python 路径不合法');
  }
  if (settings.installMirror && !/^https?:\/\//.test(settings.installMirror)) {
    throw new Error('pip 镜像必须是 http/https 地址');
  }
  if (settings.username && !/^[A-Za-z0-9_.:@-]{1,64}$/.test(settings.username)) {
    throw new Error('AstrBot 用户名只能包含字母、数字与 _ . : @ -');
  }
  if (settings.sessionId && !/^[A-Za-z0-9_.:-]{1,128}$/.test(settings.sessionId)) {
    throw new Error('会话 ID 只能包含字母、数字与 _ . : -');
  }
  return settings;
}

/**
 * 后台/前端可读的配置：密钥脱敏，同时给出是否已配置。
 * @param {object} settings
 */
export function publicSettings(settings) {
  const output = { ...settings };
  for (const key of SECRET_FIELDS) {
    const value = String(settings[key] ?? '');
    output[key] = value ? MASK : '';
  }
  output.hasApiKey = Boolean(settings.apiKey);
  output.hasDashboardPassword = Boolean(settings.dashboardPassword);
  return output;
}

/** 判断本次补丁是否真的修改了影响连接方式的字段。 */
export function connectionFingerprint(settings) {
  return [
    settings.mode,
    settings.rootDir,
    settings.pythonPath,
    settings.port,
    settings.dashboardHost,
    settings.baseUrl,
  ].join('|');
}

export default normalizeSettings;
