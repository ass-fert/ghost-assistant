/**
 * 应用设置：默认值、localStorage 持久化、模型迁移。
 * 只负责数据，不碰 DOM；UI 通过 actions.updateSettings 改写后由这里落盘。
 */
import { DEFAULT_MODEL_ID, importedModels, listModels, modelOf, registerModel } from '../core/models.js';
import { serviceHost } from '../shared/host.js';

export const SETTINGS_KEY = 'ghost.settings.v1';
export const IMPORTED_MODELS_KEY = 'ghost.models.v1';
const MODEL_DEFAULT_KEY = 'ghost.modelDefault.v2';

function defaultWsUrl(platform) {
  const injected = platform?.defaultWsUrl?.();
  if (injected) return injected;
  return `ws://${serviceHost()}:8899/ws?token=ghost-demo`;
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
  const settings = {
    wsUrl: defaultWsUrl(platform),
    autoSpeak: true,
    subtitles: true,
    maintenance: false,
    voiceWatch: false,
    modelId: DEFAULT_MODEL_ID,
    ...readJson(SETTINGS_KEY, {}),
  };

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
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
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
