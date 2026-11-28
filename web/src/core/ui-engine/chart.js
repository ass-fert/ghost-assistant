/** chart 节点：内联 SVG 折线 / 柱状，数据来自 values 或 history://。 */
import { make, makeSvg, DEFAULT_COLOR } from './format.js';
import { parseHistoryAddress } from './address.js';
import { HISTORY_TTL_MS } from './constants.js';

const HISTORY_AGG_LABELS = { raw: '原始', avg: '平均', max: '最大', min: '最小' };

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

export function renderChart(node, scope) {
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
