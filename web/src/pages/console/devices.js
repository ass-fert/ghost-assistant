/**
 * 控制台 · 设备：设备目录增删与风险等级。
 */
import { ROOMS } from '../../core/home.js';
import { h } from '../../shared/dom.js';

const DEVICE_TYPES = ['light', 'ac', 'curtain', 'humidifier', 'lock', 'sensor', 'switch'];

export async function renderDevices({ home, ui }, body) {
  const pane = h('div', { class: 'pane' });
  const list = h('div', { class: 'pane' });
  const idInput = h('input', { class: 'text-input', placeholder: 'light_study_01' });
  const nameInput = h('input', { class: 'text-input', placeholder: '书房吸顶灯' });
  const typeSelect = h('select', { class: 'text-input' },
    ...DEVICE_TYPES.map((type) => h('option', { value: type, text: type })));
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
          h('button', {
            class: 'mini-btn danger', type: 'button', text: '移除', onclick: async () => {
              await home.removeDevice(device.deviceId);
              renderList();
              ui?.toast('设备已移除');
            },
          }))));
    }
    if (!home.list().length) list.append(h('div', { class: 'empty', text: '暂无设备' }));
  }

  const addBtn = h('button', { class: 'btn accent', type: 'button', text: '添加设备' });
  addBtn.addEventListener('click', async () => {
    const deviceId = idInput.value.trim();
    if (!/^[a-z0-9_]{3,40}$/.test(deviceId)) {
      ui?.toast('设备 ID 需为小写字母/数字/下划线');
      return;
    }
    if (home.get(deviceId)) {
      ui?.toast('设备 ID 已存在');
      return;
    }
    const device = {
      deviceId,
      deviceType: typeSelect.value,
      adapter: 'manual',
      room: roomSelect.value,
      online: true,
      state: typeSelect.value === 'lock' ? 'locked' : 'off',
      value: 0,
      unit: typeSelect.value === 'ac' ? '°C' : typeSelect.value === 'lock' ? '' : '%',
      capabilities: typeSelect.value === 'lock'
        ? ['lock']
        : typeSelect.value === 'ac' ? ['power', 'temperature'] : ['power', 'brightness'],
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
  body.append(pane);
  renderList();
  return null;
}
