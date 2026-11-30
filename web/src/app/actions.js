/**
 * 用户动作层：把「点发送 / 按麦克风 / 改设置 / 切模型 / 导入模型 / 重连」
 * 从 main.js 的装配代码里独立出来，依赖全部通过参数注入。
 */
import { listModels, modelOf, registerModel } from '../core/models.js';
import { importModelZip } from '../core/model-import.js';
import { DIALOG, UPLINK } from '../core/protocol.js';
import { SETTINGS_VERSION, normalizeSettings } from '../core/settings-schema.js';
import { subtitleClass } from './runtime-presets.js';
import { persistImportedModels, persistSettings } from './settings.js';
import { pairWithCode } from './pairing.js';

export function createActions({
  store,
  client,
  voice,
  avatar,
  toast,
  platform,
  chat,
  db = null,
  voiceWatch,
  onModelChanged = () => {},
  onSettingsApplied = () => {},
}) {
  /**
   * 设置变化后统一应用：字幕/维护模式的 body class、形象状态，
   * 以及注入的运行时接线（重连参数、采样周期、沙盒超时等）。
   */
  function applySettings() {
    const { settings } = store.get();
    document.body.classList.toggle('no-subtitles', !settings.subtitles);
    document.body.classList.toggle('maintenance', settings.maintenance);
    // 字幕字号只由 body class 驱动，避免每个组件各算一遍
    document.body.classList.remove('subtitle-small', 'subtitle-large');
    const sizeClass = subtitleClass(settings.subtitleSize);
    if (sizeClass) document.body.classList.add(sizeClass);
    avatar.setMaintenance(settings.maintenance);
    onSettingsApplied(settings);
  }

  function updateSettings(patch) {
    // 归一化在 persistSettings 与这里各做一次：UI 传入的原始值不会漏出范围
    const next = normalizeSettings({ ...store.get().settings, ...patch });
    store.set({ settings: next });
    persistSettings(next);
    applySettings();
    return next;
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
    if (enabled) {
      if (!platform.isNative) {
        // 浏览器没有原生 VAD，写 true 只会让设置页显示一个并不会发生的「持续聆听」
        updateSettings({ voiceWatch: false });
        toast('持续聆听需要 Android 应用的麦克风权限', 'warn', 4200);
        return false;
      }
      // 先确认原生 VAD 真的起来了，再写设置；否则界面会显示已开启但实际没有在听
      const started = platform.startVoiceWatch();
      if (started === false) {
        updateSettings({ voiceWatch: false });
        toast('需要麦克风权限，请在系统设置中允许', 'warn');
        return false;
      }
      updateSettings({ voiceWatch: true });
      toast('持续聆听已开启');
      return true;
    }
    platform.stopVoiceWatch();
    updateSettings({ voiceWatch: false });
    toast('持续聆听已关闭');
    return true;
  }

  /** @returns {Promise<boolean>} 失败时返回 false，调用方据此回滚下拉框。 */
  async function setModel(id) {
    const model = modelOf(id);
    if (!model) {
      toast('模型不存在', 'warn');
      return false;
    }
    try {
      if (model.source === 'imported') {
        if (!platform.isNative) {
          toast('导入的模型只支持 Android 原生渲染', 'warn', 4200);
          return false;
        }
        const path = platform.modelImport.path(model.id);
        if (!path) {
          toast('模型文件不存在，请重新导入', 'warn');
          return false;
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
      return true;
    } catch (error) {
      toast(`切换形象失败：${error.message}`, 'warn', 5200);
      return false;
    }
  }

  async function importModel(file) {
    if (!file) return false;
    if (!platform.isNative) {
      toast('导入模型需要在 Android 应用内使用', 'warn', 4200);
      return false;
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
      const switched = await setModel(result.id);
      if (switched) toast(`模型「${result.name}」导入成功`, 'info', 3200);
      return switched;
    } catch (error) {
      toast(`导入失败：${error.message}`, 'warn', 6000);
      return false;
    }
  }

  function reconnect() {
    store.set({ connection: 'connecting' });
    client.reconnectNow();
  }

  /**
   * 用后台生成的 6 位配对码换本机令牌，成功后写回设置并重连。
   * 失败只提示，不改动已有令牌（避免把能用的连接弄坏）。
   */
  async function pair(code) {
    const { settings } = store.get();
    const wsUrl = String(settings.wsUrl ?? '').trim();
    if (!wsUrl) {
      toast('请先填写服务器地址', 'warn');
      return null;
    }
    try {
      const result = await pairWithCode({ wsUrl, code });
      updateSettings({ wsToken: result.token, serverMode: 'remote' });
      reconnect();
      toast(`配对成功：${result.device?.name ?? '这台平板'}`);
      return result;
    } catch (error) {
      toast(`配对失败：${error.message}`, 'warn', 5200);
      return null;
    }
  }

  /* ---------------- 开发者选项的维护动作 ---------------- */

  /** 把所有可调参数恢复默认，保留连接地址/令牌与当前形象。 */
  function resetTunables() {
    const current = store.get().settings;
    const next = updateSettings(normalizeSettings({
      wsUrl: current.wsUrl,
      wsToken: current.wsToken,
      modelId: current.modelId,
      modelUrl: current.modelUrl,
    }));
    toast('已恢复默认参数');
    return next;
  }

  /** 导出当前设置为 JSON（附带连接状态），方便贴到 issue 或做备份。 */
  function exportSettings() {
    const payload = {
      app: 'ghost-assistant',
      settingsVersion: SETTINGS_VERSION,
      exportedAt: new Date().toISOString(),
      connection: store.get().connection,
      settings: store.get().settings,
    };
    try {
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `ghost-settings-${Date.now()}.json`;
      anchor.style.display = 'none';
      // 部分浏览器要求锚点在文档里才会触发下载
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      toast('设置已导出');
    } catch (error) {
      toast(`导出失败：${error.message}`, 'warn', 5000);
    }
  }

  /** 清空本机 IndexedDB（设备/历史/对话/规则），随后重新加载。 */
  async function clearLocalData() {
    if (!db?.clearAll) {
      toast('当前环境不支持清空本地数据', 'warn');
      return false;
    }
    await db.clearAll();
    toast('本地数据已清空，正在重新加载…', 'info', 2400);
    setTimeout(() => window.location.reload(), 700);
    return true;
  }

  return {
    submitText,
    toggleMic,
    updateSettings,
    setVoiceWatch,
    setModel,
    importModel,
    reconnect,
    pair,
    applySettings,
    resetTunables,
    exportSettings,
    clearLocalData,
  };
}
