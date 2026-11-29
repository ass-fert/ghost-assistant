/**
 * 应用设置：默认值、localStorage 持久化、模型迁移。
 * 只负责数据，不碰 DOM；UI 通过 actions.updateSettings 改写后由这里落盘。
 */
import { DEFAULT_MODEL_ID, importedModels, listModels, modelOf, registerModel } from '../core/models.js';
import { normalizeSettings } from '../core/settings-schema.js';
import { splitWsUrl } from '../core/ws-url.js';
import { serviceHost } from '../shared/host.js';

export const SETTINGS_KEY = 'ghost.settings.v1';
export const IMPORTED_MODELS_KEY = 'ghost.models.v1';
const MODEL_DEFAULT_KEY = 'ghost.modelDefault.v2';

/**
 * 首次启动的默认连接。
 * 有内置服务的构建（-PghostNode=on）默认走内置，零配置；否则回落到远程并带上默认地址。
 * 地址与令牌仍然分开保存，令牌不再拼进地址。
 */
function defaultConnection(platform) {
  const hasBuiltin = Boolean(platform?.builtinServer?.available?.());
  if (hasBuiltin) return { wsUrl: '', wsToken: '', serverMode: 'builtin' };
  const injected = platform?.defaultWsUrl?.();
  return { ...splitWsUrl(injected || `ws://${serviceHost()}:8899/ws?token=ghost-demo`), serverMode: 'remote' };
}

function readJson(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') ?? fallback;
  } catch {
    return fallback;
  }
}

/** 读取设置、注册已导入模型、执行 2.0 的「缘」迁移，最后校验当前模型可用。 */
export function loadSettings(platform) {
  const stored = readJson(SETTINGS_KEY, {});
  const defaults = defaultConnection(platform);
  // v2 → v3 迁移：旧数据把 token 拼在 wsUrl 里，读取时拆开；新字段缺失时补默认值
  const legacy = splitWsUrl(stored.wsUrl);
  const wsUrl = legacy.wsUrl || defaults.wsUrl;
  // 老用户（存过地址）默认仍是远程，避免升级后悄悄改用内置服务
  const legacyMode = stored.serverMode === 'builtin' || stored.serverMode === 'remote'
    ? stored.serverMode
    : (stored.wsUrl || legacy.wsUrl ? 'remote' : defaults.serverMode);
  const settings = normalizeSettings({
    ...stored,
    serverMode: legacyMode,
    wsUrl,
    wsToken: stored.wsToken || legacy.wsToken || defaults.wsToken,
  });
  // 没有内置能力的构建不能停留在 builtin，否则会去连一个空地址
  if (!platform?.builtinServer?.available?.()) settings.serverMode = 'remote';

  for (const model of readJson(IMPORTED_MODELS_KEY, [])) {
    if (model?.id) registerModel(model);
  }

  try {
    if (!localStorage.getItem(MODEL_DEFAULT_KEY)) {
      // 2.0 起「缘」作为基础形象：老用户从幽灵迁移一次，之后尊重用户选择
      if (settings.modelId === 'ghost') settings.modelId = 'yuan';
      localStorage.setItem(MODEL_DEFAULT_KEY, '1');
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    }
  } catch {
    /* 隐私模式忽略 */
  }

  if (!listModels().some((model) => model.id === settings.modelId)) settings.modelId = DEFAULT_MODEL_ID;
  settings.modelUrl = modelOf(settings.modelId).url;
  return settings;
}

export function persistSettings(settings) {
  try {
    // 落盘前归一化：范围/类型永远合法，避免手改 localStorage 把运行时带崩
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(normalizeSettings(settings)));
  } catch {
    /* 隐私模式忽略 */
  }
}

/** 记录已导入模型（只存 id/name，原生路径由外壳负责）。 */
export function persistImportedModels() {
  const stored = importedModels().map(({ id, name }) => ({ id, name }));
  try {
    localStorage.setItem(IMPORTED_MODELS_KEY, JSON.stringify(stored));
  } catch {
    /* 隐私模式忽略 */
  }
}
