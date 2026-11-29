/** 面板栏 HTML（纯函数）：自带在前、下载在后，底部控制台入口。 */
import { escapeHtml } from '../../shared/dom.js';

/** 栏内文字 2–3 字；完整标题放 title 属性。 */
export function railLabel(title) {
  return [...String(title ?? '')].slice(0, 3).join('') || '面板';
}

function panelButton(panel, activeId) {
  const active = panel.id === activeId;
  return `
    <button class="panel-rail-btn ${active ? 'active' : ''}" type="button"
      data-panel="${escapeHtml(panel.id)}" title="${escapeHtml(panel.title)}"
      aria-pressed="${active}" aria-label="${escapeHtml(panel.title)}">
      <span class="panel-rail-icon" aria-hidden="true">${escapeHtml(panel.icon ?? '🧩')}</span>
      <span class="panel-rail-label">${escapeHtml(railLabel(panel.title))}</span>
    </button>`;
}

export function railHtml({ panels = [], activeId = null, consoleBadge = 0 } = {}) {
  const builtins = panels.filter((panel) => panel.source === 'builtin');
  const downloaded = panels.filter((panel) => panel.source === 'downloaded');
  return `
    <button class="panel-rail-btn panel-rail-toggle" type="button" data-panel-toggle
      aria-label="展开面板栏" title="展开面板栏">
      <span class="panel-rail-icon" aria-hidden="true">▤</span>
      <span class="panel-rail-label">面板</span>
    </button>
    ${builtins.map((panel) => panelButton(panel, activeId)).join('')}
    ${downloaded.length ? `<span class="panel-rail-sep" aria-hidden="true"></span>${downloaded.map((panel) => panelButton(panel, activeId)).join('')}` : ''}
    <span class="panel-rail-spacer"></span>
    <button class="panel-rail-btn panel-rail-console" type="button" data-panel-console
      aria-label="控制台" title="控制台">
      <span class="panel-rail-icon" aria-hidden="true">▦</span>
      <span class="panel-rail-label">控制台</span>
      <span class="panel-rail-badge" ${consoleBadge > 0 ? '' : 'hidden'}>${consoleBadge > 99 ? '99+' : consoleBadge}</span>
    </button>`;
}

export function emptyPanelHtml() {
  return `
    <div class="panel-card panel-empty">
      <span class="panel-empty-icon" aria-hidden="true">🪟</span>
      <h3>面板都关掉了</h3>
      <p>在控制台里可以重新打开「家」或其他面板；关闭只影响显示，数据都会保留。</p>
      <button class="btn accent" type="button" data-panel-manage>打开面板管理</button>
    </div>`;
}

export function panelErrorHtml(panel, error) {
  return `
    <div class="panel-card panel-error" role="alert">
      <span class="panel-error-icon" aria-hidden="true">⚠️</span>
      <h3>${escapeHtml(panel?.title ?? '面板')}加载失败</h3>
      <p>${escapeHtml(String(error?.message ?? error ?? '未知错误'))}</p>
      <div class="panel-error-actions">
        <button class="btn" type="button" data-panel-retry>重试</button>
        <button class="btn ghost" type="button" data-panel-manage>面板管理</button>
      </div>
    </div>`;
}
