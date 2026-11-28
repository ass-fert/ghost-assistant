import { createStore } from './core/bus.js';
import { BridgeClient } from './core/client.js';
import { HomeController } from './core/home.js';
import { VoiceIO } from './core/voice.js';
import { Avatar } from './core/avatar.js';
import { NativeAvatar } from './core/native-avatar.js';
import { createUI } from './ui.js';
import { DOWNLINK, DIALOG, EMOTION, UPLINK, toEntity } from './core/protocol.js';
import { db } from './core/db.js';
import { AlertEngine } from './core/alerts.js';
import { PluginManager } from './core/plugins/manager.js';
import { MarketClient } from './core/market.js';
import { createConsole } from './pages/console.js';
import { MODELS, DEFAULT_MODEL_ID, modelOf, listModels, registerModel, importedModels } from './core/models.js';
import { importModelZip } from './core/model-import.js';

const STORAGE_KEY = 'ghost.settings.v1';

const serviceHost = () => {
  const host = location.hostname;
  return host && host !== 'appassets.androidplatform.net' ? host : '127.0.0.1';
};

const defaultWsUrl = () => {
  try {
    const injected = window.GhostShell?.defaultWsUrl?.();
    if (injected) return injected;
  } catch {
    /* 非 Android 外壳环境 */
  }
  return `ws://${serviceHost()}:8899/ws?token=ghost-demo`;
};

const settings = {
  wsUrl: defaultWsUrl(),
  autoSpeak: true,
  subtitles: true,
  maintenance: false,
  voiceWatch: false,
  modelId: DEFAULT_MODEL_ID,
  ...JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}'),
};

const IMPORTED_KEY = 'ghost.models.v1';
try {
  for (const model of JSON.parse(localStorage.getItem(IMPORTED_KEY) ?? '[]')) {
    if (model?.id) registerModel(model);
  }
} catch { /* 忽略损坏的模型记录 */ }
const MODEL_DEFAULT_KEY = 'ghost.modelDefault.v2';
try {
  if (!localStorage.getItem(MODEL_DEFAULT_KEY)) {
    // 2.0 起「缘」作为基础形象：老用户从幽灵迁移一次，之后尊重用户选择
    if (settings.modelId === 'ghost') settings.modelId = 'yuan';
    localStorage.setItem(MODEL_DEFAULT_KEY, '1');
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  }
} catch { /* 隐私模式忽略 */ }

if (!listModels().some((model) => model.id === settings.modelId)) settings.modelId = DEFAULT_MODEL_ID;
settings.modelUrl = modelOf(settings.modelId).url;

/* ------------------------------------------------------------------ */
/* 持久化与初始状态                                                    */
/* ------------------------------------------------------------------ */
await db.init().catch((error) => console.error('[db]', error));
await seedTrustKeys();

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

let messageSeq = savedChat.length;
let lastAssistantAt = savedChat.at(-1)?.ts ?? 0;
let lastChatId = savedChat.at(-1)?.id ?? null;
let lastMessageKind = savedChat.at(-1) ? (savedChat.at(-1).role === 'assistant' ? 'tts' : 'user') : null;

/**
 * kind 用于区分消息来源：
 * - tts：服务端逐句播报，短时间内可合并为一条
 * - alert / note / user：永远独立成条，不能和播报粘在一起
 */
const pushMessage = (role, text, { fresh = false, kind = 'chat' } = {}) => {
  const messages = store.get().messages;
  const last = messages[messages.length - 1];
  const canMerge = !fresh
    && kind === 'tts'
    && lastMessageKind === 'tts'
    && role === 'assistant'
    && last?.role === 'assistant'
    && Date.now() - lastAssistantAt < 1500;
  let message;
  if (canMerge) {
    message = { ...last, text: `${last.text}${text}` };
    store.set({ messages: [...messages.slice(0, -1), message] });
    if (lastChatId !== null) db.updateChat(lastChatId, message.text).catch(() => {});
  } else {
    message = { id: ++messageSeq, role, text, ts: Date.now() };
    store.set({ messages: [...messages, message] });
    db.appendChat({ role, text, ts: message.ts, meta: { kind } })
      .then((record) => { lastChatId = record?.id ?? null; })
      .catch(() => {});
  }
  if (role === 'assistant') lastAssistantAt = Date.now();
  lastMessageKind = kind;
};

