/**
 * uiSchema 渲染引擎（对应 :ui-engine 模块）。
 *
 * schema 顶层 {type:'page', schemaVersion, title, children}，
 * 支持节点：text / card / group / switch / slider / button / input /
 *          select / colorpicker / table / chart。
 * 地址规范：
 *   bind      state://deviceId/field            field: state | value | online
 *   action    device://deviceId/power|brightness|temperature|...
 *   queryKey  history://deviceId?field=temp&range=24h&agg=avg
 *
 * 约束：
 * - 复用 styles.css 已有类（ui-card / ui-row / ui-value / slider-row / switch /
 *   btn / text-input / spark / eyebrow），不引入新 CSS；
 * - 全部用 createElement / textContent 构建，不拼 innerHTML；
 * - build 只做一次，update() 只同步变化的 DOM；
 * - update() 节流到最多 10 次/秒；输入框聚焦、滑块拖动中不覆盖用户输入。
 */

const SVG_NS = 'http://www.w3.org/2000/svg';
const DEFAULT_COLOR = '#7a5af8';
/** update() 最小间隔：100ms，即最多 10 次/秒。 */
const UPDATE_INTERVAL_MS = 100;
/** history:// 查询结果缓存时长，避免图表每次 update 都打一次查询。 */
const HISTORY_TTL_MS = 15000;

const HISTORY_AGG_LABELS = { raw: '原始', avg: '平均', max: '最大', min: '最小' };

/* ------------------------------------------------------------------ */
/* DOM 小工具                                                          */
/* ------------------------------------------------------------------ */

function make(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function makeSvg(tag, attributes) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attributes ?? {})) node.setAttribute(key, String(value));
  return node;
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

/* ------------------------------------------------------------------ */
/* 值格式化与判断                                                      */
/* ------------------------------------------------------------------ */

function formatValue(value) {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'number') return Number.isFinite(value) ? String(Math.round(value * 100) / 100) : '—';
  if (typeof value === 'boolean') return value ? '开' : '关';
  return String(value);
}

function formatCell(key, value) {
  if (value === undefined || value === null || value === '') return '—';
  if (typeof value === 'object') return '—';
  const lower = String(key).toLowerCase();
  if (['ts', 'time', 'timestamp', 'hour'].includes(lower) && typeof value === 'number' && value > 1e11) {
    const date = new Date(value);
    return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  }
  return formatValue(value);
}

/** 状态类字段（on / off / open / locked...）的布尔化。 */
function isOnLike(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value > 0;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    return !['', 'off', 'false', 'closed', 'locked', 'idle', '0', 'no', '关', '关闭'].includes(normalized);
  }
  return Boolean(value);
}

function normalizeColor(value, fallback = DEFAULT_COLOR) {
  const text = String(value ?? '').trim();
  if (/^#[0-9a-f]{6}$/i.test(text)) return text.toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(text)) {
    return `#${text[1]}${text[1]}${text[2]}${text[2]}${text[3]}${text[3]}`.toLowerCase();
  }
  return fallback;
}

function normalizeColumns(columns) {
  if (!Array.isArray(columns)) return [];
  return columns
    .filter((column) => column !== null && column !== undefined)
    .map((column) => {
      if (typeof column === 'string') return { key: column, title: column, align: 'left' };
      const key = String(column.key ?? column.field ?? column.title ?? '');
      return {
        key,
        title: String(column.title ?? column.label ?? key),
        align: column.align === 'right' ? 'right' : 'left',
      };
    })
    .filter((column) => column.key);
}

function normalizeOptions(options) {
  if (!Array.isArray(options)) return [];
  return options
    .filter((option) => option !== null && option !== undefined)
    .map((option) => {
      if (option && typeof option === 'object') {
        return { label: String(option.label ?? option.title ?? option.value ?? ''), value: option.value ?? option.label ?? '' };
      }
      return { label: String(option), value: option };
    });
}

function childrenOf(node) {
  return Array.isArray(node?.children) ? node.children : [];
}

/* ------------------------------------------------------------------ */
/* 地址解析                                                            */
/* ------------------------------------------------------------------ */

