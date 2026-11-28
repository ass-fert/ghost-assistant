/**
 * 设置弹层：连接、语音与形象、控制台入口、演示、设备权限。
 * 每次打开时整块重渲染；模型下拉在模型导入/切换后由 refreshModels() 局部更新。
 */
import { DEFAULT_MODEL_ID, listModels } from '../core/models.js';
import { $, escapeHtml } from '../shared/dom.js';

const PERMISSION_LABELS = {
  mic: '麦克风', notifications: '通知', contacts: '联系人', phone: '电话', sms: '短信',
  location: '定位', backgroundLocation: '后台定位', bluetooth: '蓝牙/附近', media: '文件/媒体',
  allFiles: '所有文件', overlay: '悬浮窗', battery: '电池白名单', owner: '设备所有者', kiosk: 'Kiosk',
};

export function createSettingsSheet({ store, home, actions, toast, platform }) {
  const sheet = document.getElementById('settings-sheet');
  const backdrop = document.getElementById('sheet-backdrop');

  function open() {
    sheet.hidden = false;
    backdrop.hidden = false;
    requestAnimationFrame(() => {
      sheet.classList.add('open');
      backdrop.classList.add('open');
    });
  }

  function close() {
    sheet.classList.remove('open');
    backdrop.classList.remove('open');
    setTimeout(() => {
      sheet.hidden = true;
      backdrop.hidden = true;
    }, 340);
  }

  function refreshModels() {
    const select = $('#model-select', sheet);
    if (!select) return;
    const current = store.get().settings.modelId ?? DEFAULT_MODEL_ID;
    select.innerHTML = listModels()
      .map((model) => `<option value="${model.id}" ${model.id === current ? 'selected' : ''}>${escapeHtml(model.name)}</option>`)
      .join('');
    select.value = current;
  }

  function render() {
    const { settings, connection } = store.get();
    const statusText = { online: '已连接', connecting: '连接中…', offline: '未连接' }[connection];
    sheet.innerHTML = `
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
        幽灵 AI 管家 · <span id="app-version">Web 预览</span><br />Cubism 原生渲染 + AstrBot 事件协议
      </p>
    `;

    const versionNode = $('#app-version', sheet);
    const version = platform.appVersion();
    if (versionNode && version) versionNode.textContent = `v${version}`;

    $('[data-close]', sheet).addEventListener('click', close);
    $('#save-conn', sheet).addEventListener('click', () => {
      const url = $('#ws-url', sheet).value.trim();
      if (!url) return;
      actions.updateSettings({ wsUrl: url });
      actions.reconnect();
      toast('已保存连接地址');
      close();
    });
    $('#ping-conn', sheet).addEventListener('click', () => actions.reconnect());
    for (const button of sheet.querySelectorAll('[data-console]')) {
      button.addEventListener('click', () => {
        close();
        actions.openConsole?.(button.dataset.console);
      });
    }
    $('#demo-alert', sheet).addEventListener('click', () => home.triggerDemoAlert());
    $('#model-select', sheet)?.addEventListener('change', (event) => {
      actions.setModel?.(event.target.value);
    });
    const modelFile = $('#model-file', sheet);
    $('#import-model', sheet)?.addEventListener('click', () => modelFile?.click());
    modelFile?.addEventListener('change', async () => {
      const file = modelFile.files?.[0];
      modelFile.value = '';
      if (file) await actions.importModel?.(file);
    });

    const permNode = $('#perm-status', sheet);
    const refreshPermStatus = () => {
      if (!permNode) return;
      if (!platform.permissions.supported) {
        permNode.textContent = '网页预览模式，无系统权限';
        return;
      }
      const status = platform.permissions.status();
      if (!status) {
        permNode.textContent = '权限状态读取失败';
        return;
      }
      permNode.innerHTML = Object.entries(PERMISSION_LABELS)
        .map(([key, label]) => `<span class="perm-item ${status[key] ? 'on' : ''}">${label} ${status[key] ? '✓' : '—'}</span>`)
        .join('');
    };
    refreshPermStatus();

    $('#req-perms', sheet)?.addEventListener('click', () => {
      platform.permissions.requestAll();
      window.setTimeout(refreshPermStatus, 1200);
    });
    $('#req-overlay', sheet)?.addEventListener('click', () => platform.permissions.openOverlay());
    $('#req-files', sheet)?.addEventListener('click', () => platform.permissions.openAllFiles());
    $('#req-bg-loc', sheet)?.addEventListener('click', () => platform.permissions.requestBackgroundLocation());
    $('#req-battery', sheet)?.addEventListener('click', () => platform.permissions.requestBattery());
    $('#app-settings', sheet)?.addEventListener('click', () => platform.permissions.openAppSettings());
    $('#kiosk-toggle', sheet)?.addEventListener('click', () => {
      if (!platform.kiosk.supported) return;
      if (platform.kiosk.enable()) {
        toast('已进入 Kiosk 锁定');
        refreshPermStatus();
      } else {
        toast('需要先设为设备所有者，或已处于锁定任务', 'warn', 5200);
      }
    });

    for (const toggle of sheet.querySelectorAll('[data-setting]')) {
      toggle.addEventListener('click', () => {
        const key = toggle.dataset.setting;
        const value = toggle.getAttribute('aria-checked') !== 'true';
        toggle.setAttribute('aria-checked', String(value));
        if (key === 'voiceWatch') actions.setVoiceWatch?.(value);
        else actions.updateSettings({ [key]: value });
      });
    }
  }

  backdrop?.addEventListener('click', close);

  return {
    render,
    open,
    close,
    refreshModels,
    get isOpen() {
      return sheet.classList.contains('open');
    },
  };
}
