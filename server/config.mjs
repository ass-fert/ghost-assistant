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
  if (new Set([bridgePort, adminPort, marketPort]).size !== 3) {
    throw new Error('BRIDGE_PORT / ADMIN_PORT / MARKET_PORT 不能重复');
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

  return Object.freeze({
    mode,
    production,
    root: ROOT,
    bridgePort,
    adminPort,
    marketPort,
    bridgeToken,
    adminPassword,
    dataDir: parseDir(env.GHOST_DATA_DIR, 'server/data'),
    marketDir: parseDir(env.GHOST_MARKET_DIR, 'market'),
    llm,
    warnings: Object.freeze(warnings),
  });
}