/** state://deviceId/field */
function parseStateAddress(address) {
  if (typeof address !== 'string' || !address.startsWith('state://')) return null;
  const rest = address.slice('state://'.length);
  const slash = rest.indexOf('/');
  const deviceId = (slash >= 0 ? rest.slice(0, slash) : rest).trim();
  const field = (slash >= 0 ? rest.slice(slash + 1) : 'state').trim() || 'state';
  if (!deviceId) return null;
  return { deviceId, field };
}

/** history://deviceId?field=temp&range=24h&agg=avg */
function parseHistoryAddress(address) {
  if (typeof address !== 'string' || !address.startsWith('history://')) return null;
  const rest = address.slice('history://'.length);
  const mark = rest.indexOf('?');
  const path = mark >= 0 ? rest.slice(0, mark) : rest;
  const query = mark >= 0 ? rest.slice(mark + 1) : '';
  const params = {};
  for (const pair of query.split('&')) {
    if (!pair) continue;
    const [rawKey, rawValue = ''] = pair.split('=');
    try {
      params[decodeURIComponent(rawKey)] = decodeURIComponent(rawValue);
    } catch {
      params[rawKey] = rawValue;
    }
  }
  return { deviceId: path.replace(/\/+$/, ''), ...params };
}

/** visibleWhen：`state://id/field == "on"`，仅支持 == != > <。 */
const VISIBLE_PATTERN = /^\s*(state:\/\/[^\s]+?)\s*(==|!=|>=|<=|>|<)\s*(.+?)\s*$/;

function parseVisibleWhen(expression) {
  if (typeof expression !== 'string') return null;
  const match = VISIBLE_PATTERN.exec(expression);
  if (!match) return null;
  let expected = match[3];
  if ((expected.startsWith('"') && expected.endsWith('"')) || (expected.startsWith("'") && expected.endsWith("'"))) {
    expected = expected.slice(1, -1);
  } else if (/^-?[0-9]+(?:\.[0-9]+)?$/.test(expected)) {
    expected = Number(expected);
  } else if (expected === 'true' || expected === 'false') {
    expected = expected === 'true';
  }
  return { address: match[1], op: match[2], value: expected };
}

function compareBinding(actual, op, expected) {
  if (actual === undefined) return false;
  if (op === '==' || op === '!=') {
    let equal;
    if (typeof expected === 'boolean') equal = isOnLike(actual) === expected;
    else if (typeof expected === 'number') equal = Number(actual) === expected;
    else equal = String(actual) === String(expected);
    return op === '==' ? equal : !equal;
  }
  const left = Number(actual);
  const right = Number(expected);
  if (!Number.isFinite(left) || !Number.isFinite(right)) return false;
  if (op === '>') return left > right;
  if (op === '<') return left < right;
  if (op === '>=') return left >= right;
  if (op === '<=') return left <= right;
  return false;
}

/* ------------------------------------------------------------------ */
/* ctx 归一化                                                          */
/* ------------------------------------------------------------------ */

function normalizeContext(ctx) {
  const source = ctx && typeof ctx === 'object' ? ctx : {};
  return {
    getDevice: typeof source.getDevice === 'function' ? source.getDevice : () => null,
    listDevices: typeof source.listDevices === 'function' ? source.listDevices : () => [],
    can: typeof source.can === 'function' ? source.can : null,
    onAction: typeof source.onAction === 'function' ? source.onAction : () => undefined,
    history: typeof source.history === 'function' ? source.history : () => [],
    toast: typeof source.toast === 'function' ? source.toast : () => undefined,
  };
}

/* ------------------------------------------------------------------ */
/* 节点渲染                                                            */
/* ------------------------------------------------------------------ */

function safeRenderNode(node, scope) {
  if (!node || typeof node !== 'object') return null;
  try {
    return renderNode(node, scope);
  } catch (error) {
    console.warn('[ui-engine] 节点渲染失败，已跳过：', node.type, error);
    return null;
  }
}

