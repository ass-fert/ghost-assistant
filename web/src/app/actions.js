/**
 * 用户动作层：把「点发送 / 按麦克风 / 改设置 / 切模型 / 导入模型 / 重连」
 * 从 main.js 的装配代码里独立出来，依赖全部通过参数注入。
 */
import { DEFAULT_MODEL_ID, importedModels, listModels, modelOf, registerModel } from '../core/models.js';
import { importModelZip } from '../core/model-import.js';
import { DIALOG, UPLINK } from '../core/protocol.js';
import { persistImportedModels, persistSettings } from './settings.js';

export function createActions({
  store,
  client,
  voice,
  avatar,
  toast,
  platform,
  chat,
  voiceWatch,
  onModelChanged = () => {},
}) {
  /** 设置变化后统一应用：字幕、维护模式的 body class 与形象状态。 */
  function applySettings() {
    const { settings } = store.get();
    document.body.classList.toggle('no-subtitles', !settings.subtitles);
    document.body.classList.toggle('maintenance', settings.maintenance);
    avatar.setMaintenance(settings.maintenance);
  }

  function updateSettings(patch) {
    const next = { ...store.get().settings, ...patch };
    store.set({ settings: next });
    persistSettings(next);
    applySettings();
  }

  function submitText(text) {
    if (store.get().connection !== 'online') {
      toast('尚未连接 AstrBot，设备仍可在右侧本地控制', 'warn');
      return;
    }
    chat.push('user', text, { kind: 'user' });
    store.set({ dialog: DIALOG.THINKING });
    avatar.playMotion('nod');
    client.send({ type: UPLINK.ASR_RESULT, text, isFinal: true });
  }

  function toggleMic() {
    if (store.get().dialog === DIALOG.LISTENING) {
      voice.stopListening();
      return;
    }
    if (!voice.asrSupported) {
      toast('当前浏览器不支持语音识别，直接用下方输入吧');
      document.getElementById('ask-input')?.focus();
      return;
    }
    voice.listen().then((text) => {
      if (text) submitText(text);
      else store.set({ dialog: DIALOG.IDLE });
      voiceWatch.resume();
    });
  }

  function setVoiceWatch(enabled) {
    updateSettings({ voiceWatch: Boolean(enabled) });
    if (enabled) {
      const started = platform.startVoiceWatch();
      if (started === false) toast('需要麦克风权限，请在系统设置中允许', 'warn');
      else toast('持续聆听已开启');
    } else {
      platform.stopVoiceWatch();
      toast('持续聆听已关闭');
    }
  }

  async function setModel(id) {
    const model = modelOf(id);
    if (!model) {
      toast('模型不存在', 'warn');
      return;
    }
    if (model.source === 'imported') {
      if (!platform.isNative) {
        toast('导入的模型只支持 Android 原生渲染', 'warn', 4200);
        return;
      }
      const path = platform.modelImport.path(model.id);
      if (!path) {
        toast('模型文件不存在，请重新导入', 'warn');
        return;
      }
      platform.setModelPath(path);
    } else if (platform.isNative) {
      platform.setModel(model.dir);
    } else {
      await avatar.switchModel(model.url);
    }
    updateSettings({ modelId: id, modelUrl: model.url ?? '' });
    onModelChanged();
    toast(`已切换形象：${model.name}`);
  }

  async function importModel(file) {
    if (!file) return;
    if (!platform.isNative) {
      toast('导入模型需要在 Android 应用内使用', 'warn', 4200);
      return;
    }
    toast(`正在导入「${file.name}」…`, 'info', 3000);
    try {
      const buffer = await file.arrayBuffer();
      const result = await importModelZip(buffer, file.name, {
        existingIds: listModels().map((model) => model.id),
        target: platform.modelImport,
        onProgress: (done, total) => {
          if (done === total) toast(`解析完成，共 ${total} 个文件`, 'info', 1600);
        },
      });
      registerModel({ id: result.id, name: result.name });
      persistImportedModels();
      await setModel(result.id);
      toast(`模型「${result.name}」导入成功`, 'info', 3200);
    } catch (error) {
      toast(`导入失败：${error.message}`, 'warn', 6000);
    }
  }

  function reconnect() {
    store.set({ connection: 'connecting' });
    client.reconnectNow();
  }

  return {
    submitText,
    toggleMic,
    updateSettings,
    setVoiceWatch,
    setModel,
    importModel,
    reconnect,
    applySettings,
  };
}
