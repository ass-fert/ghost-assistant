/**
 * 浏览器环境平台实现：没有 GhostShell，所有原生能力都用安全默认值，
 * 让上层模块不需要写 `window.GhostShell?.xxx?.()` 这种散落的判断。
 */

const noop = () => {};

export function createBrowserPlatform() {
  return {
    kind: 'browser',
    isNative: false,

    nativeAvatar: () => false,
    defaultWsUrl: () => '',
    appVersion: () => '',

    /** 浏览器里没有内置服务，连接方式只能是远程。 */
    builtinServer: {
      available: () => false,
      url: () => '',
    },

    setSpeaking: noop,
    setEmotion: noop,
    setParam: noop,
    setModel: noop,
    setModelPath: noop,
    tap: noop,

    startVoiceWatch: noop,
    stopVoiceWatch: noop,
    onVoiceLevel: noop,
    onVoiceEvent: noop,

    /** 浏览器没有原生 TTS 桥：VoiceIO 会退回 Web Speech / 按句长模拟。 */
    tts: null,

    modelImport: {
      supported: false,
      begin: () => false,
      writeChunk: () => false,
      finish: () => '',
      path: () => '',
      remove: noop,
    },

    permissions: {
      supported: false,
      status: () => null,
      requestAll: noop,
      openOverlay: noop,
      openAllFiles: noop,
      requestBackgroundLocation: noop,
      requestBattery: noop,
      openAppSettings: noop,
    },

    kiosk: {
      supported: false,
      enable: () => false,
      disable: noop,
    },
  };
}