function renderNode(node, scope) {
  const type = String(node.type ?? '').toLowerCase();

  // 权限：bind / action 任一被拒绝就整节点跳过，绝不让单节点失败拖垮整页
  if (!scope.allowed(node.bind) || !scope.allowed(node.action)) {
    console.warn('[ui-engine] 无权限，已跳过节点：', type, node.bind ?? node.action);
    return null;
  }

  const element = createNodeElement(node, type, scope);
  if (!element) return null;
  if (node.visibleWhen) scope.bindVisible(element, node.visibleWhen);
  return element;
}

function createNodeElement(node, type, scope) {
  switch (type) {
    case 'text': return renderText(node, scope);
    case 'card': return renderCard(node, scope);
    case 'group': return renderGroup(node, scope);
    case 'switch': return renderSwitch(node, scope);
    case 'slider': return renderSlider(node, scope);
    case 'button': return renderButton(node, scope);
    case 'input': return renderInput(node, scope);
    case 'select': return renderSelect(node, scope);
    case 'colorpicker': return renderColorPicker(node, scope);
    case 'table': return renderTable(node, scope);
    case 'chart': return renderChart(node, scope);
    default:
      console.warn('[ui-engine] 未知节点类型：', node.type);
      return null;
  }
}

function renderText(node, scope) {
  const card = make('div', 'ui-card');
  if (node.title) card.appendChild(make('h4', null, node.title));
  const content = node.content ?? node.text ?? '';
  if (content !== '') card.appendChild(make('p', null, content));
  return card;
}

function renderCard(node, scope) {
  const card = make('div', 'ui-card');
  if (node.title) card.appendChild(make('h4', null, node.title));
  const children = childrenOf(node);
  if (children.length) {
    // 卡片内部用纵向 flex 撑间距，避免新增 CSS
    card.style.display = 'flex';
    card.style.flexDirection = 'column';
    card.style.gap = '10px';
  }
  for (const child of children) {
    const childEl = safeRenderNode(child, scope);
    if (childEl) card.appendChild(childEl);
  }
  return card;
}

function renderGroup(node, scope) {
  const group = make('div');
  group.style.display = 'flex';
  group.style.flexDirection = 'column';
  group.style.gap = '10px';
  if (node.title) group.appendChild(make('p', 'eyebrow', node.title));
  for (const child of childrenOf(node)) {
    const childEl = safeRenderNode(child, scope);
    if (childEl) group.appendChild(childEl);
  }
  return group;
}

function renderSwitch(node, scope) {
  const row = make('div', 'ui-row');
  const label = make('span', null, node.title ?? '开关');
  label.style.fontSize = '12.5px';
  row.appendChild(label);

  const button = make('button', 'switch');
  button.type = 'button';
  button.setAttribute('role', 'switch');
  button.setAttribute('aria-checked', 'false');

  const sync = () => {
    const bound = scope.readBind(node.bind);
    button.setAttribute('aria-checked', String(isOnLike(bound)));
  };
  sync();
  scope.addSyncer(sync);

  button.addEventListener('click', () => {
    const current = button.getAttribute('aria-checked') === 'true';
    const next = !current;
    if (!node.action) {
      scope.toast('该开关未绑定动作');
      return;
    }
    // 先给即时反馈，随后由 update() 以设备真实状态纠偏
    button.setAttribute('aria-checked', String(next));
    scope.dispatch(node.action, { value: next, checked: next });
  });

  row.appendChild(button);
  return row;
}

