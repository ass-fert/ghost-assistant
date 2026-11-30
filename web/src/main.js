/**
 * 组合根（composition root）。
 *
 * 这里只做三件事：
 *   1. 创建平台适配层、读取设置、初始化存储；
 *   2. 按依赖顺序装配领域模块与界面模块；
 *   3. 启动连接与形象。
 *
 * 具体行为拆分在：
 *   app/      设置、会话记录、播报、下行、后台 RPC、告警接线
 *   ui/       首页壳层、设备面板、设置弹层、确认框、toast
 *   pages/    控制台各标签页
 *   core/     协议、存储、家居、语音、形象、插件、市场
 *   platform/ 浏览器 / Android 外壳差异
 */
import { createStore } from './core/bus.js';
import { BridgeClient } from './core/client.js';
import { HomeController } from './core/home.js';
import { VoiceIO } from './core/voice.js';
import { Avatar } from './core/avatar.js';
import { NativeAvatar } from './core/native-avatar.js';
import { classifyTouch, localReaction } from './core/touch.js';
import { createUI } from './ui/index.js';
import { createToast } from './ui/toast.js';
import { createConfirmDialog } from './ui/dialog.js';
import { DIALOG, UPLINK, toEntity } from './core/protocol.js';
import { db } from './core/db.js';
import { PluginManager } from './core/plugins/index.js';
import { MarketClient } from './core/market.js';
import { createConsole } from './pages/console/index.js';
import { MODELS, DEFAULT_MODEL_ID, modelOf } from './core/models.js';
import { createPlatform } from './platform/index.js';
import { loadSettings } from './app/settings.js';
import { createChatLog } from './app/chat-log.js';
import { createSpeechQueue } from './app/speech.js';
import { createActions } from './app/actions.js';
import { createDownlinkHandler } from './app/downlink.js';
import { createAdminRpc } from './app/admin-rpc.js';
import { createVoiceWatch } from './app/voice-watch.js';
import { createAlertsRuntime } from './app/alerts-engine.js';
import { wireDeviceSync } from './app/device-sync.js';
import { seedTrustKeys } from './app/trust-keys.js';
import { createLlmConfig } from './app/llm-config.js';
import { createTtsConfig } from './app/tts-config.js';
import { createLogBuffer } from './core/log-buffer.js';
import { createKeepAwake } from './app/keep-awake.js';
import { buildWsUrl } from './core/ws-url.js';
import {
  alertOptionsOf,
  avatarTuningOf,
  retentionOf,
  SANDBOX_TIMEOUT_MS,
  sensorOptionsOf,
  timingOf,
  voiceOptionsOf,
} from './app/runtime-presets.js';
import { serviceHost } from './shared/host.js';

/* ------------------------------------------------------------------ */
/* 1. 平台、设置、存储、日志                                           */
/* ------------------------------------------------------------------ */
const platform = createPlatform();
const settings = loadSettings(platform);
const logs = createLogBuffer({ source: 'app' });
const keepAwake = createKeepAwake();

// 运行日志要能解释「界面上的异常」：脚本错误与未处理拒绝都进环形缓冲
window.addEventListener('error', (event) => {
  logs.error('window', event.message || '脚本错误', {
    file: event.filename,
    line: event.lineno,
    column: event.colno,
  });
});
window.addEventListener('unhandledrejection', (event) => {
  logs.error('window', '未处理的 Promise 拒绝', {
    error: String(event.reason?.message ?? event.reason),
  });
});

const nativeMode = platform.nativeAvatar()
  || new URLSearchParams(location.search).get('native') === '1';

// 浏览器没有文件系统权限，导入的模型回退到内置模型
if (!nativeMode && modelOf(settings.modelId).source === 'imported') {
  settings.modelId = DEFAULT_MODEL_ID;
  settings.modelUrl = modelOf(DEFAULT_MODEL_ID).url;
}
if (nativeMode) document.body.classList.add('native-avatar');

await db.init().catch((error) => console.error('[db]', error));
await seedTrustKeys(db);

