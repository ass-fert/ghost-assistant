import { ROOMS, SCENES, stateText } from './core/home.js';
import { MODELS, DEFAULT_MODEL_ID, listModels } from './core/models.js';

const $ = (selector, root = document) => root.querySelector(selector);

const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]));

const sliderConfig = (device) => {
  if (device.deviceType === 'ac') return { min: 16, max: 30, suffix: '°', capability: 'temperature' };
  if (device.deviceType === 'curtain') return { min: 0, max: 100, suffix: '%', capability: 'open' };
  if (device.deviceType === 'light') return { min: 0, max: 100, suffix: '%', capability: 'brightness' };
  return null;
};

const isOn = (device) => !['off', 'closed', 'locked'].includes(device.state);

const DEVICE_ICONS = {
  light: '<path d="M9.2 18h5.6M10.2 21h3.6M12 3a6 6 0 0 0-3.4 10.9c.5.4.9 1.1.9 1.9h5c0-.8.4-1.5.9-1.9A6 6 0 0 0 12 3Z"/>',
  ac: '<path d="M12 3.2v17.6M4.4 7.6l15.2 8.8M19.6 7.6 4.4 16.4M9 4.8l3 2 3-2M3.4 11.4l3.4.6-.8 3.4M20.6 11.4l-3.4.6.8 3.4M9 19.2l3-2 3 2"/>',
  curtain: '<path d="M4 4h16M5.5 4v16M18.5 4v16M9 7h6M9 11h6M9 15h6"/>',
  humidifier: '<path d="M12 3.4c2.9 3.5 5.2 6.2 5.2 9.2a5.2 5.2 0 1 1-10.4 0c0-3 2.3-5.7 5.2-9.2Z"/>',
  lock: '<rect x="5" y="10.2" width="14" height="9.6" rx="2.4"/><path d="M8.6 10.2V7.6a3.4 3.4 0 0 1 6.8 0v2.6M12 14v2.2"/>',
  sensor: '<path d="M12 3.5a8.5 8.5 0 1 1 0 17 8.5 8.5 0 0 1 0-17Z"/><path d="M12 8v5l3 2"/>',
};

const iconFor = (device) => DEVICE_ICONS[device.deviceType] ?? DEVICE_ICONS.sensor;