function renderSlider(node, scope) {
  const min = Number.isFinite(Number(node.min)) ? Number(node.min) : 0;
  const maxValue = Number.isFinite(Number(node.max)) ? Number(node.max) : 100;
  const max = maxValue > min ? maxValue : min + 100;
  const step = Number.isFinite(Number(node.step)) && Number(node.step) > 0 ? Number(node.step) : 1;

  const block = make('div', 'ui-slider-block');
  const row = make('div', 'ui-row');
  const label = make('h4', null, node.title ?? '数值');
  const valueEl = make('span', 'ui-value', '—');
  valueEl.style.fontSize = '13px';
  row.appendChild(label);
  row.appendChild(valueEl);

  const sliderRow = make('div', 'slider-row');
  sliderRow.style.marginTop = '12px';
  const input = document.createElement('input');
  input.type = 'range';
  input.min = String(min);
  input.max = String(max);
  input.step = String(step);
  input.setAttribute('aria-label', node.title ?? '数值');
  sliderRow.appendChild(input);

  block.appendChild(row);
  block.appendChild(sliderRow);

  const ref = parseStateAddress(node.bind);
  const device = ref ? scope.deviceOf(ref.deviceId) : null;
  const unit = node.unit ?? device?.unit ?? '';

  let dragging = false;
  const paint = (value) => {
    const clamped = Math.min(max, Math.max(min, Number.isFinite(value) ? value : min));
    const percent = ((clamped - min) / (max - min || 1)) * 100;
    input.style.setProperty('--p', `${percent}%`);
    valueEl.textContent = `${formatValue(clamped)}${unit}`;
    return clamped;
  };

  const sync = () => {
    // 拖动中 / 键盘聚焦时不覆盖用户输入
    if (dragging || document.activeElement === input) return;
    const bound = Number(scope.readBind(node.bind));
    if (!Number.isFinite(bound)) return;
    if (Number(input.value) !== bound) input.value = String(bound);
    paint(bound);
  };

  input.addEventListener('input', () => {
    dragging = true;
    paint(Number(input.value));
  });
  input.addEventListener('pointerup', () => {
    dragging = false;
  });
  input.addEventListener('change', () => {
    dragging = false;
    const value = Number(input.value);
    paint(value);
    // 松手只触发一次
    scope.dispatch(node.action, { value, checked: null });
  });

  paint(Number.isFinite(Number(node.value)) ? Number(node.value) : min);
  sync();
  scope.addSyncer(sync);
  return block;
}

function renderButton(node, scope) {
  const wrapper = make('div', 'ui-buttons');
  const button = make('button', node.variant === 'ghost' ? 'btn block ghost' : 'btn block accent', node.title ?? '执行');
  button.type = 'button';
  button.addEventListener('click', () => {
    if (!node.action) {
      scope.toast('该按钮未绑定动作');
      return;
    }
    scope.dispatch(node.action, { value: node.value ?? true, checked: null });
  });
  wrapper.appendChild(button);
  return wrapper;
}

function renderInput(node, scope) {
  const card = make('div', 'ui-card');
  if (node.title) card.appendChild(make('h4', null, node.title));

  const inputType = ['text', 'password', 'number', 'code'].includes(node.inputType) ? node.inputType : 'text';
  const input = make('input', 'text-input');
  input.style.marginTop = '8px';
  if (inputType === 'code') {
    input.type = 'text';
    input.spellcheck = false;
    input.setAttribute('autocomplete', 'off');
    input.style.fontFamily = 'ui-monospace, SFMono-Regular, Menlo, monospace';
  } else {
    input.type = inputType;
  }
  if (inputType === 'number') {
    if (Number.isFinite(Number(node.min))) input.min = String(node.min);
    if (Number.isFinite(Number(node.max))) input.max = String(node.max);
    if (Number.isFinite(Number(node.step))) input.step = String(node.step);
  }
  if (node.placeholder !== undefined) input.placeholder = String(node.placeholder);
  card.appendChild(input);

  const sync = () => {
    if (document.activeElement === input) return; // 正在编辑，不覆盖
    const bound = scope.readBind(node.bind);
    if (bound === undefined) return;
    const next = String(bound);
    if (input.value !== next) input.value = next;
  };
  sync();
  scope.addSyncer(sync);

  const submit = () => {
    if (!node.action) return;
    scope.dispatch(node.action, { value: input.value, checked: null });
  };
  input.addEventListener('change', submit);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      submit();
    }
  });
  return card;
}

function renderSelect(node, scope) {
  const row = make('div', 'ui-row');
  const label = make('span', null, node.title ?? '选项');
  label.style.fontSize = '12.5px';
  row.appendChild(label);

  const select = document.createElement('select');
  select.className = 'text-input';
  select.style.width = 'auto';
  select.style.minWidth = '120px';
  select.style.height = '34px';
  select.setAttribute('aria-label', node.title ?? '选项');
  for (const option of normalizeOptions(node.options)) {
    const item = document.createElement('option');
    item.value = String(option.value);
    item.textContent = option.label;
    select.appendChild(item);
  }
  row.appendChild(select);

  const sync = () => {
    if (document.activeElement === select) return;
    const bound = scope.readBind(node.bind);
    if (bound === undefined) return;
    const next = String(bound);
    if (select.value !== next) select.value = next;
  };
  sync();
  scope.addSyncer(sync);

  select.addEventListener('change', () => {
    scope.dispatch(node.action, { value: select.value, checked: null });
  });
  return row;
}

