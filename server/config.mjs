/**
 * 进程配置：整个服务端唯一的 process.env 入口。
 *
 * 约定：
 *   - 领域模块（store / agent / bridge / admin / market）不读环境变量，全部由组合根注入；
 *   - 生产模式（GHOST_ENV=production）必须显式提供 TOKEN 与 ADMIN_PASSWORD，
 *     且拒绝演示默认值；
 *   - 端口、目录、LLM 连接都在这里校验，启动失败即退出，不带病运行。
 */
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');

const DEMO_TOKENS = new Set(['', 'ghost-demo']);
const DEMO_PASSWORDS = new Set(['', 'ghost-admin']);
const MIN_PRODUCTION_TOKEN = 16;
const MIN_PRODUCTION_PASSWORD = 12;

function parsePort(raw, fallback, name) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new Error(`${name} 必须是 1-65535 的整数，当前值：${raw}`);
  }
  return value;
}

function parseDir(raw, fallback) {
  const value = String(raw ?? '').trim();
  return resolve(ROOT, value || fallback);
}

/**
 * 监听地址。
 * 桌面条用 0.0.0.0 让平板从局域网接入；Android 内置服务必须收成 127.0.0.1（同机回环，不暴露给局域网）。
 */
function parseHost(raw) {
  const value = String(raw ?? '0.0.0.0').trim() || '0.0.0.0';
  if (!['127.0.0.1', 'localhost', '0.0.0.0', '::1'].includes(value)) {
    throw new Error(`BIND_HOST 只能是 127.0.0.1 / localhost / ::1 / 0.0.0.0，当前值：${value}`);
  }
  return value;
}

function parseMode(env) {
  const raw = String(env.GHOST_ENV ?? env.NODE_ENV ?? 'development').trim().toLowerCase();
  if (!['development', 'test', 'production'].includes(raw)) {
    throw new Error(`GHOST_ENV 只能是 development / test / production，当前值：${raw}`);
  }
  return raw;
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Readonly<object>}
 */