async function seedTrustKeys() {
  try {
    const keys = (await db.getKv('trustKeys', {})) ?? {};
    if (keys['demo-official']) return;
    const response = await fetch('./plugins/demo-key.json');
    if (!response.ok) return;
    const demo = await response.json();
    keys[demo.keyId] = { pem: demo.pem, name: demo.name, official: true };
    await db.setKv('trustKeys', keys);
  } catch (error) {
    console.info('[plugins] 内置信任密钥不可用', error.message);
  }
}

/* ------------------------------------------------------------------ */
/* Live2D 形象：Android 外壳用原生 Cubism 渲染，浏览器用 Web 运行时      */
/* ------------------------------------------------------------------ */
const nativeMode = Boolean(window.GhostShell?.nativeAvatar?.())
  || new URLSearchParams(location.search).get('native') === '1';

// 浏览器没有文件系统权限，导入的模型回退到内置模型
if (!nativeMode && modelOf(settings.modelId).source === 'imported') {
  settings.modelId = DEFAULT_MODEL_ID;
  settings.modelUrl = modelOf(DEFAULT_MODEL_ID).url;
}

if (nativeMode) document.body.classList.add('native-avatar');

const boot = document.createElement('div');
boot.className = 'boot';
boot.innerHTML = '<span class="boot-dot"></span><span>幽灵正在醒来</span>';
document.body.appendChild(boot);