function renderColorPicker(node, scope) {
  const row = make('div', 'ui-row');
  const label = make('span', null, node.title ?? '颜色');
  label.style.fontSize = '12.5px';
  row.appendChild(label);

  const input = document.createElement('input');
  input.type = 'color';
  input.style.cssText = 'width:44px;height:32px;padding:2px;border-radius:10px;border:1px solid rgba(23,22,30,0.09);background:rgba(255,255,255,0.7);cursor:pointer';
  input.setAttribute('aria-label', node.title ?? '颜色');
  input.value = normalizeColor(node.value);
  row.appendChild(input);

  const sync = () => {
    if (document.activeElement === input) return;
    const bound = scope.readBind(node.bind);
    if (bound === undefined) return;
    const next = normalizeColor(bound, input.value);
    if (input.value !== next) input.value = next;
  };
  sync();
  scope.addSyncer(sync);

  input.addEventListener('change', () => {
    scope.dispatch(node.action, { value: input.value, checked: null });
  });
  return row;
}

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

function renderTable(node, scope) {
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

/* ------------------------------------------------------------------ */
/* chart（内联 SVG，折线 / 柱状）                                       */
/* ------------------------------------------------------------------ */

function chartMeta(node) {
  const query = parseHistoryAddress(node.queryKey);
  const parts = [];
  if (query?.range) parts.push(query.range);
  if (query?.agg) parts.push(HISTORY_AGG_LABELS[query.agg] ?? query.agg);
  return parts.join(' · ') || (node.mode === 'bar' ? '柱状' : '折线');
}

function renderChart(node, scope) {
  const card = make('div', 'ui-card');
  const head = make('div', 'ui-row');
  head.appendChild(make('h4', null, node.title ?? '趋势'));
  const meta = make('span', null, chartMeta(node));
  meta.style.cssText = 'font-size:11px;color:var(--ink-3)';
  head.appendChild(meta);
  card.appendChild(head);

  const svg = makeSvg('svg', { class: 'spark', viewBox: '0 0 100 100', preserveAspectRatio: 'none' });
  svg.style.marginTop = '10px';
  card.appendChild(svg);

  const empty = make('p', null, '暂无数据');
  empty.style.display = 'none';
  card.appendChild(empty);

  const mode = node.mode === 'bar' ? 'bar' : 'line';
  const gradientId = `uispark-${scope.uid()}`;
  const defs = makeSvg('defs');
  const gradient = makeSvg('linearGradient', { id: gradientId, x1: '0', y1: '0', x2: '0', y2: '1' });
  gradient.appendChild(makeSvg('stop', { offset: '0%', 'stop-color': DEFAULT_COLOR, 'stop-opacity': '0.22' }));
  gradient.appendChild(makeSvg('stop', { offset: '100%', 'stop-color': DEFAULT_COLOR, 'stop-opacity': '0' }));
  defs.appendChild(gradient);
  svg.appendChild(defs);

  const area = mode === 'line'
    ? makeSvg('polygon', { class: 'area', fill: `url(#${gradientId})` })
    : null;
  const line = mode === 'line'
    ? makeSvg('polyline', {
      fill: 'none',
      stroke: DEFAULT_COLOR,
      'stroke-width': '1.6',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    })
    : null;
  if (area) svg.appendChild(area);
  if (line) svg.appendChild(line);
  const barGroup = mode === 'bar' ? makeSvg('g') : null;
  if (barGroup) svg.appendChild(barGroup);
  const bars = [];

  let signature = null;

  const paint = (values) => {
    if (!values.length) {
      svg.style.display = 'none';
      empty.style.display = '';
      signature = null;
      return;
    }
    svg.style.display = '';
    empty.style.display = 'none';

    const sig = `${mode}|${values.length}|${values[0]}|${values[values.length - 1]}`;
    if (sig === signature) return;
    signature = sig;

    const min = Math.min(...values);
    const max = Math.max(...values);
    const span = max - min || Math.abs(max) || 1;
    // 上下各留 6 的边距，避免折线贴边
    const yOf = (value) => 94 - ((value - min) / span) * 88;

    if (mode === 'line') {
      const coords = values.map((value, index) => {
        const x = values.length === 1 ? 50 : (index / (values.length - 1)) * 100;
        return `${x.toFixed(2)},${yOf(value).toFixed(2)}`;
      });
      const points = values.length === 1
        ? `0,${yOf(values[0]).toFixed(2)} 100,${yOf(values[0]).toFixed(2)}`
        : coords.join(' ');
      line.setAttribute('points', points);
      area.setAttribute('points', `0,100 ${points} 100,100`);
      return;
    }

    const slot = 100 / values.length;
    const width = Math.max(1.2, slot * 0.58);
    while (bars.length < values.length) {
      const rect = makeSvg('rect', { fill: DEFAULT_COLOR, 'fill-opacity': '0.78', rx: '0.8' });
      barGroup.appendChild(rect);
      bars.push(rect);
    }
    while (bars.length > values.length) {
      const rect = bars.pop();
      rect.remove();
    }
    values.forEach((value, index) => {
      const y = yOf(value);
      const rect = bars[index];
      rect.setAttribute('x', ((index + 0.5) * slot - width / 2).toFixed(2));
      rect.setAttribute('y', y.toFixed(2));
      rect.setAttribute('width', width.toFixed(2));
      rect.setAttribute('height', Math.max(0, 100 - y).toFixed(2));
    });
  };

  const rowsToValues = (rows) => {
    const values = [];
    for (const row of Array.isArray(rows) ? rows : []) {
      const raw = typeof row === 'number' ? row : (row?.value ?? row?.avg ?? row?.y);
      const numeric = Number(raw);
      if (Number.isFinite(numeric)) values.push(numeric);
    }
    return values;
  };

  if (Array.isArray(node.values)) {
    paint(rowsToValues(node.values));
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
      paint(rowsToValues(rows));
    } finally {
      loading = false;
    }
  };
  refresh();
  scope.addSyncer(refresh);
  return card;
}

