/**
 * Android 外壳平台实现：把 window.GhostShell 的 JNI 桥收拢成一组稳定接口。
 * 只有这个文件知道 GhostShell 的存在，其余模块依赖 platform 抽象。
 */

const call = (target, method, fallback, ...args) => {
  try {
    const fn = target?.[method];
    return typeof fn === 'function' ? fn.apply(target, args) : fallback;
  } catch (error) {
    console.warn(`[platform] GhostShell.${method} failed`, error);
    return fallback;
  }
};

export function createAndroidPlatform(shell = globalThis.GhostShell) {
  return {
    kind: 'android',
    isNative: true,

    nativeAvatar: () => Boolean(call(shell, 'nativeAvatar', false)),
    defaultWsUrl: () => call(shell, 'defaultWsUrl', '') || '',
    appVersion: () => call(shell, 'appVersion', '') || '',

    /** 只有带内置 Node 的构建（-PghostNode=on）才可用；地址含一次性令牌。 */
    builtinServer: {
      available: () => Boolean(call(shell, 'hasBuiltinServer', false)),
      url: () => call(shell, 'builtinWsUrl', '') || '',
    },

    setSpeaking: (active) => call(shell, 'setSpeaking', undefined, Boolean(active)),
    setEmotion: (emotion) => call(shell, 'setEmotion', undefined, emotion ?? 'neutral'),
    setParam: (id, value) => call(shell, 'setParam', undefined, id, Number(value) || 0),
    setModel: (directory) => call(shell, 'setModel', undefined, directory),
    setModelPath: (path) => call(shell, 'setModelPath', undefined, path),
    tap: (x, y) => call(shell, 'tap', undefined, Number(x) || 0.5, Number(y) || 0.5),

    startVoiceWatch: () => call(shell, 'startVoiceWatch', false) !== false,
    stopVoiceWatch: () => call(shell, 'stopVoiceWatch', undefined),

    /** 系统 TTS：WebView 的 SpeechSynthesis 多数为空实现，播报优先走这里。 */
    tts: {
      available: () => Boolean(call(shell, 'ttsAvailable', false)),
      /** 设备已装的中文音色（value 为引擎内音色名，speak 时原样回传）。 */
      voices: () => {
        try {
          const list = JSON.parse(call(shell, 'ttsVoices', '[]'));
          return Array.isArray(list) ? list : [];
        } catch {
          return [];
        }
      },
      speak: (text, rate, voice) =>
        Boolean(call(shell, 'ttsSpeak', false, String(text ?? ''), Number(rate) || 1, String(voice ?? ''))),
      stop: () => call(shell, 'ttsStop', undefined),
      /** 语音包装完后重新枚举音色；返回中文语音是否可用。 */
      reload: () => Boolean(call(shell, 'ttsReloadVoices', false)),
      /** 当前系统 TTS 引擎 {name,label}，用于设置面板显示语音包来源。 */
      engine: () => {
        try {
          const info = JSON.parse(call(shell, 'ttsEngine', '{}'));
          return info && typeof info === 'object' ? info : {};
        } catch {
          return {};
        }
      },
      /** 打开系统语音包管理（安装语音数据 / TTS 设置）。 */
      openVoiceData: () => Boolean(call(shell, 'openTtsVoiceData', false)),
    },

    /** 原生 VAD 回调：包住全局钩子，便于以后换实现而不改调用方。 */
    onVoiceLevel: (handler) => { globalThis.__ghostVoiceLevel = handler; },
    onVoiceEvent: (handler) => { globalThis.__ghostVoice = handler; },

    modelImport: {
      supported: typeof shell?.beginModelImport === 'function',
      begin: (id) => Boolean(call(shell, 'beginModelImport', false, id)),
      writeChunk: (id, relative, base64, append) =>
        Boolean(call(shell, 'writeModelChunk', false, id, relative, base64, append)),
      finish: (id) => call(shell, 'finishModelImport', '', id),
      path: (id) => call(shell, 'importedModelPath', '', id),
      remove: (id) => call(shell, 'deleteImportedModel', undefined, id),
    },

    permissions: {
      supported: typeof shell?.permissionStatus === 'function',
      status: () => {
        try {
          return JSON.parse(call(shell, 'permissionStatus', '{}'));
        } catch {
          return null;
        }
      },
      requestAll: () => call(shell, 'requestAllPermissions', undefined),
      openOverlay: () => call(shell, 'openOverlaySettings', undefined),
      openAllFiles: () => call(shell, 'openAllFilesSettings', undefined),
      requestBackgroundLocation: () => call(shell, 'requestBackgroundLocation', undefined),
      requestBattery: () => call(shell, 'requestBatteryExemption', undefined),
      openAppSettings: () => call(shell, 'openAppSettings', undefined),
    },

    kiosk: {
      supported: typeof shell?.enableKiosk === 'function',
      enable: () => Boolean(call(shell, 'enableKiosk', false)),
      disable: () => call(shell, 'disableKiosk', undefined),
    },
  };
}