const avatar = nativeMode
  ? new NativeAvatar()
  : new Avatar({
    modelUrl: settings.modelUrl,
    onTap: (pos) => {
      client.send({ type: UPLINK.LIVE2D_TAP, pos });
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
    client.send({ type: UPLINK.LIVE2D_TAP, pos: { x: Number(x.toFixed(3)), y: Number(y.toFixed(3)) } });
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
/* 家居控制                                                            */
/* ------------------------------------------------------------------ */
const home = new HomeController({
  onChange: (devices) => store.set({ devices }),
  onPublish: (note, device) => {
    if (device) client.send(toEntity(device));
    if (note) pushMessage('assistant', note, { fresh: true, kind: 'note' });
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
    client.send({ type: UPLINK.RISK_CONFIRM, toolCallId, accept: accepted });
  },
  onAlert: (alert) => {
    store.set({ alerts: [...store.get().alerts, alert] });
    client.send({
      type: 'alert',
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
  onSensor: (payload) => client.send(payload),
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
/* 语音                                                                */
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

/* ------------------------------------------------------------------ */
/* WebSocket                                                           */
/* ------------------------------------------------------------------ */
let fallbackTried = false;
const client = new BridgeClient({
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
  onEvent: handleDownlink,
  onLog: (message) => console.info('[ws]', message),
});

/* ------------------------------------------------------------------ */
/* 插件与市场                                                          */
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

const market = new MarketClient({
  getBaseUrl: () => marketBase,
  db,
  plugins,
  onLog: (message) => console.info('[market]', message),
});
let marketBase = (await db.getConfig('marketUrl', '')) || `http://${serviceHost()}:8091`;

/* ------------------------------------------------------------------ */
/* 对话与下行                                                          */
/* ------------------------------------------------------------------ */
const speechQueue = [];
let speaking = false;

async function drainSpeech() {
  if (speaking) return;
  const next = speechQueue.shift();
  if (!next) {
    store.set({ dialog: DIALOG.IDLE });
    return;
  }
  speaking = true;
  store.set({ dialog: DIALOG.SPEAKING });
  if (store.get().settings.voiceWatch) window.GhostShell?.stopVoiceWatch?.();
  avatar.setEmotion(next.emotion);
  if (next.autoSpeak) {
    avatar.setSpeaking(true);
    await voice.speak(next.text);
    avatar.setSpeaking(false);
  } else {
    await new Promise((resolve) => setTimeout(resolve, Math.min(4000, Math.max(900, next.text.length * 110))));
  }
  speaking = false;
  if (speechQueue.length) drainSpeech();
  else {
    if (store.get().dialog === DIALOG.SPEAKING) store.set({ dialog: DIALOG.IDLE });
    resumeVoiceWatch();
  }
}

function handleDownlink(message) {
  switch (message.type) {
    case DOWNLINK.TTS_SPEAK: {
      if (message.meta?.greeting) {
        const last = Number(localStorage.getItem('ghost.lastGreeting') ?? 0);
        if (Date.now() - last < 10 * 60 * 1000) break;
        localStorage.setItem('ghost.lastGreeting', String(Date.now()));
      }
      pushMessage('assistant', message.text, { kind: 'tts' });
      const emotion = message.emotion ?? EMOTION.NEUTRAL;
      avatar.setEmotion(emotion);
      if (emotion === 'happy') avatar.playMotion('nod');
      else if (emotion === 'worried') avatar.playMotion('tilt');
      else if (emotion === 'alert') avatar.playMotion('surprise');
      speechQueue.push({ text: message.text, emotion, autoSpeak: store.get().settings.autoSpeak });
      drainSpeech();
      break;
    }
    case DOWNLINK.LIVE2D_MOTION:
      avatar.playMotion(message.motionId);
      break;
    case DOWNLINK.LIVE2D_PARAM:
      avatar.setParam(message.key, message.value);
      break;
    case DOWNLINK.DEVICE_CONTROL:
      home.applyRemote(message).then((result) => {
        if (!result.ok && result.reason !== '用户取消') ui.toast(`指令未执行：${result.reason}`, 'warn');
      });
      break;
    case DOWNLINK.DIALOG_STATE:
      if (!speaking) store.set({ dialog: message.state });
      break;
    case 'admin_request':
      handleAdminRequest(message);
      break;
    case 'tool_call':
      plugins.callTool(message.name, message.args ?? {})
        .then((result) => client.send({ type: 'tool_result', toolCallId: message.toolCallId, result }))
        .catch((error) => client.send({ type: 'tool_result', toolCallId: message.toolCallId, error: error.message }));
      break;
    default:
      console.info('[ws] unknown message', message.type);
  }
}

/* ------------------------------------------------------------------ */
/* UI 与动作                                                           */
/* ------------------------------------------------------------------ */
const actions = {
  submitText(text) {
    if (store.get().connection !== 'online') {
      ui.toast('尚未连接 AstrBot，设备仍可在右侧本地控制', 'warn');
      return;
    }
    pushMessage('user', text, { kind: 'user' });
    store.set({ dialog: DIALOG.THINKING });
    avatar.playMotion('nod');
    client.send({ type: UPLINK.ASR_RESULT, text, isFinal: true });
  },

  toggleMic() {
    if (store.get().dialog === DIALOG.LISTENING) {
      voice.stopListening();
      return;
    }
    if (!voice.asrSupported) {
      ui.toast('当前浏览器不支持语音识别，直接用下方输入吧');
      document.getElementById('ask-input')?.focus();
      return;
    }
    voice.listen().then((text) => {
      if (text) actions.submitText(text);
      else store.set({ dialog: DIALOG.IDLE });
      resumeVoiceWatch();
    });
  },

  updateSettings(patch) {
    const next = { ...store.get().settings, ...patch };
    store.set({ settings: next });
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    applySettings();
  },

  setVoiceWatch(enabled) {
    actions.updateSettings({ voiceWatch: Boolean(enabled) });
    if (enabled) {
      const started = window.GhostShell?.startVoiceWatch?.();
      if (started === false) ui.toast('需要麦克风权限，请在系统设置中允许', 'warn');
      else ui.toast('持续聆听已开启');
    } else {
      window.GhostShell?.stopVoiceWatch?.();
      ui.toast('持续聆听已关闭');
    }
  },

  async setModel(id) {
    const model = modelOf(id);
    if (!model) {
      ui.toast('模型不存在', 'warn');
      return;
    }
    if (model.source === 'imported') {
      if (!nativeMode) {
        ui.toast('导入的模型只支持 Android 原生渲染', 'warn', 4200);
        return;
      }
      const path = window.GhostShell?.importedModelPath?.(id);
      if (!path) {
        ui.toast('模型文件不存在，请重新导入', 'warn');
        return;
      }
      window.GhostShell.setModelPath(path);
    } else if (nativeMode) {
      window.GhostShell?.setModel?.(model.dir);
    } else {
      await avatar.switchModel(model.url);
    }
    actions.updateSettings({ modelId: id, modelUrl: model.url ?? '' });
    ui.refreshModels?.();
    ui.toast(`已切换形象：${model.name}`);
  },

  async importModel(file) {
    if (!file) return;
    if (!nativeMode) {
      ui.toast('导入模型需要在 Android 应用内使用', 'warn', 4200);
      return;
    }
    ui.toast(`正在导入「${file.name}」…`, 'info', 3000);
    try {
      const buffer = await file.arrayBuffer();
      const result = await importModelZip(
        buffer,
        file.name,
        listModels().map((model) => model.id),
        (done, total) => {
          if (done === total) ui.toast(`解析完成，共 ${total} 个文件`, 'info', 1600);
        },
      );
      registerModel({ id: result.id, name: result.name });
      const stored = importedModels().map(({ id, name }) => ({ id, name }));
      localStorage.setItem(IMPORTED_KEY, JSON.stringify(stored));
      await actions.setModel(result.id);
      ui.toast(`模型「${result.name}」导入成功`, 'info', 3200);
    } catch (error) {
      ui.toast(`导入失败：${error.message}`, 'warn', 6000);
    }
  },

  reconnect() {
    store.set({ connection: 'connecting' });
    client.reconnectNow();
  },
};

const ui = createUI({ store, home, actions });

/* 告警引擎：设备状态 + 传感器采样作为输入 */
const alerts = new AlertEngine({
  getDevice: (deviceId) => {
    if (deviceId === 'sensor_living_01') {
      return {
        deviceId,
        state: 'reporting',
        value: Number(home.sensor.temperature.toFixed(1)),
        extra: { name: '客厅温湿度', riskLevel: 'low', humidity: home.sensor.humidity },
      };
    }
    return home.get(deviceId);
  },
  getHistory: (query) => db.querySensor(query),
  onAlert: (event) => {
    store.set({ alerts: [...store.get().alerts, event] });
    db.appendAlertEvent(event).catch(() => {});
    client.send({
      type: 'alert',
      ruleId: event.ruleId,
      deviceId: event.deviceId,
      msg: event.msg,
      severity: event.severity === 'warn' ? 'warning' : event.severity,
      ts: event.ts ?? Date.now(),
    });
    ui.toast(`${event.severity === 'critical' ? '严重告警' : '提醒'}：${event.msg}`, 'warn', 5200);
    avatar.setEmotion('worried');
    avatar.playMotion('tilt');
    pushMessage('assistant', `${event.msg}。`, { fresh: true, kind: 'alert' });
  },
});
alerts.setRules(savedRules);
setInterval(() => {
  try { alerts.tick(); } catch (error) { console.warn('[alerts] tick failed', error.message); }
}, 5000);

/* 设备变化：持久化 + 喂给告警引擎 */
let lastDevices = store.get().devices;
let persistTimer = null;
store.subscribe((state) => {
  if (state.devices === lastDevices) return;
  lastDevices = state.devices;
  ui.update?.();
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    db.replaceDevices(state.devices).catch(() => {});
  }, 400);
  for (const device of state.devices) {
    alerts.ingest(device.deviceId, 'value', device.value, Date.now());
    alerts.ingest(device.deviceId, 'state', device.state, Date.now());
  }
});

for (const device of store.get().devices) {
  alerts.ingest(device.deviceId, 'value', device.value, Date.now());
  alerts.ingest(device.deviceId, 'state', device.state, Date.now());
}

const consoleUi = createConsole({
  db,
  home,
  plugins,
  market,
  alerts,
  ui,
  actions,
  settings: store.get().settings,
});

document.querySelector('#console-btn')?.addEventListener('click', () => consoleUi.open('history'));
actions.openConsole = (tab) => consoleUi.open(tab);

function applySettings() {
  const { settings: current } = store.get();
  document.body.classList.toggle('no-subtitles', !current.subtitles);
  document.body.classList.toggle('maintenance', current.maintenance);
  avatar.setMaintenance(current.maintenance);
}
applySettings();

/* 原生 VAD 回调：说话开始 → 释放麦克风并进入 ASR；电平用于麦克风动画 */
window.__ghostVoiceLevel = (level) => {
  micButton?.style.setProperty('--level', String(level));
  micButton?.classList.toggle('voice-active', Number(level) > 0.09);
};

window.__ghostVoice = (type) => {
  if (type !== 'start') return;
  if (store.get().dialog !== DIALOG.IDLE) return;
  if (!voice.asrSupported) {
    ui.toast('检测到说话，但当前 WebView 不支持语音识别，请用输入框', 'warn', 4200);
    return;
  }
  voice.listen().then((text) => {
    if (text) actions.submitText(text);
    else store.set({ dialog: DIALOG.IDLE });
    resumeVoiceWatch();
  });
};

function resumeVoiceWatch() {
  if (!store.get().settings.voiceWatch) return;
  if (store.get().dialog !== DIALOG.IDLE) return;
  setTimeout(() => window.GhostShell?.startVoiceWatch?.(), 700);
}

if (settings.voiceWatch) setTimeout(() => window.GhostShell?.startVoiceWatch?.(), 2000);
if (!nativeMode) {
  const idleStart = performance.now();
  setInterval(() => {
    if (!avatar?.model) return;
    const t = (performance.now() - idleStart) / 1000;
    avatar.setParam('ParamAngleX', Math.sin(t * 0.55) * 5);
    avatar.setParam('ParamAngleY', Math.sin(t * 0.42 + 0.8) * 4);
    avatar.setParam('ParamAngleZ', Math.sin(t * 0.33 + 1.6) * 2.5);
    avatar.setParam('ParamBodyAngleX', Math.sin(t * 0.47 + 0.4) * 3);
    avatar.setParam('ParamBreath', 0.5 + 0.5 * Math.sin(t * 1.1));
    const blink = (t % 4.3);
    const eye = blink > 4.06 && blink < 4.22 ? 0 : 1;
    avatar.setParam('ParamEyeLOpen', eye);
    avatar.setParam('ParamEyeROpen', eye);
  }, 80);
}
if (nativeMode && store.get().settings.modelId !== DEFAULT_MODEL_ID) {
  setTimeout(() => {
    const model = modelOf(store.get().settings.modelId);
    if (model.source === 'imported') {
      const path = window.GhostShell?.importedModelPath?.(model.id);
      if (path) window.GhostShell.setModelPath(path);
    } else {
      window.GhostShell?.setModel?.(model.dir);
    }
  }, 800);
}

/* 先让主界面完成首帧，再加载体积较大的 Live2D 资源，避免白屏 */
setTimeout(startAvatar, 60);

setTimeout(() => client.start(), 400);

/* 启动时按保留策略清理一次旧数据 */
db.prune({ rawDays: 30, aggregateDays: 365 }).catch(() => {});

/* 后台 HTTP 通过 WS 转发到这里的 RPC 调度（方法名与 server/admin.mjs 对齐） */
const adminHandlers = {
  async 'device.list'() {
    return home.list().map((d) => ({
      deviceId: d.deviceId,
      name: d.extra.name,
      type: d.deviceType,
      room: d.room,
      state: d.state,
      value: d.value,
      unit: d.unit,
      online: d.online,
      riskLevel: d.extra.riskLevel,
      timestamp: d.timestamp ?? Date.now(),
    }));
  },
  async 'plugin.list'() {
    return plugins.list().map((r) => ({
      id: r.id, name: r.name, version: r.version, type: r.type, trust: r.trust,
      enabled: r.enabled, permissions: r.permissions, source: r.source, installedAt: r.installedAt,
      verified: r.verified, keyId: r.keyId,
    }));
  },
  async 'plugin.permissions'({ id }) {
    const record = plugins.get(id);
    if (!record) throw new Error('插件不存在');
    return { id, permissions: record.permissions, trust: record.trust, keyId: record.keyId };
  },
  async 'plugin.permissions.revoke'({ id, permissions = [] }) {
    for (const permission of permissions) await plugins.revokePermission(id, permission);
    return { id, permissions: plugins.get(id)?.permissions ?? [] };
  },
  async 'plugin.enable'({ id }) { await plugins.setEnabled(id, true); return { id, enabled: true }; },
  async 'plugin.disable'({ id }) { await plugins.setEnabled(id, false); return { id, enabled: false }; },
  async 'plugin.uninstall'({ id }) { await plugins.uninstall(id); return { id, uninstalled: true }; },
  async 'plugin.install'({ id, base64, fileBase64 }) {
    const payload = base64 ?? fileBase64;
    if (!payload) throw new Error('后台未提供插件包内容，请在平板端控制台导入');
    const bytes = Uint8Array.from(atob(payload), (c) => c.charCodeAt(0));
    const record = await plugins.installBuffer(bytes.buffer, { source: `admin:${id ?? 'upload'}` });
    return { id: record.id, version: record.version };
  },
  async 'panel.preview'({ id }) {
    const record = plugins.get(id);
    if (!record) throw new Error('插件不存在');
    return { id, schema: await plugins.getUiSchema(id) };
  },
  async 'sensor.history'(query = {}) {
    const field = query.field ?? (query.metric === 'humidity' ? 'humidity' : query.metric === 'temperature' ? 'temp' : 'value');
    const hours = Number(query.hours ?? 24);
    return db.querySensor({
      deviceId: query.deviceId ?? 'sensor_living_01',
      field,
      from: Number(query.from ?? Date.now() - hours * 3600e3),
      to: Number(query.to ?? Date.now()),
      agg: query.agg ?? 'avg',
      bucketMs: Number(query.bucketMs ?? 300e3),
    });
  },
  async 'alert.save'({ id, rule, enabled }) {
    const next = { enabled: true, ...(rule ?? {}), id: id ?? rule?.id ?? `rule_${Date.now().toString(36)}` };
    if (enabled !== undefined) next.enabled = Boolean(enabled);
    await db.saveAlertRule(next);
    alerts.setRules(await db.listAlertRules());
    return next;
  },
  async 'alert.delete'({ id }) {
    await db.deleteAlertRule(id);
    alerts.setRules(await db.listAlertRules());
    return true;
  },
  async 'alert.list'() { return db.listAlertRules(); },
  async 'live2d.list'() {
    const current = store.get().settings.modelId;
    return listModels().map((model) => ({ id: model.id, name: model.name, current: model.id === current, imported: model.source === 'imported' }));
  },
  async 'live2d.switch'({ id }) {
    if (!modelOf(id)) throw new Error('模型不存在');
    await actions.setModel(id);
    return { id, url: modelOf(id).url ?? '' };
  },
  async 'config.get'() {
    return {
      ...store.get().settings,
      devmode: Boolean(await db.getConfig('devmode', false)),
      marketUrl: marketBase,
    };
  },
  async 'config.save'(patch = {}) { actions.updateSettings(patch); return true; },
  async 'audit.list'({ limit = 100 } = {}) { return db.listAudit({ limit }); },
  async 'chat.log'({ limit = 100 } = {}) { return db.listChat({ limit }); },
  async 'trustKeys.list'() {
    const keys = (await db.getKv('trustKeys', {})) ?? {};
    return Object.entries(keys).map(([keyId, key]) => ({ keyId, name: key.name, official: key.official }));
  },
  async 'trustKeys.add'({ keyId, pem, name }) {
    const keys = (await db.getKv('trustKeys', {})) ?? {};
    keys[keyId] = { pem, name, official: false };
    await db.setKv('trustKeys', keys);
    return true;
  },
  async 'trustKeys.delete'({ keyId }) {
    const keys = (await db.getKv('trustKeys', {})) ?? {};
    delete keys[keyId];
    await db.setKv('trustKeys', keys);
    return true;
  },
  async 'market.sources'() { return market.sources(); },
  async 'market.sources.save'(source) { return market.saveSource(source); },
  async 'memory.list'() { return (await db.getKv('memories', [])) ?? []; },
  async 'memory.delete'({ id }) {
    const list = ((await db.getKv('memories', [])) ?? []).filter((m) => m.id !== id);
    await db.setKv('memories', list);
    return true;
  },
  async 'data.export'() { return db.exportAll(); },
  async 'data.restore'(snapshot) { await db.importAll(snapshot); return true; },
  async 'system.devmode'({ enabled }) { await db.setConfig({ devmode: Boolean(enabled) }); return true; },
  async 'device.command'({ deviceId, cmd }) { return home.applyRemote({ deviceId, cmd }); },
};

adminHandlers['devices.list'] = adminHandlers['device.list'];
adminHandlers['plugins.list'] = adminHandlers['plugin.list'];
adminHandlers['plugins.install'] = adminHandlers['plugin.install'];

async function handleAdminRequest(message) {
  const handler = adminHandlers[message.method];
  try {
    if (!handler) throw new Error(`未知的后台方法：${message.method}`);
    const data = await handler(message.params ?? {});
    client.send({ type: 'admin_response', reqId: message.reqId, ok: true, data });
  } catch (error) {
    client.send({ type: 'admin_response', reqId: message.reqId, ok: false, error: error.message });
  }
}

window.__app = { store, home, avatar, client, voice, ui, actions, db, alerts, plugins, market, consoleUi };