const savedDevices = await db.listDevices().catch(() => []);
const savedChat = await db.listChat({ limit: 40 }).catch(() => []);
const savedRules = await db.listAlertRules().catch(() => []);

const store = createStore({
  connection: 'connecting',
  dialog: DIALOG.IDLE,
  devices: [],
  messages: savedChat.map((entry, index) => ({
    id: entry.id ?? `h${index}`,
    role: entry.role,
    text: entry.text,
    ts: entry.ts,
  })),
  settings,
  alerts: [],
});

const chat = createChatLog({ store, db, savedChat });

/* ------------------------------------------------------------------ */
/* 2. 形象（浏览器 Web 运行时 / Android 原生 Cubism）                   */
/* ------------------------------------------------------------------ */
let client = null;

const boot = document.createElement('div');
boot.className = 'boot';
boot.innerHTML = '<span class="boot-dot"></span><span>幽灵正在醒来</span>';
document.body.appendChild(boot);

const avatar = nativeMode
  ? new NativeAvatar(platform)
  : new Avatar({
    modelUrl: settings.modelUrl,
    tuning: avatarTuningOf(settings),
    onTap: (pos) => {
      // 先本地反应（同一帧），再把区域带给服务端挑台词。
      const zone = classifyTouch(pos);
      const reaction = localReaction(zone);
      avatar.playMotion(reaction.motion);
      avatar.setEmotion(reaction.emotion);
      window.setTimeout(() => avatar.setEmotion('neutral'), 1400);
      client?.send({ type: UPLINK.LIVE2D_TAP, pos, zone });
    },
    onReady: () => {
      boot.classList.add('done');
      window.setTimeout(() => boot.remove(), 600);
    },
  });

if (nativeMode) {
  setTimeout(() => {
    boot.classList.add('done');
    setTimeout(() => boot.remove(), 600);
  }, 900);
  document.addEventListener('pointerdown', (event) => {
    if (event.target.closest('.home-panel, .dock, .topbar, .sheet, .console, .plugin-page, .confirm')) return;
    const pos = {
      x: Number((event.clientX / window.innerWidth).toFixed(3)),
      y: Number((event.clientY / window.innerHeight).toFixed(3)),
    };
    const zone = classifyTouch(pos);
    const reaction = localReaction(zone);
    avatar.tap(pos.x, pos.y);
    avatar.playMotion(reaction.motion);
    avatar.setEmotion(reaction.emotion);
    window.setTimeout(() => avatar.setEmotion('neutral'), 1400);
    client?.send({ type: UPLINK.LIVE2D_TAP, pos, zone });
  });
}

const avatarCanvas = document.getElementById('stage');
function startAvatar() {
  if (nativeMode) return;
  if (!avatar.modelUrl) avatar.modelUrl = MODELS.yuan.url;
  avatar.init(avatarCanvas).catch((error) => {
    console.error(error);
    boot.innerHTML = '<span>形象加载失败，界面仍可使用</span>';
    setTimeout(() => boot.remove(), 2600);
  });
}

/* ------------------------------------------------------------------ */
/* 3. 语音与家居                                                       */
/* ------------------------------------------------------------------ */
const micButton = document.getElementById('mic');
// 在线语音客户端在连接建立后才装配；VoiceIO 先拿一个懒引用，避免连接前调用空对象
let tts = null;
const onlineVoice = {
  available: () => (tts ? tts.available() : true),
  synthesize: (text, voice) => {
    if (!tts) return Promise.reject(new Error('尚未连接服务端'));
    return tts.synthesize(text, voice);
  },
};
const voice = new VoiceIO({
  options: voiceOptionsOf(settings),
  tts: platform.tts,
  online: onlineVoice,
  onState: (state) => store.set({ dialog: state }),
  onPartial: (text) => {
    const input = document.getElementById('ask-input');
    if (input) input.value = text;
  },
  onLevel: (level) => {
    micButton?.style.setProperty('--level', String(level));
    micButton?.classList.toggle('voice-active', level > store.get().settings.micLevelThreshold);
  },
});

