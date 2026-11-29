/**
 * AstrBot 自身配置文件的读写：cmd_config.json（带 UTF-8 BOM）。
 *
 * 与运行时分开，便于单测和不启动 Python 进程就验证：
 *   - Dashboard 监听地址/端口写入；
 *   - 把幽灵的 OpenAI 兼容 LLM 配置同步成 AstrBot provider。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const PROVIDER_ID = 'ghost-openai';

export function configPath(rootDir) {
  return join(rootDir, 'data', 'cmd_config.json');
}

/** AstrBot 写出的 JSON 带 BOM，读取时剥离；返回是否带 BOM 以便原样写回。 */
export function readAstrBotConfig(file) {
  const raw = readFileSync(file, 'utf8');
  return { config: JSON.parse(raw.replace(/^\uFEFF/, '')), bom: raw.startsWith('\uFEFF') };
}

export function writeAstrBotConfig(file, config, bom = false) {
  const text = JSON.stringify(config, null, 2);
  writeFileSync(file, bom ? `\uFEFF${text}` : text, 'utf8');
}

/** 读取 Dashboard 用户名；默认 astrbot。 */
export function readDashboardUsername(rootDir) {
  try {
    const { config } = readAstrBotConfig(configPath(rootDir));
    const username = config?.dashboard?.username;
    return typeof username === 'string' && username.trim() ? username.trim() : 'astrbot';
  } catch {
    return 'astrbot';
  }
}

/**
 * 写入 Dashboard 监听地址与端口；文件不存在返回 false。
 * @returns {boolean}
 */
export function applyDashboardBinding({ rootDir, host, port }) {
  const file = configPath(rootDir);
  if (!existsSync(file)) return false;
  const { config, bom } = readAstrBotConfig(file);
  config.dashboard = { ...(config.dashboard ?? {}), host, port };
  writeAstrBotConfig(file, config, bom);
  return true;
}

/**
 * 把幽灵的 LLM 配置 upsert 为 AstrBot 的 ghost-openai provider。
 * @param {object} options
 * @param {string} options.rootDir
 * @param {{ baseUrl: string, apiKey?: string, model?: string }} options.provider
 * @param {number} [options.timeoutSeconds]
 * @returns {boolean} 是否写入
 */
export function syncLlmProvider({ rootDir, provider, timeoutSeconds = 120 }) {
  if (!provider?.baseUrl) return false;
  const file = configPath(rootDir);
  if (!existsSync(file)) return false;
  const { config, bom } = readAstrBotConfig(file);
  const entry = {
    id: PROVIDER_ID,
    provider: 'openai',
    type: 'openai_chat_completion',
    provider_type: 'chat_completion',
    enable: true,
    key: [String(provider.apiKey ?? '')],
    api_base: String(provider.baseUrl),
    model: String(provider.model || 'gpt-4o-mini'),
    timeout: Math.max(30, Math.round(Number(timeoutSeconds) || 120)),
    proxy: '',
    custom_headers: {},
  };
  const list = Array.isArray(config.provider) ? config.provider : [];
  const index = list.findIndex((item) => item?.id === PROVIDER_ID);
  if (index >= 0) list[index] = { ...list[index], ...entry };
  else list.push(entry);
  config.provider = list;
  writeAstrBotConfig(file, config, bom);
  return true;
}

export default { applyDashboardBinding, syncLlmProvider };
