/** 设置 · 连接：服务来源（内置 / 远程）、地址与折叠令牌、状态与重连。 */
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

function stateOf(connection) {
  const label = CONNECTION_LABELS[connection] ?? connection;
  const stateClass = connection === 'online' ? 'ok' : connection === 'connecting' ? 'wait' : '';
  return { label, stateClass };
}

function builtinAddress(platform) {
  try {
    return new URL(String(platform?.builtinServer?.url?.() ?? '')).host || '127.0.0.1:8899';
  } catch {
    return '127.0.0.1:8899';
  }
}

function builtinHtml(available, address = '127.0.0.1:8899') {
  if (!available) {
    return `
      <section class="setting-group">
        <h3 class="setting-group-title">内置服务</h3>
        <p class="setting-hint">当前构建没有内置服务（需要用 <code>-PghostNode=on</code> 打包）。</p>
      </section>`;
  }
  return `
    <section class="setting-group">
      <h3 class="setting-group-title">内置服务</h3>
      <div class="setting-field">
        <div class="setting-label"><span>地址</span><small>只在本机回环</small></div>
        <div class="setting-control"><code class="conn-code">${escapeHtml(address)}</code></div>
      </div>
      <div class="setting-field">
        <div class="setting-label"><span>访问令牌</span><small>首次启动随机生成，保存在本机</small></div>
        <div class="setting-control"><code class="conn-code">•••• 已托管</code></div>
      </div>
      <button class="btn accent block conn-save" type="button" id="reconnect-now">重新连接</button>
    </section>`;
}

function remoteHtml(settings, hasToken, masked) {
  return `
    <section class="setting-group">
      <h3 class="setting-group-title">远程服务</h3>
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
      <h3 class="setting-group-title">设备配对</h3>
      <div class="setting-stack">
        <span class="setting-label">
          <span>6 位配对码</span>
          <small>后台「设备配对」生成，5 分钟内有效、只能用一次</small>
        </span>
        <input class="text-input" id="pair-code" inputmode="numeric" maxlength="6"
          placeholder="000000" autocomplete="one-time-code" spellcheck="false" />
      </div>
      <button class="btn block" type="button" id="pair-go">用配对码连接</button>
      <p class="setting-hint">配对后本机保存一张独立令牌，可在后台单独撤销，不再共用主令牌。</p>
    </section>`;
}

function builtinCopy(platform) {
  const desktop = platform?.kind === 'desktop';
  return {
    mode: desktop
      ? '内置服务随桌面安装包运行在本机，开箱即用；远程服务连接局域网里的另一台服务端。'
      : '内置服务在平板上直接运行，开箱即用；远程服务连接局域网里的电脑。',
    meta: desktop ? '内置服务由本机托管' : '内置服务由平板托管',
  };
}

export function renderConnection({ settings, connection, platform }) {
  const builtinAvailable = Boolean(platform?.builtinServer?.available?.());
  const builtinHost = builtinAddress(platform);
  const mode = settings.serverMode === 'builtin' && builtinAvailable ? 'builtin' : 'remote';
  const { label, stateClass } = stateOf(connection);
  const hasToken = Boolean(settings.wsToken);
  const masked = maskToken(settings.wsToken);
  const copy = builtinCopy(platform);

  return `
    <section class="setting-group">
      <h3 class="setting-group-title">服务来源</h3>
      <div class="seg-options" role="group" aria-label="服务来源">
        <button class="seg-btn ${mode === 'builtin' ? 'active' : ''}" type="button" data-server-mode="builtin"
          aria-pressed="${mode === 'builtin'}" ${builtinAvailable ? '' : 'disabled'}>内置服务</button>
        <button class="seg-btn ${mode === 'remote' ? 'active' : ''}" type="button" data-server-mode="remote"
          aria-pressed="${mode === 'remote'}">远程服务</button>
      </div>
      <p class="setting-hint">${builtinAvailable
        ? copy.mode
        : '当前环境没有内置服务（浏览器预览，或未开启 ghostNode 的构建），只能连接远程服务。'}</p>
    </section>

    ${mode === 'builtin' ? builtinHtml(builtinAvailable, builtinHost) : remoteHtml(settings, hasToken, masked)}

    <section class="setting-group">
      <h3 class="setting-group-title">状态</h3>
      <div class="connection-status">
        <span class="status-pill ${stateClass}" id="conn-text">${escapeHtml(label)}</span>
        <span class="status-meta">${mode === 'builtin' ? copy.meta : 'AstrBot 由服务端托管'}</span>
      </div>
    </section>`;
}

export function bindConnection(root, { actions, toast, rerender }) {
  for (const button of root.querySelectorAll('[data-server-mode]')) {
    button.addEventListener('click', () => {
      if (button.disabled) return;
      const mode = button.getAttribute('data-server-mode');
      if (button.classList.contains('active')) return;
      actions.updateSettings({ serverMode: mode });
      actions.reconnect?.();
      toast(mode === 'builtin' ? '已切换到内置服务' : '已切换到远程服务');
      rerender?.();
    });
  }

  root.querySelector('#reconnect-now')?.addEventListener('click', () => {
    actions.reconnect?.();
    toast('正在重新连接内置服务');
  });

  const addressInput = root.querySelector('#ws-url');
  const tokenInput = root.querySelector('#ws-token');
  if (!addressInput) return;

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

  root.querySelector('#pair-go')?.addEventListener('click', async () => {
    const address = String(addressInput?.value ?? '').trim();
    if (!validAddress(address)) {
      toast('服务器地址需为 ws:// 或 wss:// 开头', 'warn', 4200);
      return;
    }
    const code = String(root.querySelector('#pair-code')?.value ?? '').trim();
    if (!/^\d{6}$/.test(code)) {
      toast('请输入 6 位配对码', 'warn', 4200);
      return;
    }
    const button = root.querySelector('#pair-go');
    if (button) button.disabled = true;
    try {
      // 先落地址：配对动作从 store 里读服务器地址
      actions.updateSettings({ wsUrl: address });
      const result = await actions.pair?.(code);
      if (result) rerender?.();
    } finally {
      if (button) button.disabled = false;
    }
  });
}
