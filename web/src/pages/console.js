import { renderUiPage } from '../core/ui-engine.js';
import { ROOMS } from '../core/home.js';

const h = (tag, attrs = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return node;
};

const fmtTime = (ts) => {
  const d = new Date(ts);
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

const serviceHost = () => {
  const host = location.hostname;
  return host && host !== 'appassets.androidplatform.net' ? host : '127.0.0.1';
};

const TRUST_LABEL = {
  official: ['官方签名', 'ok'],
  self_signed: ['自签名', 'warn'],
  unsigned: ['未签名', 'danger'],
};

const RANGE_MS = { '1h': 3600e3, '24h': 86400e3, '7d': 7 * 86400e3, '30d': 30 * 86400e3 };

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

export function createConsole(ctx) {
  const { db, home, plugins, market, alerts, ui, actions, settings } = ctx;
  const el = {
    root: document.querySelector('#console'),
    scrim: document.querySelector('#console-scrim'),
    body: document.querySelector('#console-body'),
    title: document.querySelector('#console-title'),
    eyebrow: document.querySelector('#console-eyebrow'),
    nav: document.querySelector('.console-nav'),
  };
  let currentTab = 'history';
  let cleanup = null;

  const TITLES = {
    history: ['时间与历史', '历史'],
    alerts: ['告警规则', '告警'],
    devices: ['设备目录', '设备'],
    plugins: ['插件运行时', '插件'],
    market: ['插件市场', '市场'],
    data: ['数据与备份', '数据'],
    admin: ['局域网后台', '后台'],
  };

  function open(tab = 'history') {
    el.root.hidden = false;
    el.scrim.hidden = false;
    el.root.classList.add('open');
    switchTab(tab);
  }

  function close() {
    cleanup?.();
    cleanup = null;
    el.root.hidden = true;
    el.scrim.hidden = true;
  }

  async function switchTab(tab) {
    cleanup?.();
    cleanup = null;
    currentTab = tab;
    for (const button of el.nav.querySelectorAll('.console-tab')) {
      button.classList.toggle('active', button.dataset.tab === tab);
    }
    const [eyebrow, title] = TITLES[tab] ?? ['', tab];
    el.eyebrow.textContent = eyebrow.toUpperCase();
    el.title.textContent = title;
    el.body.innerHTML = '';
    el.body.scrollTop = 0;
    try {
      const render = {
        history: renderHistory,
        alerts: renderAlerts,
        devices: renderDevices,
        plugins: renderPlugins,
        market: renderMarket,
        data: renderData,
        admin: renderAdmin,
      }[tab];
      if (render) cleanup = (await render()) ?? null;
    } catch (error) {
      console.error(error);
      el.body.append(h('div', { class: 'empty', text: `加载失败：${error.message}` }));
    }
  }

  /* ------------------------------ 历史 ------------------------------ */
  async function renderHistory() {
    if (!db) return void el.body.append(h('div', { class: 'empty', text: '存储模块未就绪' }));
    const state = { deviceId: 'sensor_living_01', field: 'temp', range: '24h', agg: 'raw' };
    const pane = h('div', { class: 'pane' });
    const controls = h('div', { class: 'pane-row' });
    const chartHost = h('div', { class: 'chart-box' });
    const stats = h('div', { class: 'pane-row' });
    const tableHost = h('div');

    const deviceSelect = h('select', { class: 'text-input', style: 'width:200px;height:36px' });
    const sensorOption = h('option', { value: 'sensor_living_01', text: '客厅温湿度' });
    deviceSelect.append(sensorOption);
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
      if (!isSensor) state.agg = state.agg === 'raw' ? 'raw' : state.agg;
    };
    syncFields();

    const seedBtn = h('button', { class: 'mini-btn', type: 'button', text: '生成演示数据', onclick: async () => {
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
    } });

    deviceSelect.addEventListener('change', () => { state.deviceId = deviceSelect.value; syncFields(); load(); });
    fieldSelect.addEventListener('change', () => { state.field = fieldSelect.value; load(); });

    controls.append(deviceSelect, fieldSelect, rangeSeg, aggSeg, seedBtn);
    pane.append(controls, chartHost, stats, tableHost);
    el.body.append(pane);

    async function load() {
      if (!state.deviceId || !state.field) return;
      const to = Date.now();
      const from = to - RANGE_MS[state.range];
      const bucketMs = state.agg === 'raw' ? 0 : { '1h': 60e3, '24h': 600e3, '7d': 3600e3, '30d': 6 * 3600e3 }[state.range];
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

  /* ------------------------------ 告警 ------------------------------ */
  async function renderAlerts() {
    if (!db) return void el.body.append(h('div', { class: 'empty', text: '存储模块未就绪' }));
    const pane = h('div', { class: 'pane' });
    const form = { id: '', name: '', expr: '', forSeconds: 0, severity: 'warn', cooldownSeconds: 300 };
    const nameInput = h('input', { class: 'text-input', placeholder: '如：客厅过热' });
    const exprInput = h('input', { class: 'text-input', placeholder: 'sensor_living_01.value > 28' });
    const forInput = h('input', { class: 'text-input', type: 'number', min: '0', value: '0', placeholder: '秒' });
    const severitySelect = h('select', { class: 'text-input' },
      h('option', { value: 'info', text: '提示' }),
      h('option', { value: 'warn', text: '警告', selected: 'selected' }),
      h('option', { value: 'critical', text: '严重' }));
    const cooldownInput = h('input', { class: 'text-input', type: 'number', min: '0', value: '300' });
    const submit = h('button', { class: 'btn accent', type: 'button', text: '添加规则' });
    const list = h('div', { class: 'pane' });
    const events = h('div', { class: 'pane' });

    const formBox = h('div', { class: 'chart-box' },
      h('div', { class: 'field-grid' },
        h('div', { class: 'field-block' }, h('label', { text: '名称' }), nameInput),
        h('div', { class: 'field-block' }, h('label', { text: '条件表达式' }), exprInput),
        h('div', { class: 'field-block' }, h('label', { text: '持续（秒）' }), forInput),
        h('div', { class: 'field-block' }, h('label', { text: '级别' }), severitySelect),
        h('div', { class: 'field-block' }, h('label', { text: '冷却（秒）' }), cooldownInput),
        h('div', { class: 'field-block' }, h('label', { text: ' ' }), submit)),
      h('p', { class: 'pane-note', text: '支持的字段：设备 value / state，传感器 value。表达式示例：sensor_living_01.value > 27 && ac_living_01.state == "off"' }));

    async function reload() {
      const rules = await db.listAlertRules();
      list.innerHTML = '';
      if (!rules.length) list.append(h('div', { class: 'empty', text: '还没有告警规则' }));
      for (const rule of rules) {
        const toggle = h('button', { class: 'switch', type: 'button', role: 'switch', 'aria-checked': String(rule.enabled !== false) });
        toggle.addEventListener('click', async () => {
          rule.enabled = !(rule.enabled !== false);
          await db.saveAlertRule(rule);
          toggle.setAttribute('aria-checked', String(rule.enabled));
          alerts?.setRules(await db.listAlertRules());
        });
        list.append(h('div', { class: 'item' },
          h('div', { class: 'item-main' },
            h('div', { class: 'item-title' }, rule.name, ' ', h('span', { class: `badge ${rule.severity === 'critical' ? 'danger' : rule.severity === 'warn' ? 'warn' : 'muted'}`, text: rule.severity })),
            h('div', { class: 'item-sub', text: `${rule.expr} · 持续 ${rule.forSeconds ?? 0}s · 冷却 ${rule.cooldownSeconds ?? 0}s` })),
          h('div', { class: 'item-actions' },
            h('button', { class: 'mini-btn danger', type: 'button', text: '删除', onclick: async () => {
              await db.deleteAlertRule(rule.id);
              alerts?.setRules(await db.listAlertRules());
              reload();
            } }),
            toggle)));
      }
      const recent = await db.listAlertEvents(12);
      events.innerHTML = '';
      events.append(h('p', { class: 'pane-title', text: '最近触发' }));
      if (!recent.length) events.append(h('div', { class: 'empty', text: '暂无告警记录' }));
      for (const event of recent) {
        events.append(h('div', { class: 'item' },
          h('div', { class: 'item-main' },
            h('div', { class: 'item-title', text: event.msg ?? event.ruleId }),
            h('div', { class: 'item-sub', text: `${fmtTime(event.ts)} · ${event.deviceId ?? ''}` })),
          h('span', { class: `badge ${event.severity === 'critical' ? 'danger' : event.severity === 'warn' ? 'warn' : 'muted'}`, text: event.severity ?? 'info' })));
      }
    }

    submit.addEventListener('click', async () => {
      const name = nameInput.value.trim();
      const expr = exprInput.value.trim();
      if (!name || !expr) { ui?.toast('名称和表达式不能为空'); return; }
      const rule = {
        id: `rule_${Date.now().toString(36)}`,
        name,
        expr,
        forSeconds: Number(forInput.value) || 0,
        severity: severitySelect.value,
        cooldownSeconds: Number(cooldownInput.value) || 300,
        enabled: true,
      };
      await db.saveAlertRule(rule);
      alerts?.setRules(await db.listAlertRules());
      nameInput.value = '';
      exprInput.value = '';
      ui?.toast('告警规则已保存');
      reload();
    });

    pane.append(formBox, list, events);
    el.body.append(pane);
    await reload();
    return null;
  }

  /* ------------------------------ 设备 ------------------------------ */
  async function renderDevices() {
    const pane = h('div', { class: 'pane' });
    const list = h('div', { class: 'pane' });
    const idInput = h('input', { class: 'text-input', placeholder: 'light_study_01' });
    const nameInput = h('input', { class: 'text-input', placeholder: '书房吸顶灯' });
    const typeSelect = h('select', { class: 'text-input' },
      ...['light', 'ac', 'curtain', 'humidifier', 'lock', 'sensor', 'switch'].map((t) => h('option', { value: t, text: t })));
    const roomSelect = h('select', { class: 'text-input' },
      ...Object.entries(ROOMS).map(([id, name]) => h('option', { value: id, text: name })));
    const riskSelect = h('select', { class: 'text-input' },
      h('option', { value: 'low', text: '低风险' }),
      h('option', { value: 'high', text: '高风险（需二次确认）' }));

    function renderList() {
      list.innerHTML = '';
      for (const device of home.list()) {
        list.append(h('div', { class: 'item' },
          h('div', { class: 'item-main' },
            h('div', { class: 'item-title' }, device.extra.name,
              ' ',
              h('span', { class: `badge ${device.extra.riskLevel === 'high' ? 'danger' : 'muted'}`, text: device.extra.riskLevel === 'high' ? '高风险' : '普通' }),
              device.online ? null : h('span', { class: 'badge muted', text: '离线' })),
            h('div', { class: 'item-sub', text: `${device.deviceId} · ${device.deviceType} · ${ROOMS[device.room] ?? device.room}` })),
          h('div', { class: 'item-actions' },
            h('button', { class: 'mini-btn danger', type: 'button', text: '移除', onclick: async () => {
              await home.removeDevice(device.deviceId);
              renderList();
              ui?.toast('设备已移除');
            } }))));
      }
      if (!home.list().length) list.append(h('div', { class: 'empty', text: '暂无设备' }));
    }

    const addBtn = h('button', { class: 'btn accent', type: 'button', text: '添加设备' });
    addBtn.addEventListener('click', async () => {
      const deviceId = idInput.value.trim();
      if (!/^[a-z0-9_]{3,40}$/.test(deviceId)) { ui?.toast('设备 ID 需为小写字母/数字/下划线'); return; }
      if (home.get(deviceId)) { ui?.toast('设备 ID 已存在'); return; }
      const device = {
        deviceId,
        deviceType: typeSelect.value,
        adapter: 'manual',
        room: roomSelect.value,
        online: true,
        state: typeSelect.value === 'lock' ? 'locked' : 'off',
        value: 0,
        unit: typeSelect.value === 'ac' ? '°C' : typeSelect.value === 'lock' ? '' : '%',
        capabilities: typeSelect.value === 'lock' ? ['lock'] : typeSelect.value === 'ac' ? ['power', 'temperature'] : ['power', 'brightness'],
        extra: { name: nameInput.value.trim() || deviceId, riskLevel: riskSelect.value },
      };
      await home.addDevice(device);
      idInput.value = '';
      nameInput.value = '';
      renderList();
      ui?.toast('设备已添加');
    });

    pane.append(
      h('div', { class: 'chart-box' },
        h('div', { class: 'field-grid' },
          h('div', { class: 'field-block' }, h('label', { text: '设备 ID' }), idInput),
          h('div', { class: 'field-block' }, h('label', { text: '名称' }), nameInput),
          h('div', { class: 'field-block' }, h('label', { text: '类型' }), typeSelect),
          h('div', { class: 'field-block' }, h('label', { text: '房间' }), roomSelect),
          h('div', { class: 'field-block' }, h('label', { text: '风险等级' }), riskSelect),
          h('div', { class: 'field-block' }, h('label', { text: ' ' }), addBtn))),
      list,
    );
    el.body.append(pane);
    renderList();
    return null;
  }

  /* ------------------------------ 插件 ------------------------------ */
  async function renderPlugins() {
    if (!plugins) return void el.body.append(h('div', { class: 'empty', text: '插件运行时未就绪' }));
    const pane = h('div', { class: 'pane' });
    const list = h('div', { class: 'pane' });
    const devmode = Boolean(await db?.getConfig('devmode', false));
    const devToggle = h('button', { class: 'switch', type: 'button', role: 'switch', 'aria-checked': String(devmode) });
    devToggle.addEventListener('click', async () => {
      const next = devToggle.getAttribute('aria-checked') !== 'true';
      devToggle.setAttribute('aria-checked', String(next));
      await db?.setConfig({ devmode: next });
      ui?.toast(next ? '开发者模式已开启，可安装未签名插件' : '开发者模式已关闭');
    });

    const fileInput = h('input', { type: 'file', accept: '.zip', style: 'display:none' });
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      try {
        ui?.toast('正在校验并安装…');
        const record = await plugins.installFile(file);
        ui?.toast(`已安装 ${record.name} v${record.version}`);
        renderList();
      } catch (error) {
        ui?.toast(`安装失败：${error.message}`, 'warn', 5200);
      } finally {
        fileInput.value = '';
      }
    });

    const installDemo = h('button', { class: 'mini-btn', type: 'button', text: '安装示例插件', onclick: async () => {
      try {
        const response = await fetch('./plugins/demo-night.zip');
        const buffer = await response.arrayBuffer();
        const record = await plugins.installBuffer(buffer, { source: 'demo-night.zip' });
        ui?.toast(`已安装 ${record.name} v${record.version}`);
        renderList();
      } catch (error) {
        ui?.toast(`安装失败：${error.message}`, 'warn', 5200);
      }
    } });

    function trustBadge(record) {
      const [label, tone] = TRUST_LABEL[record.trust] ?? ['未知', 'muted'];
      return h('span', { class: `badge ${tone}`, text: label });
    }

    function renderList() {
      list.innerHTML = '';
      const records = plugins.list();
      if (!records.length) list.append(h('div', { class: 'empty', text: '还没有插件，试试安装示例插件' }));
      for (const record of records) {
        const toggle = h('button', { class: 'switch', type: 'button', role: 'switch', 'aria-checked': String(record.enabled) });
        toggle.addEventListener('click', async () => {
          await plugins.setEnabled(record.id, !record.enabled);
          renderList();
        });
        const actions = h('div', { class: 'item-actions' });
        if (record.type === 'ui_page') {
          actions.append(h('button', { class: 'mini-btn', type: 'button', text: '打开', onclick: () => openPluginPage(record) }));
        }
        if (record.manifest?.entry?.wasm) {
          actions.append(h('button', { class: 'mini-btn', type: 'button', text: '测试工具', onclick: async () => {
            try {
              const tool = record.manifest.tools?.[0];
              if (!tool) throw new Error('该插件没有注册工具');
              const result = await plugins.callTool(`${record.id}.${tool.name}`, {});
              ui?.toast(`工具返回：${JSON.stringify(result)}`);
            } catch (error) {
              ui?.toast(`调用失败：${error.message}`, 'warn', 5000);
            }
          } }));
        }
        actions.append(h('button', { class: 'mini-btn danger', type: 'button', text: '卸载', onclick: async () => {
          await plugins.uninstall(record.id);
          renderList();
        } }));
        list.append(h('div', { class: 'item' },
          h('div', { class: 'item-main' },
            h('div', { class: 'item-title' }, `${record.name} `, h('span', { class: 'badge muted', text: `v${record.version}` }), ' ', trustBadge(record)),
            h('div', { class: 'item-sub', text: `${record.id} · ${record.type} · ${(record.permissions ?? []).join(', ') || '无权限'} · ${record.source ?? ''}` })),
          actions,
          toggle));
      }
    }

    async function openPluginPage(record) {
      try {
        const schema = await plugins.getUiSchema(record.id);
        const page = renderUiPage(schema, {
          getDevice: (id) => home.get(id),
          listDevices: () => home.list(),
          can: () => true,
          onAction: (address, payload) => handlePluginAction(address, payload),
          history: async (address) => queryHistory(address),
          toast: (message) => ui?.toast(message),
        });
        el.body.innerHTML = '';
        el.body.append(
          h('div', { class: 'pane-row' },
            h('button', { class: 'mini-btn', type: 'button', text: '← 返回', onclick: () => switchTab('plugins') }),
            h('span', { class: 'badge ok', text: 'ui_page' }),
            h('span', { class: 'pane-note', text: record.name })),
          page.el,
        );
        cleanup = page.destroy;
      } catch (error) {
        ui?.toast(`打开失败：${error.message}`, 'warn', 5000);
      }
    }

    pane.append(
      h('div', { class: 'chart-box' },
        h('div', { class: 'pane-row' },
          h('span', { class: 'pane-note', text: '插件在独立 Worker 沙盒中运行，权限与信任等级受限。' }),
        ),
        h('div', { class: 'pane-row' },
          h('button', { class: 'mini-btn', type: 'button', text: '导入 ZIP', onclick: () => fileInput.click() }),
          installDemo,
          h('span', { style: 'flex:1' }),
          h('span', { class: 'pane-note', text: '开发者模式' }),
          devToggle,
          fileInput)),
      list,
    );
    el.body.append(pane);
    renderList();
    return null;
  }

  async function queryHistory(address) {
    const match = /^history:\/\/([^?]+)\?(.*)$/.exec(address);
    if (!match) throw new Error('history 地址不合法');
    const [, deviceId, query] = match;
    const params = new URLSearchParams(query);
    const field = params.get('field') ?? 'value';
    const range = params.get('range') ?? '24h';
    const agg = params.get('agg') ?? 'raw';
    const to = Date.now();
    const from = to - (RANGE_MS[range] ?? RANGE_MS['24h']);
    return db.querySensor({ deviceId, field, from, to, agg, bucketMs: 600e3 });
  }

  async function handlePluginAction(address, payload) {
    if (!address?.startsWith('device://')) return;
    const [deviceId, command] = address.slice('device://'.length).split('/');
    const device = home.get(deviceId);
    if (!device) { ui?.toast('设备不存在'); return; }
    if (command === 'power') await home.setPower(deviceId, !['on', 'open'].includes(device.state));
    else if (command === 'brightness' || command === 'temperature') await home.setValue(deviceId, Number(payload?.value ?? device.value));
    else ui?.toast('已提交插件指令');
  }

  /* ------------------------------ 市场 ------------------------------ */
  async function renderMarket() {
    if (!market) return void el.body.append(h('div', { class: 'empty', text: '市场模块未就绪' }));
    const pane = h('div', { class: 'pane' });
    const list = h('div', { class: 'pane' });
    const savedMarketUrl = (await db?.getConfig?.('marketUrl', '')) || '';
    const urlInput = h('input', { class: 'text-input', value: savedMarketUrl || `http://${serviceHost()}:8091`, style: 'height:36px' });
    const refresh = h('button', { class: 'mini-btn', type: 'button', text: '刷新' });
    const saveUrl = h('button', { class: 'mini-btn', type: 'button', text: '保存地址' });

    async function load() {
      list.innerHTML = '';
      try {
        const items = await market.list();
        if (!items.length) list.append(h('div', { class: 'empty', text: '市场暂无插件' }));
        for (const item of items) {
          list.append(h('div', { class: 'item' },
            h('div', { class: 'item-main' },
              h('div', { class: 'item-title' }, item.name,
                ' ', h('span', { class: 'badge muted', text: `v${item.version ?? item.latestVersion ?? '1.0.0'}` }),
                ' ', h('span', { class: 'badge ok', text: '官方签名' })),
              h('div', { class: 'item-sub', text: `${item.id} · ${item.description ?? ''}` })),
            h('button', { class: 'mini-btn', type: 'button', text: '安装', onclick: async (event) => {
              event.target.disabled = true;
              try {
                const record = await market.install(item);
                ui?.toast(`已安装 ${record.name} v${record.version}`);
                event.target.textContent = '已安装';
              } catch (error) {
                ui?.toast(`安装失败：${error.message}`, 'warn', 5200);
                event.target.disabled = false;
              }
            } })));
        }
      } catch (error) {
        list.append(h('div', { class: 'empty', text: `市场不可用：${error.message}` }));
      }
    }

    refresh.addEventListener('click', load);
    saveUrl.addEventListener('click', async () => {
      await db?.setConfig({ marketUrl: urlInput.value.trim() });
      market.getBaseUrl = () => urlInput.value.trim();
      ui?.toast('市场地址已保存');
      load();
    });

    pane.append(h('div', { class: 'chart-box' },
      h('div', { class: 'pane-row' }, urlInput, saveUrl, refresh),
      h('p', { class: 'pane-note', text: '市场只分发 ZIP，验签与信任等级判定在本地完成。' })), list);
    el.body.append(pane);
    await load();
    return null;
  }

  /* ------------------------------ 数据 ------------------------------ */
  async function renderData() {
    if (!db) return void el.body.append(h('div', { class: 'empty', text: '存储模块未就绪' }));
    const pane = h('div', { class: 'pane' });
    const config = (await db.getConfig('retention', null)) ?? { rawDays: 30, aggregateDays: 365 };
    const rawInput = h('input', { class: 'text-input', type: 'number', min: '1', value: String(config.rawDays) });
    const aggInput = h('input', { class: 'text-input', type: 'number', min: '7', value: String(config.aggregateDays) });
    const counts = h('div', { class: 'pane-row' });
    const devices = await db.listDevices();
    const chat = await db.listChat({ limit: 10000 });
    const audit = await db.listAudit({ limit: 10000 });
    const pluginsCount = (await db.listPlugins()).length;
    counts.append(
      h('span', { class: 'badge muted', text: `设备 ${devices.length}` }),
      h('span', { class: 'badge muted', text: `对话 ${chat.length}` }),
      h('span', { class: 'badge muted', text: `审计 ${audit.length}` }),
      h('span', { class: 'badge muted', text: `插件 ${pluginsCount}` }),
      h('span', { class: 'badge muted', text: `存储 ${Math.round(((await navigator.storage?.estimate?.())?.usage ?? 0) / 1024 / 1024)}MB` }),
    );

    const exportBtn = h('button', { class: 'mini-btn', type: 'button', text: '导出备份', onclick: async () => {
      const snapshot = await db.exportAll();
      const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = h('a', { href: url, download: `ghost-backup-${new Date().toISOString().slice(0, 10)}.json` });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    } });
    const importInput = h('input', { type: 'file', accept: '.json', style: 'display:none' });
    importInput.addEventListener('change', async () => {
      const file = importInput.files?.[0];
      if (!file) return;
      try {
        const snapshot = JSON.parse(await file.text());
        await db.importAll(snapshot);
        ui?.toast('恢复完成，即将刷新');
        setTimeout(() => location.reload(), 900);
      } catch (error) {
        ui?.toast(`恢复失败：${error.message}`, 'warn', 5000);
      }
    });
    const pruneBtn = h('button', { class: 'mini-btn', type: 'button', text: '立即清理', onclick: async () => {
      const rawDays = Number(rawInput.value) || 30;
      const aggregateDays = Number(aggInput.value) || 365;
      await db.setConfig({ retention: { rawDays, aggregateDays } });
      const removed = await db.prune({ rawDays, aggregateDays });
      ui?.toast(`已清理 ${removed ?? 0} 条历史数据`);
    } });
    const clearBtn = h('button', { class: 'mini-btn danger', type: 'button', text: '清空全部数据', onclick: async () => {
      const ok = await ui?.requestConfirm?.({
        title: '清空全部数据？',
        text: '设备、对话、历史、插件与审计都会被删除，且无法恢复。',
        okLabel: '确认清空',
      });
      if (!ok) return;
      await db.clearAll();
      location.reload();
    } });

    pane.append(
      h('div', { class: 'chart-box' },
        h('p', { class: 'pane-title', text: '数据概况' }), counts,
        h('p', { class: 'pane-note', text: '原始数据默认保留 30 天，超过后保留小时聚合 1 年。' })),
      h('div', { class: 'chart-box' },
        h('p', { class: 'pane-title', text: '保留策略' }),
        h('div', { class: 'field-grid' },
          h('div', { class: 'field-block' }, h('label', { text: '原始数据（天）' }), rawInput),
          h('div', { class: 'field-block' }, h('label', { text: '聚合数据（天）' }), aggInput)),
        h('div', { class: 'pane-row', style: 'margin-top:12px' }, pruneBtn)),
      h('div', { class: 'chart-box' },
        h('p', { class: 'pane-title', text: '备份' }),
        h('div', { class: 'pane-row' }, exportBtn,
          h('button', { class: 'mini-btn', type: 'button', text: '恢复备份', onclick: () => importInput.click() }),
          importInput,
          h('span', { style: 'flex:1' }),
          clearBtn)),
    );
    el.body.append(pane);
    return null;
  }

  /* ------------------------------ 后台 ------------------------------ */
  async function renderAdmin() {
    const base = `http://${serviceHost()}:8090`;
    const pane = h('div', { class: 'pane' });
    const status = h('span', { class: 'badge muted', text: '检查中…' });
    fetch(`${base}/api/health`).then((r) => {
      status.textContent = r.ok ? '在线' : `HTTP ${r.status}`;
      status.className = `badge ${r.ok ? 'ok' : 'warn'}`;
    }).catch(() => {
      status.textContent = '未启动';
      status.className = 'badge warn';
    });

    pane.append(
      h('div', { class: 'chart-box' },
        h('div', { class: 'pane-row' }, h('p', { class: 'pane-title', text: '局域网 Web 后台' }), status),
        h('p', { class: 'pane-note', text: '在同一局域网的浏览器打开下面的地址，使用管理员密码登录。' }),
        h('div', { class: 'pane-row' },
          h('code', { class: 'badge muted', text: `${base}/admin` }),
          h('button', { class: 'mini-btn', type: 'button', text: '复制', onclick: async () => {
            await navigator.clipboard?.writeText(`${base}/admin`);
            ui?.toast('地址已复制');
          } }))),
      h('div', { class: 'chart-box' },
        h('p', { class: 'pane-title', text: '能力' }),
        h('p', { class: 'pane-note', text: '设备、插件、告警、日志、配置、记忆、审计、备份；所有 POST 需要 CSRF 令牌与 Origin 校验，登录失败 5 次锁定 5 分钟。' }),
        h('p', { class: 'pane-note', text: '默认账号 admin，密码见 server 启动日志或 ADMIN_PASSWORD 环境变量。' })),
    );
    el.body.append(pane);
    return null;
  }

  for (const button of el.nav.querySelectorAll('.console-tab')) {
    button.addEventListener('click', () => switchTab(button.dataset.tab));
  }
  document.querySelector('#console-close').addEventListener('click', close);
  el.scrim.addEventListener('click', close);
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !el.root.hidden) close();
  });

  return { open, close, switchTab, get currentTab() { return currentTab; } };
}