const home = new HomeController({
  options: sensorOptionsOf(settings),
  onChange: (devices) => store.set({ devices }),
  onPublish: (note, device) => {
    if (device) client?.send(toEntity(device));
    if (note) chat.push('assistant', note, { fresh: true, kind: 'note' });
  },
  onNeedConfirm: async ({ device, cmd }) => {
    const action = cmd.state === 'unlocked' ? '开锁' : cmd.state === 'locked' ? '上锁' : '操作';
    return ui.requestConfirm({
      title: `确认${action}`,
      text: `${device.extra.name}属于高安全设备。按照安全约定，任何来源的指令都需要你在屏幕上二次确认。`,
      okLabel: `确认${action}`,
    });
  },
  onRiskResult: (toolCallId, accepted) => {
    client?.send({ type: UPLINK.RISK_CONFIRM, toolCallId, accept: accepted });
  },
  onAlert: (alert) => {
    store.set({ alerts: [...store.get().alerts, alert] });
    client?.send({
      type: UPLINK.ALERT,
      deviceId: alert.deviceId,
      msg: alert.msg,
      severity: alert.severity === 'warn' ? 'warning' : alert.severity,
      threshold: alert.threshold,
      ts: Date.now(),
    });
    ui.toast(alert.msg, 'warn', 4200);
    avatar.setEmotion('worried');
    avatar.playMotion('tilt');
  },
  onSensor: (payload) => client?.send(payload),
  onSample: (sample) => {
    db.appendSensor(sample).catch(() => {});
    if (sample.deviceId === 'sensor_living_01') {
      if (sample.field === 'temp') alerts.ingest('sensor_living_01', 'value', sample.value, sample.ts);
      if (sample.field === 'humidity') alerts.ingest('sensor_living_01', 'humidity', sample.value, sample.ts);
    }
  },
});

if (savedDevices.length) home.hydrate(savedDevices);
store.set({ devices: home.list() });

/* ------------------------------------------------------------------ */
/* 4. WebSocket（下行处理器稍后注入）                                  */
/* ------------------------------------------------------------------ */
let fallbackTried = false;
let handleDownlink = () => {};

client = new BridgeClient({
  getUrl: () => {
    const { settings } = store.get();
    // 内置服务：地址由外壳托管（含一次性令牌），不走用户填的 wsUrl
    if (settings.serverMode === 'builtin') {
      const builtin = platform.builtinServer?.url?.();
      if (builtin) return builtin;
    }
    return buildWsUrl(settings);
  },
  timing: timingOf(settings),
  onStatus: (status) => {
    const was = store.get().connection;
    store.set({ connection: status });
    if (status === 'online') {
      home.publishAll(client);
      client.send(home.sensorPayload());
      logs.info('ws', '已连接服务端');
      llm.refresh().catch(() => {});
      tts?.refresh().catch(() => {});
      if (was !== 'online') ui.toast('已连接 AstrBot');
    } else if (status === 'offline' && was === 'online') {
      logs.warn('ws', '连接中断，等待重连');
      ui.toast('连接中断，正在重连', 'warn');
      store.set({ dialog: DIALOG.IDLE });
    }
    // 模拟器环境 10.0.2.2 偶发不可达时，回退到 adb reverse 的 127.0.0.1（只对远程模式有意义）
    if (status === 'offline' && !fallbackTried && store.get().settings.serverMode !== 'builtin'
      && store.get().settings.wsUrl.includes('10.0.2.2')) {
      fallbackTried = true;
      const next = store.get().settings.wsUrl.replace('10.0.2.2', '127.0.0.1');
      setTimeout(() => actions.updateSettings({ wsUrl: next }), 300);
      setTimeout(() => client.reconnectNow(), 800);
    }
  },
  onEvent: (message) => {
    // 在线语音与 LLM 配置响应先按 requestId 认领，其余交下行分发
    if (tts?.handle(message)) return;
    if (llm.handle(message)) return;
    handleDownlink(message);
  },
  onLog: (message) => {
    logs.info('ws', message);
    console.info('[ws]', message);
  },
});

