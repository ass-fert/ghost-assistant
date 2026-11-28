/**
 * 控制台 · 历史：设备/传感器时序查询、SVG 图表、统计与明细表。
 */
import { ROOMS } from '../../core/home.js';
import { h, fmtTime } from '../../shared/dom.js';
import { BUCKET_MS, RANGE_MS } from '../../shared/time.js';

function lineChart(points, { width = 640, height = 150 } = {}) {
  if (!points.length) return h('div', { class: 'empty', text: '暂无数据，运行一段时间后会自动积累' });
  const values = points.map((p) => Number(p.value)).filter(Number.isFinite);
  if (!values.length) return h('div', { class: 'empty', text: '暂无数值数据' });
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const coords = points.map((p, i) => {
    const x = (i / Math.max(1, points.length - 1)) * 100;
    const y = 92 - ((Number(p.value) - min) / span) * 78;
    return `${x.toFixed(2)},${y.toFixed(2)}`;
  });
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'spark');
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.style.height = `${height}px`;
  svg.innerHTML = `
    <defs><linearGradient id="consoleFill" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#7a5af8" stop-opacity="0.18"/>
      <stop offset="100%" stop-color="#7a5af8" stop-opacity="0"/>
    </linearGradient></defs>
    <polygon fill="url(#consoleFill)" points="0,100 ${coords.join(' ')} 100,100"/>
    <polyline points="${coords.join(' ')}" fill="none"/>
  `;
  return svg;
}

export async function renderHistory({ db, home, ui }, body) {
  if (!db) {
    body.append(h('div', { class: 'empty', text: '存储模块未就绪' }));
    return null;
  }
  const state = { deviceId: 'sensor_living_01', field: 'temp', range: '24h', agg: 'raw' };
  const pane = h('div', { class: 'pane' });
  const controls = h('div', { class: 'pane-row' });
  const chartHost = h('div', { class: 'chart-box' });
  const stats = h('div', { class: 'pane-row' });
  const tableHost = h('div');

  const deviceSelect = h('select', { class: 'text-input', style: 'width:200px;height:36px' });
  deviceSelect.append(h('option', { value: 'sensor_living_01', text: '客厅温湿度' }));
  for (const device of home.list()) {
    deviceSelect.append(h('option', { value: device.deviceId, text: `${ROOMS[device.room] ?? ''} · ${device.extra.name}` }));
  }
  deviceSelect.value = state.deviceId;

  const fieldSelect = h('select', { class: 'text-input', style: 'width:120px;height:36px' });
  const rangeSeg = h('div', { class: 'seg' });
  const aggSeg = h('div', { class: 'seg' });
  for (const range of ['1h', '24h', '7d', '30d']) {
    rangeSeg.append(h('button', {
      type: 'button', class: range === state.range ? 'active' : '', text: range,
      onclick: () => { state.range = range; [...rangeSeg.children].forEach((b) => b.classList.toggle('active', b.textContent === range)); load(); },
    }));
  }
  for (const agg of [['raw', '原始'], ['avg', '平均'], ['max', '最大'], ['min', '最小']]) {
    aggSeg.append(h('button', {
      type: 'button', class: agg[0] === state.agg ? 'active' : '', text: agg[1],
      onclick: () => { state.agg = agg[0]; [...aggSeg.children].forEach((b) => b.classList.toggle('active', b.textContent === agg[1])); load(); },
    }));
  }

  const syncFields = () => {
    const isSensor = state.deviceId === 'sensor_living_01';
    fieldSelect.innerHTML = '';
    const fields = isSensor ? [['temp', '温度'], ['humidity', '湿度']] : [['value', '数值'], ['state', '开关']];
    for (const [value, label] of fields) fieldSelect.append(h('option', { value, text: label }));
    state.field = fields[0][0];
    fieldSelect.value = state.field;
  };
  syncFields();

  const seedBtn = h('button', {
    class: 'mini-btn', type: 'button', text: '生成演示数据', onclick: async () => {
      const now = Date.now();
      for (let i = 96; i >= 0; i -= 1) {
        const ts = now - i * 15 * 60e3;
        const temp = 24.2 + Math.sin(i / 7) * 1.3 + (Math.random() - 0.5) * 0.3;
        const humidity = 52 + Math.cos(i / 9) * 5;
        await db.appendSensor({ deviceId: 'sensor_living_01', field: 'temp', value: Number(temp.toFixed(2)), ts });
        await db.appendSensor({ deviceId: 'sensor_living_01', field: 'humidity', value: Math.round(humidity), ts });
      }
      ui?.toast('已生成 24 小时演示数据');
      load();
    },
  });

  deviceSelect.addEventListener('change', () => { state.deviceId = deviceSelect.value; syncFields(); load(); });
  fieldSelect.addEventListener('change', () => { state.field = fieldSelect.value; load(); });

  controls.append(deviceSelect, fieldSelect, rangeSeg, aggSeg, seedBtn);
  pane.append(controls, chartHost, stats, tableHost);
  body.append(pane);

  async function load() {
    if (!state.deviceId || !state.field) return;
    const to = Date.now();
    const from = to - RANGE_MS[state.range];
    const bucketMs = state.agg === 'raw' ? 0 : BUCKET_MS[state.range];
    const points = await db.querySensor({ deviceId: state.deviceId, field: state.field, from, to, agg: state.agg, bucketMs });
    chartHost.innerHTML = '';
    const meta = h('div', { class: 'chart-meta' },
      h('span', { text: `${state.deviceId === 'sensor_living_01' ? '客厅温湿度' : home.getName(state.deviceId)} · ${state.field}` }),
      h('span', { text: `${state.range} · ${points.length} 点` }));
    stats.innerHTML = '';
    tableHost.innerHTML = '';

    // 开关状态是字符串序列，不能按数值画曲线/求平均
    if (state.field === 'state') {
      chartHost.append(meta, h('div', { class: 'empty', text: '开关状态只记录变化，不绘制数值曲线' }));
      if (points.length) {
        const table = h('table', { class: 'table' },
          h('thead', {}, h('tr', {}, h('th', { text: '时间' }), h('th', { text: '状态' }))));
        const tbody = h('tbody');
        for (const point of points.slice(-12).reverse()) {
          tbody.append(h('tr', {}, h('td', { text: fmtTime(point.ts) }), h('td', { text: String(point.value) })));
        }
        table.append(tbody);
        tableHost.append(table);
      }
      return;
    }

    chartHost.append(meta, lineChart(points));
    if (points.length) {
      const values = points.map((p) => Number(p.value)).filter(Number.isFinite);
      if (values.length) {
        stats.append(
          h('span', { class: 'badge muted', text: `当前 ${values[values.length - 1].toFixed(1)}` }),
          h('span', { class: 'badge muted', text: `最低 ${Math.min(...values).toFixed(1)}` }),
          h('span', { class: 'badge muted', text: `最高 ${Math.max(...values).toFixed(1)}` }),
          h('span', { class: 'badge muted', text: `平均 ${(values.reduce((a, b) => a + b, 0) / values.length).toFixed(1)}` }),
        );
      }
    }
    if (points.length) {
      const table = h('table', { class: 'table' },
        h('thead', {}, h('tr', {}, h('th', { text: '时间' }), h('th', { text: '数值' }))));
      const tbody = h('tbody');
      for (const point of points.slice(-12).reverse()) {
        tbody.append(h('tr', {}, h('td', { text: fmtTime(point.ts) }), h('td', { text: Number(point.value).toFixed(2) })));
      }
      table.append(tbody);
      tableHost.append(table);
    }
  }

  await load();
  return null;
}