export function loadConfig(env = process.env) {
  const mode = parseMode(env);
  const production = mode === 'production';
  const warnings = [];

  const bridgePort = parsePort(env.BRIDGE_PORT ?? env.PORT, 8899, 'BRIDGE_PORT');
  const adminPort = parsePort(env.ADMIN_PORT, 8090, 'ADMIN_PORT');
  const marketPort = parsePort(env.MARKET_PORT, 8091, 'MARKET_PORT');
  const astrbotPort = parsePort(env.ASTRBOT_PORT, 6185, 'ASTRBOT_PORT');
  if (new Set([bridgePort, adminPort, marketPort, astrbotPort]).size !== 4) {
    throw new Error('BRIDGE_PORT / ADMIN_PORT / MARKET_PORT / ASTRBOT_PORT 不能重复');
  }

  const bridgeToken = String(env.TOKEN ?? (production ? '' : 'ghost-demo')).trim();
  const adminPassword = String(env.ADMIN_PASSWORD ?? (production ? '' : 'ghost-admin'));

  if (production) {
    if (DEMO_TOKENS.has(bridgeToken) || bridgeToken.length < MIN_PRODUCTION_TOKEN) {
      throw new Error(`生产模式必须设置 TOKEN，且至少 ${MIN_PRODUCTION_TOKEN} 个字符、不能使用演示值`);
    }
    if (DEMO_PASSWORDS.has(adminPassword) || adminPassword.length < MIN_PRODUCTION_PASSWORD) {
      throw new Error(`生产模式必须设置 ADMIN_PASSWORD，且至少 ${MIN_PRODUCTION_PASSWORD} 个字符、不能使用演示值`);
    }
  } else {
    if (DEMO_TOKENS.has(bridgeToken)) warnings.push('正在使用演示 TOKEN=ghost-demo，仅限本机调试');
    if (DEMO_PASSWORDS.has(adminPassword)) warnings.push('正在使用演示后台密码=ghost-admin，仅限本机调试');
  }

  const llmDisabled = String(env.LLM_DISABLED ?? '') === '1';
  const llmBaseUrl = String(env.LLM_BASE_URL ?? '').trim();
  const llm =
    llmDisabled || !llmBaseUrl
      ? null
      : {
          baseUrl: llmBaseUrl,
          apiKey: String(env.LLM_API_KEY ?? '').trim(),
          model: String(env.LLM_MODEL ?? 'gpt-4o-mini').trim() || 'gpt-4o-mini',
        };

  // 在线语音（OpenAI 兼容 /audio/speech）：不配置时前端只用本地音色
  const ttsDisabled = String(env.TTS_DISABLED ?? '') === '1';
  const ttsBaseUrl = String(env.TTS_BASE_URL ?? '').trim();
  const tts =
    ttsDisabled || !ttsBaseUrl
      ? null
      : {
          baseUrl: ttsBaseUrl,
          apiKey: String(env.TTS_API_KEY ?? '').trim(),
          model: String(env.TTS_MODEL ?? 'tts-1').trim() || 'tts-1',
        };

  const astrbotMode = String(env.ASTRBOT_MODE ?? 'local').trim().toLowerCase();  if (!['local', 'remote'].includes(astrbotMode)) {
    throw new Error(`ASTRBOT_MODE 只能是 local / remote，当前值：${astrbotMode}`);
  }
  const astrbotBaseUrl = String(env.ASTRBOT_BASE_URL ?? '').trim();
  if (astrbotBaseUrl) {
    let parsed;
    try {
      parsed = new URL(astrbotBaseUrl);
    } catch {
      throw new Error(`ASTRBOT_BASE_URL 不是合法 URL：${astrbotBaseUrl}`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('ASTRBOT_BASE_URL 只支持 http/https');
    }
  }
  const astrbotDashboardHost = String(env.ASTRBOT_DASHBOARD_HOST ?? '127.0.0.1').trim() || '127.0.0.1';
  if (!['127.0.0.1', 'localhost', '0.0.0.0', '::1'].includes(astrbotDashboardHost)) {
    throw new Error('ASTRBOT_DASHBOARD_HOST 只能是 127.0.0.1 / localhost / ::1 / 0.0.0.0');
  }
  const astrbot = Object.freeze({
    enabled: String(env.ASTRBOT_ENABLED ?? '1') !== '0',
    mode: astrbotMode,
    autoStart: String(env.ASTRBOT_AUTO_START ?? '1') !== '0',
    autoInstall: String(env.ASTRBOT_AUTO_INSTALL ?? '0') === '1',
    rootDir: parseDir(env.ASTRBOT_HOME, 'server/data/astrbot'),
    pythonPath: String(env.ASTRBOT_PYTHON ?? '').trim(),
    port: astrbotPort,
    dashboardHost: astrbotDashboardHost,
    baseUrl: astrbotBaseUrl || `http://127.0.0.1:${astrbotPort}`,
    apiKey: String(env.ASTRBOT_API_KEY ?? '').trim(),
    dashboardPassword: String(env.ASTRBOT_DASHBOARD_PASSWORD ?? ''),
    username: String(env.ASTRBOT_USERNAME ?? 'ghost').trim() || 'ghost',
    sessionId: String(env.ASTRBOT_SESSION ?? 'ghost-main').trim() || 'ghost-main',
    requestTimeoutMs: 20000,
    chatTimeoutMs: 120000,
    installMirror: String(env.ASTRBOT_PIP_INDEX ?? '').trim(),
  });

  return Object.freeze({
    mode,
    production,
    root: ROOT,
    bridgePort,
    adminPort,
    marketPort,
    bindHost: parseHost(env.BIND_HOST),
    bridgeToken,
    adminPassword,
    dataDir: parseDir(env.GHOST_DATA_DIR, 'server/data'),
    marketDir: parseDir(env.GHOST_MARKET_DIR, 'market'),
    llm,
    tts,
    astrbot,
    warnings: Object.freeze(warnings),
  });
}
