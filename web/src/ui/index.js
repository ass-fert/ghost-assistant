/**
 * 首页壳层：顶栏时钟/连接状态、底部输入与字幕、设置入口、插件示例面板。
 * 设备面板、设置弹层、确认框、toast 都是独立模块，这里只做组合与事件绑定。
 */
import { fmtClock } from '../shared/dom.js';
import { createDevicePanel } from './device-panel.js';
import { createPluginDemo } from './plugin-demo.js';
import { createSettingsSheet } from './settings-sheet.js';
import { createTranscript } from './transcript.js';

export function createUI({ store, home, actions, toast, dialog, platform }) {
  const els = {
    clock: document.getElementById('clock'),
    greeting: document.getElementById('greeting'),
    conn: document.getElementById('conn'),
    connLabel: document.getElementById('conn-label'),
    settingsBtn: document.getElementById('settings-btn'),
    ask: document.getElementById('ask'),
    askInput: document.getElementById('ask-input'),
    mic: document.getElementById('mic'),
    suggestions: document.getElementById('suggestions'),
  };

  const devices = createDevicePanel({ store, home });
  const transcript = createTranscript({ store });
  const sheet = createSettingsSheet({ store, home, actions, toast, platform });
  const pluginDemo = createPluginDemo({ home, toast });

  /* ---------------- 顶栏 ---------------- */
  function renderClock() {
    const now = new Date();
    els.clock.textContent = fmtClock(now.getTime());
    const hour = now.getHours();
    els.greeting.textContent = hour < 5 ? '夜深了' : hour < 11 ? '早上好' : hour < 13 ? '中午好' : hour < 18 ? '下午好' : '晚上好';
  }
  renderClock();
  setInterval(renderClock, 15000);
  els.clock.dateTime = new Date().toISOString();

  /* ---------------- 对话 ---------------- */
  function syncSuggestions() {
    const { messages, connection } = store.get();
    const show = messages.length === 0 && connection === 'online';
    els.suggestions.hidden = !show;
  }

  function syncDialog() {
    const { dialog: state } = store.get();
    els.mic.classList.toggle('listening', state === 'LISTENING');
    const placeholders = {
      IDLE: '和我说点什么…',
      LISTENING: '我在听…',
      THINKING: '正在思考…',
      SPEAKING: '正在回答…',
    };
    els.askInput.placeholder = placeholders[state] ?? placeholders.IDLE;
  }

  /* ---------------- 连接状态 ---------------- */
  function syncConnection() {
    const { connection, settings } = store.get();
    els.conn.classList.remove('online', 'offline', 'connecting');
    els.conn.classList.add(connection);
    const labels = { online: '已连接', connecting: '连接中', offline: '未连接' };
    els.connLabel.textContent = labels[connection] ?? connection;
    els.conn.title = `${labels[connection]} · ${settings.wsUrl}`;
  }

  /* ---------------- 事件 ---------------- */
  els.ask.addEventListener('submit', (event) => {
    event.preventDefault();
    const text = els.askInput.value.trim();
    if (!text) return;
    els.askInput.value = '';
    actions.submitText(text);
  });

  els.mic.addEventListener('click', () => actions.toggleMic());

  els.suggestions.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-say]');
    if (!button) return;
    actions.submitText(button.dataset.say);
  });

  els.settingsBtn.addEventListener('click', () => {
    sheet.render();
    sheet.open();
  });

  window.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (dialog.open) dialog.settle(false);
    else if (pluginDemo.isOpen) pluginDemo.close();
    else if (sheet.isOpen) sheet.close();
  });

  /* ---------------- 订阅 ---------------- */
  store.subscribe(() => {
    syncConnection();
    devices.sync();
    transcript.sync();
    syncSuggestions();
    syncDialog();
    if (sheet.isOpen) {
      // 保持设置弹层内容同步（开关状态由本地先行更新，这里只同步连接状态）
      const status = document.getElementById('conn-text');
      if (status) {
        const { connection } = store.get();
        status.textContent = { online: '已连接', connecting: '连接中…', offline: '未连接' }[connection];
        document.getElementById('conn-dot')?.classList.toggle('ok', connection === 'online');
      }
    }
  });

  devices.build();
  devices.buildScenes();
  devices.sync();
  sheet.render();

  return {
    toast,
    requestConfirm: dialog.request,
    openPlugin: pluginDemo.open,
    update: () => devices.sync(),
    refreshModels: sheet.refreshModels,
  };
}
