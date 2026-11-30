/**
 * 控制台 · 历史：设备/传感器时序查询、SVG 图表、统计与明细表。
 *
 * 数值序列的清洗与坐标计算在 ./chart.js（纯函数）；这里只做控件、查询与渲染。
 */
import { ROOMS } from '../../core/home.js';
import { h, fmtTime } from '../../shared/dom.js';
import { BUCKET_MS, RANGE_MS } from '../../shared/time.js';
import { createLineChart, seriesStats, toSeries } from './chart.js';

const SENSOR_ID = 'sensor_living_01';
const RANGES = ['1h', '24h', '7d', '30d'];
const AGGS = [['raw', '原始'], ['avg', '平均'], ['max', '最大'], ['min', '最小']];
const FIELD_PRESETS = {
  sensor: [['temp', '温度'], ['humidity', '湿度']],
  device: [['value', '数值'], ['state', '开关']],
};

const fixed1 = (value) => Number(value).toFixed(1);

function fieldsOf(deviceId) {
  return deviceId === SENSOR_ID ? FIELD_PRESETS.sensor : FIELD_PRESETS.device;
}

export async function renderHistory({ db, home, ui }, body) {
  if (!db) {
    body.append(h('div', { class: 'empty', text: '存储模块未就绪' }));
    return null;
  }

  const state = { deviceId: SENSOR_ID, field: 'temp', range: '24h', agg: 'raw' };
  const pane = h('div', { class: 'pane' });
  const controls = h('div', { class: 'pane-row' });
  const chartHost = h('div', { class: 'chart-box' });
  const stats = h('div', { class: 'pane-row' });
  const tableHost = h('div');

  const deviceSelect = h('select', { class: 'text-input', style: 'width:200px;height:36px' });
  deviceSelect.append(h('option', { value: SENSOR_ID, text: '客厅温湿度' }));
  const seen = new Set([SENSOR_ID]);
  for (const device of home.list()) {
    if (seen.has(device.deviceId)) continue;
    seen.add(device.deviceId);
    deviceSelect.append(h('option', {
      value: device.deviceId,
      text: `${ROOMS[device.room] ?? ''} · ${device.extra?.name ?? device.deviceId}`,
    }));
  }
  deviceSelect.value = state.deviceId;

  const fieldSelect = h('select', { class: 'text-input', style: 'width:120px;height:36px' });
  const rangeSeg = h('div', { class: 'seg' });
  const aggSeg = h('div', { class: 'seg' });

  for (const range of RANGES) {
    rangeSeg.append(h('button', {
      type: 'button',
      class: range === state.range ? 'active' : '',
      'data-range': range,
      text: range,
      onclick: () => {
        state.range = range;
        for (const button of rangeSeg.children) button.classList.toggle('active', button.dataset.range === range);
        load();
      },
    }));
  }
  for (const [agg, label] of AGGS) {
    aggSeg.append(h('button', {
      type: 'button',
      class: agg === state.agg ? 'active' : '',
      'data-agg': agg,
      text: label,
      onclick: () => {
        state.agg = agg;
        for (const button of aggSeg.children) button.classList.toggle('active', button.dataset.agg === agg);
        load();
      },
    }));
  }

  function syncFields() {
    const fields = fieldsOf(state.deviceId);
    fieldSelect.innerHTML = '';
    for (const [value, label] of fields) fieldSelect.append(h('option', { value, text: label }));
    state.field = fields.some(([value]) => value === state.field) ? state.field : fields[0][0];
    fieldSelect.value = state.field;
  }
  syncFields();

  const seedBtn = h('button', {
    class: 'mini-btn', type: 'button', text: '生成演示数据', onclick: async () => {
      seedBtn.disabled = true;
      seedBtn.textContent = '生成中…';
      try {
        const now = Date.now();
        for (let i = 96; i >= 0; i -= 1) {
          const ts = now - i * 15 * 60e3;
          const temp = 24.2 + Math.sin(i / 7) * 1.3 + (Math.random() - 0.5) * 0.3;
          const humidity = 52 + Math.cos(i / 9) * 5;
          await db.appendSensor({ deviceId: SENSOR_ID, field: 'temp', value: Number(temp.toFixed(2)), ts });
          await db.appendSensor({ deviceId: SENSOR_ID, field: 'humidity', value: Math.round(humidity), ts });
        }
        ui?.toast('已生成 24 小时演示数据');
        await load();
      } catch (error) {
        ui?.toast(`生成失败：${error.message}`, 'warn', 5000);
      } finally {
        seedBtn.disabled = false;
        seedBtn.textContent = '生成演示数据';
      }
    },
  });

  deviceSelect.addEventListener('change', () => {
    state.deviceId = deviceSelect.value;
    syncFields();
    load();
  });
  fieldSelect.addEventListener('change', () => {
    state.field = fieldSelect.value;
    load();
  });

  controls.append(deviceSelect, fieldSelect, rangeSeg, aggSeg, seedBtn);
  pane.append(controls, chartHost, stats, tableHost);
  body.append(pane);

  let loadToken = 0;

  async function load() {
    if (!state.deviceId || !state.field) return;
    const token = ++loadToken;
    const to = Date.now();
    const from = to - RANGE_MS[state.range];
    const bucketMs = state.agg === 'raw' ? 0 : BUCKET_MS[state.range];
    const isSensor = state.deviceId === SENSOR_ID;
    const label = isSensor ? '客厅温湿度' : home.getName(state.deviceId);

    chartHost.innerHTML = '';
    stats.innerHTML = '';
    tableHost.innerHTML = '';
    chartHost.append(h('div', { class: 'empty', text: '正在读取…' }));

    let points;
    try {
      points = await db.querySensor({
        deviceId: state.deviceId,
        field: state.field,
        from,
        to,
        agg: state.agg,
        bucketMs,
      });
    } catch (error) {
      if (token !== loadToken) return;
      chartHost.innerHTML = '';
      chartHost.append(h('div', { class: 'empty', text: `查询失败：${error.message}` }));
      return;
    }
    if (token !== loadToken) return; // 已切到别的设备/范围，丢弃过期结果

    const meta = h('div', { class: 'chart-meta' },
      h('span', { text: `${label} · ${state.field}` }),
      h('span', { text: `${state.range} · ${points.length} 点` }));
    chartHost.innerHTML = '';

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

    const series = toSeries(points);
    if (!series.length) {
      chartHost.append(meta, h('div', { class: 'empty', text: points.length ? '暂无数值数据' : '暂无数据，运行一段时间后会自动积累' }));
      return;
    }

    chartHost.append(meta, createLineChart(series));
    const statsData = seriesStats(series);
    if (statsData) {
      stats.append(
        h('span', { class: 'badge muted', text: `当前 ${fixed1(statsData.last)}` }),
        h('span', { class: 'badge muted', text: `最低 ${fixed1(statsData.min)}` }),
        h('span', { class: 'badge muted', text: `最高 ${fixed1(statsData.max)}` }),
        h('span', { class: 'badge muted', text: `平均 ${fixed1(statsData.avg)}` }),
      );
    }

    const table = h('table', { class: 'table' },
      h('thead', {}, h('tr', {}, h('th', { text: '时间' }), h('th', { text: '数值' }))));
    const tbody = h('tbody');
    for (const point of series.slice(-12).reverse()) {
      tbody.append(h('tr', {}, h('td', { text: fmtTime(point.ts) }), h('td', { text: point.value.toFixed(2) })));
    }
    table.append(tbody);
    tableHost.append(table);
  }

  await load();
  return null;
}
