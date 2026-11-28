/** table 节点：静态 rows 或 queryKey 拉取，按签名增量重绘。 */
import { make, formatCell, normalizeColumns } from './format.js';
import { HISTORY_TTL_MS } from './constants.js';

/* ------------------------------------------------------------------ */
/* table                                                               */
/* ------------------------------------------------------------------ */

function deriveColumns(rows) {
  const first = rows.find((row) => row && typeof row === 'object');
  if (!first) return [];
  return Object.keys(first).slice(0, 6).map((key) => ({ key, title: key, align: 'left' }));
}

function cellText(key, row) {
  if (row === null || row === undefined) return '—';
  if (typeof row !== 'object') return formatCell(key, row);
  const value = String(key).split('.').reduce((acc, part) => (acc === null || acc === undefined ? acc : acc[part]), row);
  return formatCell(key, value);
}

function rowStamp(row) {
  if (!row || typeof row !== 'object') return '—';
  return `${row.ts ?? row.time ?? ''}`;
}

export function renderTable(node, scope) {
  const card = make('div', 'ui-card');
  const head = make('div', 'ui-row');
  if (node.title) head.appendChild(make('h4', null, node.title));
  const status = make('span', null, '');
  status.style.cssText = 'font-size:11px;color:var(--ink-3)';
  head.appendChild(status);
  card.appendChild(head);

  const wrapper = make('div');
  wrapper.style.cssText = 'margin-top:10px;overflow-x:auto';
  const table = make('table');
  table.style.cssText = 'width:100%;border-collapse:collapse;font-size:11.5px';
  const thead = make('thead');
  const tbody = make('tbody');
  table.appendChild(thead);
  table.appendChild(tbody);
  wrapper.appendChild(table);
  card.appendChild(wrapper);

  const empty = make('p', null, '暂无数据');
  empty.style.display = 'none';
  card.appendChild(empty);

  const columns = normalizeColumns(node.columns);
  let columnsKey = '';
  let signature = null;

  const ensureHead = (cols) => {
    const key = cols.map((column) => `${column.key}:${column.title}`).join('|');
    if (key === columnsKey) return;
    columnsKey = key;
    thead.textContent = '';
    const tr = make('tr');
    for (const column of cols) {
      const th = make('th', null, column.title);
      th.style.cssText = 'padding:0 8px 6px 0;text-align:left;font-weight:550;font-size:10.5px;letter-spacing:0.04em;color:var(--ink-3);border-bottom:1px solid rgba(23,22,30,0.07)';
      if (column.align === 'right') th.style.textAlign = 'right';
      tr.appendChild(th);
    }
    thead.appendChild(tr);
  };

  const renderRows = (rows) => {
    const list = Array.isArray(rows) ? rows : [];
    if (!list.length) {
      thead.textContent = '';
      tbody.textContent = '';
      columnsKey = '';
      signature = null;
      wrapper.style.display = 'none';
      empty.style.display = '';
      status.textContent = '';
      return;
    }
    wrapper.style.display = '';
    empty.style.display = 'none';
    status.textContent = `${list.length} 行`;

    const cols = columns.length ? columns : deriveColumns(list);
    if (!cols.length) return;
    ensureHead(cols);

    // 轻量签名：行数 + 首末时间，变化才重建 tbody
    const sig = `${list.length}|${rowStamp(list[0])}|${rowStamp(list[list.length - 1])}|${cols.length}`;
    if (sig === signature) return;
    signature = sig;
    tbody.textContent = '';
    for (const row of list) {
      const tr = make('tr');
      for (const column of cols) {
        const td = make('td', null, cellText(column.key, row));
        td.style.cssText = 'padding:6px 8px 6px 0;border-bottom:1px solid rgba(23,22,30,0.05);color:var(--ink-2);font-variant-numeric:tabular-nums';
        if (column.align === 'right') td.style.textAlign = 'right';
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
  };

  if (Array.isArray(node.rows)) {
    renderRows(node.rows);
    return card;
  }

  let loading = false;
  let lastFetchAt = 0;
  const refresh = async () => {
    if (!node.queryKey || scope.isDestroyed() || loading) return;
    if (Date.now() - lastFetchAt < HISTORY_TTL_MS) return;
    loading = true;
    try {
      const rows = await scope.fetchHistory(node.queryKey);
      if (scope.isDestroyed()) return;
      lastFetchAt = Date.now();
      renderRows(rows);
    } finally {
      loading = false;
    }
  };
  refresh();
  scope.addSyncer(refresh);
  return card;
}
