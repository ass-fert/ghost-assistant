/**
 * 运行日志面板：过滤、清空、复制诊断包（脱敏）。
 * 只操作传入的 logBuffer，不直接依赖 store / 网络。
 */
import { buildDiagnostics, redactValue } from '../../core/log-buffer.js';
import { escapeHtml } from '../../shared/dom.js';

export const LOG_LEVELS = [
  ['all', '全部'],
  ['debug', '调试'],
  ['info', '信息'],
  ['warn', '警告'],
  ['error', '错误'],
];

function pad2(value) {
  return String(value).padStart(2, '0');
}

function clock(ts) {
  const date = new Date(ts);
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

export function logEntriesHtml(entries) {
  if (!entries.length) return '<p class="log-empty">暂无日志</p>';
  return entries
    .map((entry) => {
      const data = entry.data === undefined ? '' : `<span class="log-data">${escapeHtml(JSON.stringify(redactValue(entry.data)))}</span>`;
      return `<div class="log-row log-${entry.level}">
        <span class="log-time">${clock(entry.ts)}</span>
        <span class="log-level">${escapeHtml(entry.level)}</span>
        <span class="log-scope">${escapeHtml(entry.scope)}</span>
        <span class="log-msg">${escapeHtml(entry.message)}${data}</span>
      </div>`;
    })
    .join('');
}

export function logPanelHtml() {
  return `
    <section class="setting-group" id="log-panel">
      <h3 class="setting-group-title">运行日志</h3>
      <div class="log-toolbar">
        <select class="text-input" id="log-level" aria-label="日志级别">
          ${LOG_LEVELS.map(([value, label]) => `<option value="${value}">${label}</option>`).join('')}
        </select>
        <select class="text-input" id="log-scope" aria-label="日志来源">
          <option value="all">全部来源</option>
        </select>
      </div>
      <input class="text-input" id="log-filter" placeholder="过滤关键字" spellcheck="false" />
      <div class="log-list" id="log-list" role="log" aria-label="运行日志"></div>
      <div class="setting-actions">
        <button class="btn" type="button" id="log-copy">复制诊断包</button>
        <button class="btn" type="button" id="log-clear">清空</button>
      </div>
      <p class="sheet-note">诊断包会自动隐藏令牌与 API key；把整段贴给维护者即可。</p>
    </section>`;
}

async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return true;
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  const ok = document.execCommand?.('copy') ?? false;
  area.remove();
  return ok;
}

export function bindLogPanel(root, { logs, toast, appVersion = '', connection = '', settingsVersion = null }) {
  const listNode = root.querySelector?.('#log-list');
  const levelNode = root.querySelector?.('#log-level');
  const scopeNode = root.querySelector?.('#log-scope');
  const filterNode = root.querySelector?.('#log-filter');
  if (!listNode || !logs) return () => {};

  const state = { level: 'all', scope: 'all', query: '' };
  let scheduled = false;

  function refreshScopes() {
    if (!scopeNode) return;
    const scopes = logs.scopes();
    const current = state.scope;
    scopeNode.innerHTML = '<option value="all">全部来源</option>'
      + scopes.map((scope) => `<option value="${escapeHtml(scope)}">${escapeHtml(scope)}</option>`).join('');
    scopeNode.value = scopes.includes(current) ? current : 'all';
    state.scope = scopeNode.value;
  }

  function refreshList({ forceBottom = false } = {}) {
    // 只有用户本来就贴在底部时才自动跟随新日志；向上翻看历史时不打断
    const distance = listNode.scrollHeight - listNode.scrollTop - listNode.clientHeight;
    const stick = !Number.isFinite(distance) || distance < 40;
    listNode.innerHTML = logEntriesHtml(logs.list(state));
    if ((forceBottom || stick) && Number.isFinite(listNode.scrollHeight)) {
      listNode.scrollTop = listNode.scrollHeight;
    }
  }

  function refreshAll({ forceBottom = false } = {}) {
    refreshScopes();
    refreshList({ forceBottom });
  }

  const unsubscribe = logs.subscribe(() => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      refreshAll();
    });
  });

  levelNode?.addEventListener('change', () => {
    state.level = levelNode.value;
    refreshList({ forceBottom: true });
  });
  scopeNode?.addEventListener('change', () => {
    state.scope = scopeNode.value;
    refreshList({ forceBottom: true });
  });
  filterNode?.addEventListener('input', () => {
    state.query = filterNode.value;
    refreshList({ forceBottom: true });
  });

  root.querySelector?.('#log-copy')?.addEventListener('click', async () => {
    const text = buildDiagnostics({
      entries: logs.all(),
      appVersion,
      connection,
      settingsVersion,
    });
    try {
      const ok = await copyText(text);
      toast?.(ok ? '诊断包已复制' : '复制失败，请手动选择日志', ok ? 'info' : 'warn');
    } catch (error) {
      toast?.(`复制失败：${error.message}`, 'warn', 4000);
    }
  });

  root.querySelector?.('#log-clear')?.addEventListener('click', () => {
    logs.clear();
    toast?.('日志已清空', 'info', 1600);
  });

  refreshAll();
  return unsubscribe;
}