export function createUI({ store, home, actions }) {
  const els = {
    clock: $('#clock'),
    greeting: $('#greeting'),
    conn: $('#conn'),
    connLabel: $('#conn-label'),
    settingsBtn: $('#settings-btn'),
    deviceList: $('#device-list'),
    sceneRow: $('#scene-row'),
    panelEnv: $('#panel-env'),
    panelCount: $('#panel-count'),
    transcript: $('#transcript'),
    ask: $('#ask'),
    askInput: $('#ask-input'),
    mic: $('#mic'),
    suggestions: $('#suggestions'),
    sheet: $('#settings-sheet'),
    sheetBackdrop: $('#sheet-backdrop'),
    confirm: $('#confirm'),
    confirmBackdrop: $('#dialog-backdrop'),
    confirmTitle: $('#confirm-title'),
    confirmText: $('#confirm-text'),
    confirmOk: $('#confirm-ok'),
    confirmCancel: $('#confirm-cancel'),
    toasts: $('#toasts'),
    plugin: $('#plugin-page'),
    pluginTitle: $('#plugin-title'),
    pluginBody: $('#plugin-body'),
  };

  const rows = new Map();
  let renderedKey = '';
  const renderedMessages = new Map();
  let confirmResolve = null;
  let confirmOpen = false;

  /* ---------------- 顶栏 ---------------- */
  function renderClock() {
    const now = new Date();
    els.clock.textContent = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const hour = now.getHours();
    els.greeting.textContent = hour < 5 ? '夜深了' : hour < 11 ? '早上好' : hour < 13 ? '中午好' : hour < 18 ? '下午好' : '晚上好';
  }
  renderClock();
  setInterval(renderClock, 15000);
  els.clock.dateTime = new Date().toISOString();

  /* ---------------- 设备面板 ---------------- */
  const grouped = () => {
    const byRoom = new Map();
    for (const device of store.get().devices) {
      if (!byRoom.has(device.room)) byRoom.set(device.room, []);
      byRoom.get(device.room).push(device);
    }
    return byRoom;
  };

  function buildDevices() {
    renderedKey = store.get().devices.map((device) => `${device.deviceId}@${device.room}`).join('|');
    els.deviceList.innerHTML = '';
    rows.clear();
    for (const [room, devices] of grouped()) {
      const label = document.createElement('p');
      label.className = 'group-label';
      label.textContent = ROOMS[room] ?? room;
      els.deviceList.appendChild(label);

      for (const device of devices) {
        const config = sliderConfig(device);
        const row = document.createElement('div');
        row.className = 'device';
        row.dataset.id = device.deviceId;
        row.innerHTML = `
          <div class="device-row">
            <span class="device-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${iconFor(device)}</svg>
            </span>
            <div class="device-text">
              <span class="device-name">${escapeHtml(device.extra.name)}</span>
              <span class="device-meta"></span>
            </div>
            <button class="switch" type="button" role="switch" aria-label="${escapeHtml(device.extra.name)}开关"></button>
          </div>
          ${config ? `
          <div class="slider-row" ${device.deviceType === 'lock' ? 'hidden' : ''}>
            <input type="range" min="${config.min}" max="${config.max}" step="1" aria-label="${escapeHtml(device.extra.name)}参数">
            <span class="slider-value"></span>
          </div>` : ''}
        `;
        els.deviceList.appendChild(row);

        const switchBtn = $('.switch', row);
        switchBtn.addEventListener('click', async () => {
          if (store.get().dialog === 'SPEAKING') return;
          await home.setPower(device.deviceId, !isOn(device));
        });

        const slider = $('input[type="range"]', row);
        if (slider) {
          slider.addEventListener('input', () => {
            const value = Number(slider.value);
            const p = ((value - config.min) / (config.max - config.min)) * 100;
            slider.style.setProperty('--p', `${p}%`);
            const label = $('.slider-value', row);
            if (label) label.textContent = `${value}${config.suffix}`;
          });
          slider.addEventListener('change', () => {
            home.setValue(device.deviceId, Number(slider.value));
          });
        }
        rows.set(device.deviceId, { row, switchBtn, slider, config });
      }
    }
    syncDevices();
  }

  function syncDevices() {
    const { devices } = store.get();
    // 设备被新增/删除/换房间时重建列表，否则只更新状态
    const key = devices.map((device) => `${device.deviceId}@${device.room}`).join('|');
    if (key !== renderedKey) {
      buildDevices();
      return;
    }
    for (const device of devices) {
      const entry = rows.get(device.deviceId);
      if (!entry) continue;
      const { row, switchBtn, slider, config } = entry;
      const on = isOn(device);
      switchBtn.setAttribute('aria-checked', String(on));
      row.classList.toggle('off', !on);
      $('.device-meta', row).textContent = stateText(device);
      if (slider && config) {
        if (document.activeElement !== slider) {
          slider.value = String(device.value);
          const p = ((device.value - config.min) / (config.max - config.min)) * 100;
          slider.style.setProperty('--p', `${p}%`);
          const label = $('.slider-value', row);
          if (label) label.textContent = `${Math.round(device.value)}${config.suffix}`;
        }
        slider.disabled = !on;
        slider.style.opacity = on ? '1' : '0.45';
      }
    }
    els.panelCount.textContent = `${devices.length} 个设备`;
    els.panelEnv.textContent = home.envSummary();
  }

  function buildScenes() {
    els.sceneRow.innerHTML = '';
    for (const scene of SCENES) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = scene.name;
      button.addEventListener('click', () => home.runScene(scene.id));
      els.sceneRow.appendChild(button);
    }
  }

  /* ---------------- 对话 ---------------- */
  function syncTranscript() {
    const { messages } = store.get();
    if (messages.length === 0) {
      els.transcript.innerHTML = '';
      renderedMessages.clear();
      return;
    }
    const atBottom = els.transcript.scrollHeight - els.transcript.scrollTop - els.transcript.clientHeight < 40;
    for (const message of messages) {
      const existing = renderedMessages.get(message.id);
      if (existing) {
        if (existing.textContent !== message.text) existing.textContent = message.text;
        continue;
      }
      const node = document.createElement('div');
      node.className = `msg ${message.role}`;
      node.textContent = message.text;
      els.transcript.appendChild(node);
      renderedMessages.set(message.id, node);
    }
    while (els.transcript.children.length > 40) els.transcript.firstElementChild.remove();
    if (atBottom) els.transcript.scrollTop = els.transcript.scrollHeight;
  }

  function syncSuggestions() {
    const { messages, connection } = store.get();
    const show = messages.length === 0 && connection === 'online';
    els.suggestions.hidden = !show;
  }

  function syncDialog() {
    const { dialog } = store.get();
    els.mic.classList.toggle('listening', dialog === 'LISTENING');
    const placeholders = {
      IDLE: '和我说点什么…',
      LISTENING: '我在听…',
      THINKING: '正在思考…',
      SPEAKING: '正在回答…',
    };
    els.askInput.placeholder = placeholders[dialog] ?? placeholders.IDLE;
  }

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

  /* ---------------- 连接状态 ---------------- */
  function syncConnection() {
    const { connection, settings } = store.get();
    els.conn.classList.remove('online', 'offline', 'connecting');
    els.conn.classList.add(connection);
    const labels = { online: '已连接', connecting: '连接中', offline: '未连接' };
    els.connLabel.textContent = labels[connection] ?? connection;
    els.conn.title = `${labels[connection]} · ${settings.wsUrl}`;
  }

  /* ---------------- 设置 ---------------- */
  function openSheet() {
    els.sheet.hidden = false;
    els.sheetBackdrop.hidden = false;
    requestAnimationFrame(() => {
      els.sheet.classList.add('open');
      els.sheetBackdrop.classList.add('open');
    });
  }

  function closeSheet() {
    els.sheet.classList.remove('open');
    els.sheetBackdrop.classList.remove('open');
    setTimeout(() => {
      els.sheet.hidden = true;
      els.sheetBackdrop.hidden = true;
    }, 340);
  }

  function renderSettings() {
    const { settings, connection } = store.get();
    const statusText = { online: '已连接', connecting: '连接中…', offline: '未连接' }[connection];
    els.sheet.innerHTML = `
      <div class="sheet-head">
        <h2>设置</h2>
        <button class="icon-btn" type="button" data-close aria-label="关闭">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="m6 6 12 12M18 6 6 18"/></svg>
        </button>
      </div>

      <section class="sheet-section">
        <h3>连接</h3>
        <label class="field-label" style="margin-bottom:8px">
          <span>AstrBot WebSocket</span>
          <small>Basic 鉴权令牌通过 ?token= 传递</small>
        </label>
        <input class="text-input" id="ws-url" value="${escapeHtml(settings.wsUrl)}" spellcheck="false" />
        <button class="btn accent block" type="button" id="save-conn" style="margin-top:10px">保存并重连</button>
        <div class="conn-line">
          <span class="conn-dot ${connection === 'online' ? 'ok' : ''}" id="conn-dot"></span>
          <span id="conn-text">${statusText}</span>
          <button type="button" id="ping-conn">重新连接</button>
        </div>
      </section>

      <section class="sheet-section">
        <h3>语音与形象</h3>
        <div class="field">
          <div class="field-label"><span>自动播报</span><small>TTS 与嘴型同步</small></div>
          <button class="switch" type="button" role="switch" data-setting="autoSpeak" aria-checked="${settings.autoSpeak}"></button>
        </div>
        <div class="field">
          <div class="field-label"><span>字幕</span><small>在底部保留对话记录</small></div>
          <button class="switch" type="button" role="switch" data-setting="subtitles" aria-checked="${settings.subtitles}"></button>
        </div>
        <div class="field">
          <div class="field-label"><span>维护模式</span><small>夜间降低动效与亮度</small></div>
          <button class="switch" type="button" role="switch" data-setting="maintenance" aria-checked="${settings.maintenance}"></button>
        </div>
        <div class="field">
          <div class="field-label"><span>持续聆听</span><small>原生 VAD 检测说话后自动识别</small></div>
          <button class="switch" type="button" role="switch" data-setting="voiceWatch" aria-checked="${Boolean(settings.voiceWatch)}"></button>
        </div>
        <div class="field">
          <div class="field-label"><span>当前形象</span><small>切换后立即生效</small></div>
          <select class="text-input" id="model-select" aria-label="选择 Live2D 模型">
            ${listModels().map((model) => `<option value="${model.id}" ${model.id === (settings.modelId ?? DEFAULT_MODEL_ID) ? 'selected' : ''}>${escapeHtml(model.name)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <div class="field-label"><span>导入模型</span><small>ZIP，含 .model3.json；导入后自动切换</small></div>
          <button class="btn" type="button" id="import-model">选择 ZIP</button>
          <input id="model-file" type="file" accept=".zip,application/zip" hidden>
        </div>
      </section>

      <section class="sheet-section">
        <h3>控制台</h3>
        <div style="display:flex;gap:8px">
          <button class="btn block" type="button" data-console="plugins">插件</button>
          <button class="btn block" type="button" data-console="history">历史</button>
          <button class="btn block" type="button" data-console="data">数据</button>
        </div>
        <p style="margin:10px 2px 0;font-size:11px;line-height:1.6;color:var(--ink-3)">
          插件运行时、uiSchema 面板、时间序列与备份都在控制台里。
        </p>
      </section>

      <section class="sheet-section">
        <h3>演示</h3>
        <button class="btn block" type="button" id="demo-alert">触发一条告警</button>
      </section>

      <section class="sheet-section">
        <h3>设备权限</h3>
        <div id="perm-status" class="perm-grid">读取中…</div>
        <div class="perm-actions">
          <button class="btn" type="button" id="req-perms">申请运行时权限</button>
          <button class="btn" type="button" id="req-overlay">悬浮窗</button>
          <button class="btn" type="button" id="req-files">所有文件</button>
          <button class="btn" type="button" id="req-bg-loc">后台定位</button>
          <button class="btn" type="button" id="req-battery">电池白名单</button>
          <button class="btn" type="button" id="kiosk-toggle">Kiosk 模式</button>
          <button class="btn" type="button" id="app-settings">系统设置</button>
        </div>
        <p style="margin:8px 2px 0;font-size:10.5px;line-height:1.6;color:var(--ink-3)">
          设备所有者需先执行：adb shell dpm set-device-owner com.ghost.assistant/.GhostDeviceAdmin
        </p>
      </section>

      <p style="margin:4px 2px 0;font-size:10.5px;color:var(--ink-3);line-height:1.7">
        幽灵 AI 管家 · <span id="app-version">v0.3.3</span><br />Cubism 原生渲染 + AstrBot 事件协议
      </p>
    `;

    const versionNode = $('#app-version', els.sheet);
    if (versionNode && window.GhostShell?.appVersion) {
      const version = window.GhostShell.appVersion();
      if (version) versionNode.textContent = `v${version}`;
    }

    $('[data-close]', els.sheet).addEventListener('click', closeSheet);
    $('#save-conn', els.sheet).addEventListener('click', () => {
      const url = $('#ws-url', els.sheet).value.trim();
      if (!url) return;
      actions.updateSettings({ wsUrl: url });
      actions.reconnect();
      toast('已保存连接地址');
      closeSheet();
    });
    $('#ping-conn', els.sheet).addEventListener('click', () => actions.reconnect());
    for (const button of els.sheet.querySelectorAll('[data-console]')) {
      button.addEventListener('click', () => {
        closeSheet();
        actions.openConsole?.(button.dataset.console);
      });
    }
    $('#demo-alert', els.sheet).addEventListener('click', () => home.triggerDemoAlert());
    $('#model-select', els.sheet)?.addEventListener('change', (event) => {
      actions.setModel?.(event.target.value);
    });
    const modelFile = $('#model-file', els.sheet);
    $('#import-model', els.sheet)?.addEventListener('click', () => modelFile?.click());
    modelFile?.addEventListener('change', async () => {
      const file = modelFile.files?.[0];
      modelFile.value = '';
      if (file) await actions.importModel?.(file);
    });

    const permLabels = {
      mic: '麦克风', notifications: '通知', contacts: '联系人', phone: '电话', sms: '短信',
      location: '定位', backgroundLocation: '后台定位', bluetooth: '蓝牙/附近', media: '文件/媒体',
      allFiles: '所有文件', overlay: '悬浮窗', battery: '电池白名单', owner: '设备所有者', kiosk: 'Kiosk',
    };
    const permNode = $('#perm-status', els.sheet);
    const refreshPermStatus = () => {
      if (!permNode) return;
      if (!window.GhostShell?.permissionStatus) {
        permNode.textContent = '网页预览模式，无系统权限';
        return;
      }
      try {
        const status = JSON.parse(window.GhostShell.permissionStatus());
        permNode.innerHTML = Object.entries(permLabels)
          .map(([key, label]) => `<span class="perm-item ${status[key] ? 'on' : ''}">${label} ${status[key] ? '✓' : '—'}</span>`)
          .join('');
      } catch {
        permNode.textContent = '权限状态读取失败';
      }
    };
    refreshPermStatus();
    $('#req-perms', els.sheet)?.addEventListener('click', () => {
      window.GhostShell?.requestAllPermissions?.();
      window.setTimeout(refreshPermStatus, 1200);
    });
    $('#req-overlay', els.sheet)?.addEventListener('click', () => window.GhostShell?.openOverlaySettings?.());
    $('#req-files', els.sheet)?.addEventListener('click', () => window.GhostShell?.openAllFilesSettings?.());
    $('#req-bg-loc', els.sheet)?.addEventListener('click', () => window.GhostShell?.requestBackgroundLocation?.());
    $('#req-battery', els.sheet)?.addEventListener('click', () => window.GhostShell?.requestBatteryExemption?.());
    $('#app-settings', els.sheet)?.addEventListener('click', () => window.GhostShell?.openAppSettings?.());
    $('#kiosk-toggle', els.sheet)?.addEventListener('click', () => {
      if (!window.GhostShell?.enableKiosk) return;
      if (window.GhostShell.enableKiosk()) {
        toast('已进入 Kiosk 锁定');
        refreshPermStatus();
      } else {
        toast('需要先设为设备所有者，或已处于锁定任务', 'warn', 5200);
      }
    });
    for (const toggle of els.sheet.querySelectorAll('[data-setting]')) {
      toggle.addEventListener('click', () => {
        const key = toggle.dataset.setting;
        const value = toggle.getAttribute('aria-checked') !== 'true';
        toggle.setAttribute('aria-checked', String(value));
        if (key === 'voiceWatch') actions.setVoiceWatch?.(value);
        else actions.updateSettings({ [key]: value });
      });
    }
  }

  function refreshModels() {
    const select = $('#model-select', els.sheet);
    if (!select) return;
    const current = store.get().settings.modelId ?? DEFAULT_MODEL_ID;
    select.innerHTML = listModels()
      .map((model) => `<option value="${model.id}" ${model.id === current ? 'selected' : ''}>${escapeHtml(model.name)}</option>`)
      .join('');
    select.value = current;
  }

  /* ---------------- 二次确认 ---------------- */
  function confirmAction({ title, text, okLabel = '确认' }) {
    if (confirmOpen) return Promise.resolve(false);
    confirmOpen = true;
    els.confirmTitle.textContent = title;
    els.confirmText.textContent = text;
    els.confirmOk.textContent = okLabel;
    els.confirm.hidden = false;
    els.confirmBackdrop.hidden = false;
    requestAnimationFrame(() => {
      els.confirm.classList.add('open');
      els.confirmBackdrop.classList.add('open');
    });
    return new Promise((resolve) => {
      confirmResolve = resolve;
      els.confirmOk.focus({ preventScroll: true });
    });
  }

  function settleConfirm(value) {
    if (!confirmOpen) return;
    confirmOpen = false;
    els.confirm.classList.remove('open');
    els.confirmBackdrop.classList.remove('open');
    const resolve = confirmResolve;
    confirmResolve = null;
    setTimeout(() => {
      els.confirm.hidden = true;
      els.confirmBackdrop.hidden = true;
    }, 260);
    resolve?.(value);
  }

  els.confirmOk.addEventListener('click', () => settleConfirm(true));
  els.confirmCancel.addEventListener('click', () => settleConfirm(false));
  els.confirmBackdrop.addEventListener('click', () => settleConfirm(false));
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (confirmOpen) settleConfirm(false);
      else if (els.plugin.hidden === false) closePlugin();
      else if (els.sheet.classList.contains('open')) closeSheet();
    }
  });

  /* ---------------- 插件面板（uiSchema 渲染） ---------------- */
  const sampleSchema = {
    type: 'page',
    schemaVersion: 1,
    title: '夜晚助眠',
    children: [
      { type: 'text', title: '23:00 自动调暗', content: '床头灯将在 23:00 起用 20 分钟缓慢熄灭。' },
      {
        type: 'card',
        title: '床头灯',
        children: [
          { type: 'switch', title: '电源', bind: 'state://light_bed_01/state', action: 'device://light_bed_01/power' },
          { type: 'slider', title: '亮度', min: 0, max: 100, bind: 'state://light_bed_01/value', action: 'device://light_bed_01/brightness' },
        ],
      },
      { type: 'chart', title: '过去 24 小时室温', mode: 'line', queryKey: 'history://sensor_living_01?field=temp&range=24h&agg=avg' },
      { type: 'button', title: '播放白噪音', action: 'device://speaker_bed/play' },
    ],
  };

  function resolveBind(address) {
    if (!address?.startsWith('state://')) return null;
    const [deviceId, field] = address.slice(8).split('/');
    const device = home.get(deviceId);
    if (!device) return null;
    if (field === 'state') return isOn(device);
    if (field === 'value') return device.value;
    return null;
  }

  function runAction(address) {
    if (!address?.startsWith('device://')) return;
    const [, rest] = address.split('device://');
    const [deviceId, command] = rest.split('/');
    const device = home.get(deviceId);
    if (!device) {
      toast('插件动作已提交');
      return;
    }
    if (command === 'power') home.setPower(deviceId, !isOn(device));
    else if (command === 'brightness') {
      const next = device.value >= 60 ? 20 : 80;
      home.setValue(deviceId, next);
      toast(`${device.extra.name}亮度 ${next}%`);
    } else toast(`已提交 ${device.extra.name} 指令`);
  }

  function renderSchemaNode(node) {
    const wrapper = document.createElement('div');
    if (node.type === 'text') {
      wrapper.className = 'ui-card';
      wrapper.innerHTML = `<h4>${escapeHtml(node.title)}</h4><p>${escapeHtml(node.content ?? '')}</p>`;
    } else if (node.type === 'card') {
      wrapper.className = 'ui-card';
      wrapper.innerHTML = `<h4>${escapeHtml(node.title)}</h4>`;
      for (const child of node.children ?? []) wrapper.appendChild(renderSchemaNode(child));
    } else if (node.type === 'switch') {
      const row = document.createElement('div');
      row.className = 'ui-row';
      const bound = resolveBind(node.bind);
      row.innerHTML = `<span style="font-size:12.5px">${escapeHtml(node.title)}</span>`;
      const button = document.createElement('button');
      button.className = 'switch';
      button.type = 'button';
      button.setAttribute('role', 'switch');
      button.setAttribute('aria-checked', String(Boolean(bound)));
      button.addEventListener('click', () => {
        runAction(node.action);
        button.setAttribute('aria-checked', String(button.getAttribute('aria-checked') !== 'true'));
      });
      row.appendChild(button);
      wrapper.appendChild(row);
    } else if (node.type === 'slider') {
      wrapper.className = 'ui-slider-block';
      const bound = Number(resolveBind(node.bind) ?? 0);
      wrapper.innerHTML = `
        <div class="ui-row"><h4>${escapeHtml(node.title)}</h4><span class="ui-value" style="font-size:13px">${bound}%</span></div>
        <div class="slider-row" style="margin-top:12px">
          <input type="range" min="${node.min ?? 0}" max="${node.max ?? 100}" value="${bound}" style="--p:${bound}%">
        </div>`;
      const slider = $('input', wrapper);
      slider.addEventListener('input', () => {
        slider.style.setProperty('--p', `${slider.value}%`);
        $('.ui-value', wrapper).textContent = `${slider.value}%`;
      });
      slider.addEventListener('change', () => {
        const [deviceId] = node.action.replace('device://', '').split('/');
        home.setValue(deviceId, Number(slider.value));
      });
    } else if (node.type === 'chart') {
      wrapper.className = 'ui-card';
      const points = Array.from({ length: 24 }, (_, i) => 23.4 + Math.sin(i / 3.4) * 1.4 + Math.sin(i / 1.7) * 0.3);
      const min = Math.min(...points) - 0.6;
      const max = Math.max(...points) + 0.6;
      const coords = points.map((value, i) => {
        const x = (i / (points.length - 1)) * 100;
        const y = 100 - ((value - min) / (max - min)) * 100;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      });
      wrapper.innerHTML = `
        <div class="ui-row"><h4>${escapeHtml(node.title)}</h4><span style="font-size:11px;color:var(--ink-3)">24h · 平均</span></div>
        <svg class="spark" viewBox="0 0 100 100" preserveAspectRatio="none">
          <defs><linearGradient id="sparkFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#7a5af8" stop-opacity="0.22"/>
            <stop offset="100%" stop-color="#7a5af8" stop-opacity="0"/>
          </linearGradient></defs>
          <polygon class="area" fill="url(#sparkFill)" points="0,100 ${coords.join(' ')} 100,100"/>
          <polyline points="${coords.join(' ')}"/>
        </svg>`;
    } else if (node.type === 'button') {
      wrapper.innerHTML = `<button class="btn block" type="button">${escapeHtml(node.title)}</button>`;
      $('button', wrapper).addEventListener('click', () => runAction(node.action));
    } else if (node.type === 'input') {
      wrapper.className = 'ui-card';
      wrapper.innerHTML = `<h4>${escapeHtml(node.title)}</h4><input class="text-input" style="margin-top:8px" placeholder="${escapeHtml(node.placeholder ?? '')}">`;
    }
    return wrapper;
  }

  function openPlugin() {
    els.pluginTitle.textContent = sampleSchema.title;
    els.pluginBody.innerHTML = '';
    for (const child of sampleSchema.children) els.pluginBody.appendChild(renderSchemaNode(child));
    els.plugin.hidden = false;
    $('#plugin-scrim').hidden = false;
  }

  function closePlugin() {
    els.plugin.hidden = true;
    $('#plugin-scrim').hidden = true;
  }

  $('#plugin-close').addEventListener('click', closePlugin);
  $('#plugin-scrim').addEventListener('click', closePlugin);

  /* ---------------- toast ---------------- */
  function toast(message, type = 'info', duration = 3200) {
    const node = document.createElement('div');
    node.className = `toast ${type}`;
    node.innerHTML = `<span class="toast-dot"></span><span>${escapeHtml(message)}</span>`;
    els.toasts.appendChild(node);
    setTimeout(() => {
      node.classList.add('leaving');
      setTimeout(() => node.remove(), 260);
    }, duration);
  }

  /* ---------------- 订阅 ---------------- */
  store.subscribe(() => {
    syncConnection();
    syncDevices();
    syncTranscript();
    syncSuggestions();
    syncDialog();
    if (els.sheet.hidden === false) {
      // 保持设置弹层内容同步（开关状态由本地先行更新，这里只同步连接状态）
      const statusText = $('#conn-text', els.sheet);
      if (statusText) {
        const { connection } = store.get();
        statusText.textContent = { online: '已连接', connecting: '连接中…', offline: '未连接' }[connection];
        $('#conn-dot', els.sheet)?.classList.toggle('ok', connection === 'online');
      }
    }
  });

  buildDevices();
  buildScenes();
  renderSettings();
  els.settingsBtn.addEventListener('click', () => { renderSettings(); openSheet(); });
  els.sheetBackdrop.addEventListener('click', closeSheet);

  // 首次渲染时再补一次（等待 devices 初始值）
  syncDevices();

  return {
    toast,
    requestConfirm: confirmAction,
    openPlugin,
    update: () => syncDevices(),
    refreshModels,
  };
}