const llm = createLlmConfig({ client });
tts = createTtsConfig({ client });

/* ------------------------------------------------------------------ */
/* 5. 插件与市场                                                       */
/* ------------------------------------------------------------------ */
const plugins = new PluginManager({
  db,
  sandboxTimeoutMs: SANDBOX_TIMEOUT_MS,
  getDevice: (id) => home.get(id),
  listDevices: () => home.list(),
  applyDeviceCommand: (deviceId, cmd, meta) => home.applyRemote({ deviceId, cmd, ...meta }),
  publishDevice: (device) => client.send(toEntity(device)),
  onAlert: (alert) => {
    store.set({ alerts: [...store.get().alerts, alert] });
    ui.toast(alert.msg, 'warn', 4200);
  },
  onEvent: (event) => {
    const line = `插件事件 ${event.type}${event.id ? ` · ${event.id}` : ''}`;
    if (event.type === 'error') logs.error('plugin', line, event);
    else logs.info('plugin', line);
    console.info('[plugins]', event.type, event.id ?? '');
    // 安装 / 启停 / 卸载都会影响面板栏，交给 host 重新解析（自带与下载共用一栏）
    if (['installed', 'uninstalled', 'updated'].includes(event.type)) {
      ui?.panels?.refresh?.().catch?.(() => {});
    }
  },
  toast: (message) => ui.toast(message, 'warn', 5000),
});
await plugins.init();

let marketBase = (await db.getConfig('marketUrl', '')) || `http://${serviceHost()}:8091`;
const market = new MarketClient({
  getBaseUrl: () => marketBase,
  db,
  plugins,
  onLog: (message) => console.info('[market]', message),
});

/* ------------------------------------------------------------------ */
/* 6. UI 与服务对象                                                    */
/* ------------------------------------------------------------------ */
const toast = createToast();
const dialog = createConfirmDialog();
const voiceWatch = createVoiceWatch({ store, platform });

const actions = createActions({
  store,
  client,
  voice,
  avatar,
  toast,
  platform,
  chat,
  db,
  voiceWatch,
  onModelChanged: () => ui.refreshModels(),
  onSettingsApplied: (next) => applyRuntimeSettings(next),
});

const ui = createUI({ store, home, actions, toast, dialog, platform, llm, tts, logs, voice, plugins, db });
// 原生从系统语音设置返回时会重读音色并调用这个钩子，刷新设置面板里的本地音色列表
globalThis.__ghostTtsVoicesChanged = () => ui.refreshVoiceOptions?.();

const speech = createSpeechQueue({
  store,
  avatar,
  voice,
  platform,
  onIdle: () => voiceWatch.resume(),
});

/**
 * 设置变化的运行时接线：所有模块的 configure 都摆在这里。
 * 数值含义由 app/runtime-presets.js 统一解释，UI 只负责写入设置。
 */
let appliedRetentionPreset = settings.retentionPreset;

function applyRuntimeSettings(next) {
  client?.configure?.(timingOf(next));
  avatar?.configure?.(avatarTuningOf(next));
  voice?.configure?.(voiceOptionsOf(next));
  home?.configure?.(sensorOptionsOf(next));
  alertsRuntime?.configure?.(alertOptionsOf());
  keepAwake.configure(Boolean(next.keepAwake));

  // 控制台可以保存自定义保留天数；一旦用户在设置里改了保留预设，
  // 预设重新成为唯一权威，清掉自定义覆盖，避免两边长期打架。
  if (next.retentionPreset !== appliedRetentionPreset) {
    appliedRetentionPreset = next.retentionPreset;
    db.setConfig({ retention: undefined }).catch(() => {});
  }
}

/* ------------------------------------------------------------------ */
/* 7. 告警与持久化                                                     */
/* ------------------------------------------------------------------ */
const alertsRuntime = createAlertsRuntime({
  store,
  db,
  home,
  client,
  ui,
  avatar,
  chat,
  savedRules,
  options: alertOptionsOf(settings),
});
const { alerts } = alertsRuntime;

wireDeviceSync({ store, db, alerts, onChange: () => ui.update() });

