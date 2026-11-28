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
import { createUI } from './ui/index.js';
import { createToast } from './ui/toast.js';
import { createConfirmDialog } from './ui/dialog.js';
import { DIALOG, UPLINK, toEntity } from './core/protocol.js';
import { db } from './core/db.js';
import { PluginManager } from './core/plugins/manager.js';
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
import { serviceHost } from './shared/host.js';

/* ------------------------------------------------------------------ */
/* 1. 平台、设置、存储                                                 */
/* ------------------------------------------------------------------ */
const platform = createPlatform();
const settings = loadSettings(platform);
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
    onTap: (pos) => {
      client?.send({ type: UPLINK.LIVE2D_TAP, pos });
      avatar.setEmotion('happy');
      window.setTimeout(() => avatar.setEmotion('neutral'), 1400);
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
    const x = event.clientX / window.innerWidth;
    const y = event.clientY / window.innerHeight;
    avatar.tap(x, y);
    client?.send({ type: UPLINK.LIVE2D_TAP, pos: { x: Number(x.toFixed(3)), y: Number(y.toFixed(3)) } });
    avatar.setEmotion('happy');
    window.setTimeout(() => avatar.setEmotion('neutral'), 1400);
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
const voice = new VoiceIO({
  onState: (state) => store.set({ dialog: state }),
  onPartial: (text) => {
    const input = document.getElementById('ask-input');
    if (input) input.value = text;
  },
  onLevel: (level) => {
    micButton?.style.setProperty('--level', String(level));
    micButton?.classList.toggle('voice-active', level > 0.09);
  },
});

const home = new HomeController({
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
  getUrl: () => store.get().settings.wsUrl,
  onStatus: (status) => {
    const was = store.get().connection;
    store.set({ connection: status });
    if (status === 'online') {
      home.publishAll(client);
      client.send(home.sensorPayload());
      if (was !== 'online') ui.toast('已连接 AstrBot');
    } else if (status === 'offline' && was === 'online') {
      ui.toast('连接中断，正在重连', 'warn');
      store.set({ dialog: DIALOG.IDLE });
    }
    // 模拟器环境 10.0.2.2 偶发不可达时，回退到 adb reverse 的 127.0.0.1
    if (status === 'offline' && !fallbackTried && store.get().settings.wsUrl.includes('10.0.2.2')) {
      fallbackTried = true;
      const next = store.get().settings.wsUrl.replace('10.0.2.2', '127.0.0.1');
      setTimeout(() => actions.updateSettings({ wsUrl: next }), 300);
      setTimeout(() => client.reconnectNow(), 800);
    }
  },
  onEvent: (message) => handleDownlink(message),
  onLog: (message) => console.info('[ws]', message),
});

/* ------------------------------------------------------------------ */
/* 5. 插件与市场                                                       */
/* ------------------------------------------------------------------ */
const plugins = new PluginManager({
  db,
  getDevice: (id) => home.get(id),
  listDevices: () => home.list(),
  applyDeviceCommand: (deviceId, cmd, meta) => home.applyRemote({ deviceId, cmd, ...meta }),
  publishDevice: (device) => client.send(toEntity(device)),
  onAlert: (alert) => {
    store.set({ alerts: [...store.get().alerts, alert] });
    ui.toast(alert.msg, 'warn', 4200);
  },
  onEvent: (event) => console.info('[plugins]', event.type, event.id ?? ''),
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
  voiceWatch,
  onModelChanged: () => ui.refreshModels(),
});

const ui = createUI({ store, home, actions, toast, dialog, platform });

const speech = createSpeechQueue({
  store,
  avatar,
  voice,
  platform,
  onIdle: () => voiceWatch.resume(),
});

/* ------------------------------------------------------------------ */
/* 7. 告警与持久化                                                     */
/* ------------------------------------------------------------------ */
const { alerts } = createAlertsRuntime({
  store,
  db,
  home,
  client,
  ui,
  avatar,
  chat,
  savedRules,
});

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
  getMarketBase: () => (typeof market.getBaseUrl === 'function' ? market.getBaseUrl() : marketBase),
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
document.querySelector('#console-btn')?.addEventListener('click', () => consoleUi.open('history'));
actions.openConsole = (tab) => consoleUi.open(tab);

actions.applySettings();

/* 原生 VAD 回调：说话开始 → 释放麦克风并进入 ASR；电平用于麦克风动画 */
platform.onVoiceLevel((level) => {
  micButton?.style.setProperty('--level', String(level));
  micButton?.classList.toggle('voice-active', Number(level) > 0.09);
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

if (settings.voiceWatch) setTimeout(() => platform.startVoiceWatch(), 2000);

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

/* 启动时按保留策略清理一次旧数据 */
db.prune({ rawDays: 30, aggregateDays: 365 }).catch(() => {});

window.__app = { store, home, avatar, client, voice, ui, actions, db, alerts, plugins, market, consoleUi };
