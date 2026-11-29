/** 设置 · 连接：地址、折叠的令牌、紧凑状态与一个重连按钮。 */
import { maskToken } from '../../core/ws-url.js';
import { escapeHtml } from '../../shared/dom.js';
import { CONNECTION_LABELS } from './navigation.js';

function validAddress(address) {
  try {
    const url = new URL(address);
    return url.protocol === 'ws:' || url.protocol === 'wss:';
  } catch {
    return false;
  }
}

export function renderConnection({ settings, connection }) {
  const label = CONNECTION_LABELS[connection] ?? connection;
  const hasToken = Boolean(settings.wsToken);
  const masked = maskToken(settings.wsToken);
  const stateClass = connection === 'online' ? 'ok' : connection === 'connecting' ? 'wait' : '';
  return `
    <section class="setting-group">
      <h3 class="setting-group-title">服务器</h3>
      <label class="setting-stack">
        <span class="setting-label">
          <span>服务器地址</span>
          <small>不含令牌</small>
        </span>
        <input class="text-input" id="ws-url" value="${escapeHtml(settings.wsUrl)}"
          placeholder="ws://192.168.1.10:8899/ws" spellcheck="false" />
      </label>

      <div class="setting-field token-saved" id="token-saved" ${hasToken ? '' : 'hidden'}>
        <div class="setting-label">
          <span>访问令牌</span>
          <small>已保存 ${escapeHtml(masked)}</small>
        </div>
        <div class="setting-control">
          <button class="link-btn" type="button" id="token-change">更换</button>
        </div>
      </div>

      <div class="setting-stack token-edit" id="token-edit" ${hasToken ? 'hidden' : ''}>
        <span class="setting-label">
          <span>访问令牌</span>
          <small>${hasToken ? '留空保持不变' : '只保存在本机，连接时使用'}</small>
        </span>
        <input class="text-input" id="ws-token" type="password" autocomplete="new-password"
          placeholder="${hasToken ? '输入新令牌' : '服务端启动时打印的 TOKEN'}" spellcheck="false" />
        <div class="token-edit-actions" ${hasToken ? '' : 'hidden'}>
          <button class="link-btn" type="button" id="token-cancel">取消</button>
        </div>
      </div>

      <button class="btn accent block conn-save" type="button" id="save-conn">保存并重连</button>
    </section>

    <section class="setting-group">
      <h3 class="setting-group-title">状态</h3>
      <div class="connection-status">
        <span class="status-pill ${stateClass}" id="conn-text">${escapeHtml(label)}</span>
        <span class="status-meta">AstrBot 由服务端托管</span>
      </div>
    </section>`;
}

export function bindConnection(root, { actions, toast, rerender }) {
  const addressInput = root.querySelector('#ws-url');
  const tokenInput = root.querySelector('#ws-token');
  const savedRow = root.querySelector('#token-saved');
  const editRow = root.querySelector('#token-edit');
  const cancelBtn = root.querySelector('#token-cancel');
  const hasSavedToken = savedRow ? !savedRow.hidden : false;

  const setEditing = (editing, { focus = false } = {}) => {
    if (savedRow) savedRow.hidden = editing || !hasSavedToken;
    if (editRow) editRow.hidden = !editing && hasSavedToken;
    if (cancelBtn?.parentElement) cancelBtn.parentElement.hidden = !hasSavedToken;
    if (editing && focus) tokenInput?.focus();
  };

  root.querySelector('#token-change')?.addEventListener('click', () => {
    if (tokenInput) tokenInput.value = '';
    setEditing(true, { focus: true });
  });

  cancelBtn?.addEventListener('click', () => {
    if (tokenInput) tokenInput.value = '';
    setEditing(false);
  });

  root.querySelector('#save-conn')?.addEventListener('click', () => {
    const address = String(addressInput?.value ?? '').trim();
    if (!validAddress(address)) {
      toast('服务器地址需为 ws:// 或 wss:// 开头', 'warn', 4200);
      return;
    }
    const editing = Boolean(editRow && !editRow.hidden);
    const typedToken = editing ? String(tokenInput?.value ?? '').trim() : '';
    if (!typedToken && !hasSavedToken) {
      toast('请填写访问令牌', 'warn', 4200);
      return;
    }
    // 令牌留空 = 保持原值：只改地址时不必重新输入
    actions.updateSettings(typedToken ? { wsUrl: address, wsToken: typedToken } : { wsUrl: address });
    actions.reconnect();
    toast(typedToken ? '已保存连接并重连' : '已保存地址并重连');
    rerender?.();
  });
}