/* ------------------------------------------------------------------ */
/* 页面                                                                */
/* ------------------------------------------------------------------ */

/**
 * 渲染一个 uiSchema 页面。
 * @param {object} schema 顶层 {type:'page', schemaVersion, title, children}
 * @param {object} ctx    {getDevice, listDevices, can, onAction, history, toast}
 * @returns {{el: HTMLElement, update: () => void, destroy: () => void}}
 */
export function renderUiPage(schema, ctx) {
  const api = normalizeContext(ctx);
  const root = document.createElement('div');
  root.className = 'ui-page';
  const title = typeof schema?.title === 'string' ? schema.title : '';
  if (title) root.setAttribute('aria-label', title);

  const version = Number(schema?.schemaVersion);
  if (Number.isFinite(version) && version > 1) {
    console.warn(`[ui-engine] schemaVersion ${version} 高于引擎支持的版本 1，按 1 渲染`);
  }

  let destroyed = false;
  let pendingTimer = null;
  let lastSyncAt = 0;
  let uidSeed = 0;
  const syncers = [];
  const historyCache = new Map();

  const scope = {
    api,
    addSyncer(fn) {
      if (typeof fn === 'function') syncers.push(fn);
    },
    isDestroyed: () => destroyed,
    uid() {
      uidSeed += 1;
      return `ui${uidSeed}`;
    },
    toast(message) {
      try {
        api.toast(message);
      } catch (error) {
        console.warn('[ui-engine] toast 失败：', error);
      }
    },
    deviceOf(deviceId) {
      if (!deviceId) return null;
      try {
        return api.getDevice(deviceId) ?? null;
      } catch (error) {
        console.warn('[ui-engine] getDevice 失败：', deviceId, error);
        return null;
      }
    },
    allowed(address) {
      if (!address || typeof address !== 'string') return true;
      if (!api.can) return true;
      try {
        return api.can(address) !== false;
      } catch (error) {
        console.warn('[ui-engine] can() 抛错，按无权限处理：', address, error);
        return false;
      }
    },
    readState(ref) {
      const device = scope.deviceOf(ref.deviceId);
      if (!device) return undefined;
      if (ref.field === 'state') return device.state;
      if (ref.field === 'value') return device.value;
      if (ref.field === 'online') return device.online;
      if (ref.field in device) return device[ref.field];
      return device.extra?.[ref.field];
    },
    readBind(address) {
      const ref = parseStateAddress(address);
      if (!ref) return undefined;
      return scope.readState(ref);
    },
    dispatch(address, payload) {
      if (!address || typeof address !== 'string') {
        scope.toast('该控件未绑定动作');
        return;
      }
      let result;
      try {
        result = api.onAction(address, payload);
      } catch (error) {
        console.error('[ui-engine] onAction 失败：', address, error);
        scope.toast('操作失败，请稍后再试');
        return;
      }
      if (result && typeof result.then === 'function') {
        result.catch((error) => {
          console.error('[ui-engine] onAction 失败：', address, error);
          scope.toast('操作失败，请稍后再试');
        });
      } else if (result === false) {
        scope.toast('操作未执行');
      }
    },
    async fetchHistory(address) {
      if (!address) return [];
      const cached = historyCache.get(address);
      if (cached?.pending) return cached.pending;
      if (cached && Date.now() - cached.at < HISTORY_TTL_MS) return cached.rows;
      const pending = (async () => {
        try {
          const result = await api.history(address);
          const rows = Array.isArray(result)
            ? result
            : Array.isArray(result?.points) ? result.points
              : Array.isArray(result?.data) ? result.data : [];
          historyCache.set(address, { at: Date.now(), rows });
          return rows;
        } catch (error) {
          console.warn('[ui-engine] history() 读取失败：', address, error);
          historyCache.set(address, { at: Date.now(), rows: [] });
          return [];
        }
      })();
      historyCache.set(address, { at: cached?.at ?? 0, rows: cached?.rows ?? [], pending });
      return pending;
    },
    bindVisible(element, expression) {
      const parsed = parseVisibleWhen(expression);
      if (!parsed) {
        console.warn('[ui-engine] 无法解析 visibleWhen，按可见处理：', expression);
        return;
      }
      const apply = () => {
        // 地址不可用 / 越权时一律按「不满足」处理
        const ref = parseStateAddress(parsed.address);
        const visible = Boolean(ref) && scope.allowed(parsed.address)
          && compareBinding(scope.readState(ref), parsed.op, parsed.value);
        element.style.display = visible ? '' : 'none';
      };
      apply();
      scope.addSyncer(apply);
    },
  };

  /* ---------------- 构建（只做一次） ---------------- */
  for (const child of childrenOf(schema)) {
    const childEl = safeRenderNode(child, scope);
    if (childEl) root.appendChild(childEl);
  }

  /* ---------------- 同步 ---------------- */
  const runSync = () => {
    if (destroyed) return;
    lastSyncAt = Date.now();
    for (const syncer of syncers) {
      try {
        syncer();
      } catch (error) {
        console.warn('[ui-engine] 节点同步失败，已跳过：', error);
      }
    }
  };

  const update = () => {
    if (destroyed) return;
    const now = Date.now();
    const elapsed = now - lastSyncAt;
    if (elapsed >= UPDATE_INTERVAL_MS) {
      runSync();
      return;
    }
    // 时间不到就合并成一次尾部调用，保证最后一次状态不被丢掉
    if (pendingTimer !== null) return;
    pendingTimer = setTimeout(() => {
      pendingTimer = null;
      runSync();
    }, UPDATE_INTERVAL_MS - elapsed);
  };

  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    if (pendingTimer !== null) {
      clearTimeout(pendingTimer);
      pendingTimer = null;
    }
    syncers.length = 0;
    historyCache.clear();
  };

  return { el: root, update, destroy };
}