/* ------------------------------------------------------------------ */
/* 8. 控制台、后台 RPC                                                 */
/* ------------------------------------------------------------------ */
const consoleUi = createConsole({
  db,
  home,
  plugins,
  market,
  alerts,
  ui,
  actions,
  panels: ui.panels,
});

const adminRpc = createAdminRpc({
  store,
  db,
  home,
  plugins,
  market,
  alerts,
  actions,
  client,
  getMarketBase: () => market.baseUrl,
});

handleDownlink = createDownlinkHandler({
  store,
  avatar,
  home,
  plugins,
  client,
  speech,
  chat,
  toast,
  onAdminRequest: (message) => adminRpc.handle(message),
});

/* ------------------------------------------------------------------ */
/* 9. 启动                                                            */
/* ------------------------------------------------------------------ */
// 控制台入口固定在面板栏底部；打开时清掉未读告警角标
actions.openConsole = (tab) => {
  ui.panels.markConsoleSeen();
  consoleUi.open(tab);
};

actions.applySettings();

/* 原生 VAD 回调：说话开始 → 释放麦克风并进入 ASR；电平用于麦克风动画 */
platform.onVoiceLevel((level) => {
  micButton?.style.setProperty('--level', String(level));
  micButton?.classList.toggle('voice-active', Number(level) > store.get().settings.micLevelThreshold);
});

platform.onVoiceEvent((type) => {
  if (type !== 'start') return;
  if (store.get().dialog !== DIALOG.IDLE) return;
  if (!voice.asrSupported) {
    toast('检测到说话，但当前 WebView 不支持语音识别，请用输入框', 'warn', 4200);
    return;
  }
  voice.listen().then((text) => {
    if (text) actions.submitText(text);
    else store.set({ dialog: DIALOG.IDLE });
    voiceWatch.resume();
  });
});

if (settings.voiceWatch && !platform.isNative) {
  // 浏览器预览 / ?native=1 没有原生 VAD，别让设置停留在无法兑现的状态
  actions.updateSettings({ voiceWatch: false });
} else if (settings.voiceWatch) {
  setTimeout(() => {
    // 权限被拒时把设置回滚为关闭，避免设置页一直显示「持续聆听」却没在听
    if (platform.startVoiceWatch() === false) {
      actions.updateSettings({ voiceWatch: false });
      toast('持续聆听需要麦克风权限，请在系统设置中允许', 'warn', 5200);
    }
  }, 2000);
}

/* 原生模式下恢复上次选择的模型（导入模型走文件路径，内置模型走目录名） */
if (nativeMode && store.get().settings.modelId !== DEFAULT_MODEL_ID) {
  setTimeout(() => {
    const model = modelOf(store.get().settings.modelId);
    if (model.source === 'imported') {
      const path = platform.modelImport.path(model.id);
      if (path) platform.setModelPath(path);
    } else {
      platform.setModel(model.dir);
    }
  }, 800);
}

/* 先让主界面完成首帧，再加载体积较大的 Live2D 资源，避免白屏 */
setTimeout(startAvatar, 60);
setTimeout(() => client.start(), 400);

/* 启动时按保留预设清理一次旧数据（“不自动清理”时跳过）。
   控制台「立即清理」可以保存自定义天数；有自定义值时优先于预设，直到设置里的预设被改动。 */
const bootSettings = store.get().settings;
const bootRetention = retentionOf(bootSettings);
if (bootRetention.pruneOnStart) {
  const custom = await db.getConfig('retention', null).catch(() => null);
  const customRaw = Number(custom?.rawDays);
  const customAgg = Number(custom?.aggregateDays);
  db.prune({
    rawDays: Number.isFinite(customRaw) && customRaw > 0 ? customRaw : bootRetention.rawDays,
    aggregateDays: Number.isFinite(customAgg) && customAgg > 0 ? customAgg : bootRetention.aggregateDays,
  }).catch(() => {});
}

window.__app = { store, home, avatar, client, voice, ui, actions, db, alerts, plugins, market, consoleUi, llm, tts, logs };
