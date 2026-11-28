/** 内置 Live2D 模型目录：Web 与 Android 原生共用同一份 id/目录名。 */
export const MODELS = {
  yuan: {
    id: 'yuan',
    name: '缘',
    dir: 'yuan',
    url: './live2d/yuan/yuan.model3.json',
  },
};

export const DEFAULT_MODEL_ID = 'yuan';

const imported = new Map();

export function registerModel(model) {
  if (model?.id) imported.set(model.id, { source: 'imported', ...model });
}

export function unregisterModel(id) {
  imported.delete(id);
}

export function importedModels() {
  return [...imported.values()];
}

export function listModels() {
  return [...Object.values(MODELS), ...imported.values()];
}

export function modelOf(id) {
  return MODELS[id] ?? imported.get(id) ?? MODELS[DEFAULT_MODEL_ID];
}
