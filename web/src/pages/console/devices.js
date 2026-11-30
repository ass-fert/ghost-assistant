/**
 * 控制台 · 设备：设备目录增删与风险等级。
 *
 * 新增设备的默认状态/单位/能力收在 DEVICE_TEMPLATES：原实现把类型判断散在 addBtn 里，
 * 新增一种设备很容易漏掉单位或能力。
 */
import { ROOMS } from '../../core/home.js';
import { h } from '../../shared/dom.js';

const DEVICE_TEMPLATES = [
  { id: 'light', label: '灯', state: 'off', value: 0, unit: '%', capabilities: ['power', 'brightness'] },
  { id: 'ac', label: '空调', state: 'off', value: 26, unit: '°C', capabilities: ['power', 'temperature'] },
  { id: 'curtain', label: '窗帘', state: 'closed', value: 0, unit: '%', capabilities: ['open'] },
  { id: 'humidifier', label: '加湿器', state: 'off', value: 50, unit: '%', capabilities: ['power'] },
  { id: 'lock', label: '门锁', state: 'locked', value: 0, unit: '', capabilities: ['lock'] },
  { id: 'sensor', label: '传感器', state: 'reporting', value: 0, unit: '', capabilities: ['read'] },
  { id: 'switch', label: '开关', state: 'off', value: 0, unit: '', capabilities: ['power'] },
];

const templateOf = (type) => DEVICE_TEMPLATES.find((item) => item.id === type) ?? DEVICE_TEMPLATES[0];

export async function renderDevices({ home, ui }, body) {
  const pane = h('div', { class: 'pane' });
  const list = h('div', { class: 'pane' });
  const idInput = h('input', { class: 'text-input', placeholder: 'light_study_01' });
  const nameInput = h('input', { class: 'text-input', placeholder: '书房吸顶灯' });
  const typeSelect = h('select', { class: 'text-input' },
    ...DEVICE_TEMPLATES.map((item) => h('option', { value: item.id, text: `${item.label}（${item.id}）` })));
  const roomSelect = h('select', { class: 'text-input' },
    ...Object.entries(ROOMS).map(([id, name]) => h('option', { value: id, text: name })));
  const riskSelect = h('select', { class: 'text-input' },
    h('option', { value: 'low', text: '低风险' }),
    h('option', { value: 'high', text: '高风险（需二次确认）' }));

  function renderList() {
    list.innerHTML = '';
    const devices = home.list();
    for (const device of devices) {
      list.append(h('div', { class: 'item' },
        h('div', { class: 'item-main' },
          h('div', { class: 'item-title' }, device.extra?.name ?? device.deviceId,
            ' ',
            h('span', {
              class: `badge ${device.extra?.riskLevel === 'high' ? 'danger' : 'muted'}`,
              text: device.extra?.riskLevel === 'high' ? '高风险' : '普通',
            }),
            device.online ? null : h('span', { class: 'badge muted', text: '离线' })),
          h('div', { class: 'item-sub', text: `${device.deviceId} · ${device.deviceType} · ${ROOMS[device.room] ?? device.room}` })),
        h('div', { class: 'item-actions' },
          h('button', {
            class: 'mini-btn danger', type: 'button', text: '移除', onclick: async () => {
              const accepted = ui?.requestConfirm
                ? await ui.requestConfirm({
                  title: '移除设备？',
                  text: `「${device.extra?.name ?? device.deviceId}」会从设备目录删除，历史数据保留。`,
                  okLabel: '移除',
                })
                : true;
              if (!accepted) return;
              try {
                await home.removeDevice(device.deviceId);
                renderList();
                ui?.toast('设备已移除');
              } catch (error) {
                ui?.toast(`移除失败：${error.message}`, 'warn', 5000);
              }
            },
          }))));
    }
    if (!devices.length) list.append(h('div', { class: 'empty', text: '暂无设备' }));
  }

  const addBtn = h('button', { class: 'btn accent', type: 'button', text: '添加设备' });
  addBtn.addEventListener('click', async () => {
    const deviceId = idInput.value.trim();
    if (!/^[a-z0-9_]{3,40}$/.test(deviceId)) {
      ui?.toast('设备 ID 需为 3–40 位小写字母 / 数字 / 下划线');
      return;
    }
    if (home.get(deviceId)) {
      ui?.toast('设备 ID 已存在');
      return;
    }
    const template = templateOf(typeSelect.value);
    const device = {
      deviceId,
      deviceType: template.id,
      adapter: 'manual',
      room: roomSelect.value,
      online: true,
      state: template.state,
      value: template.value,
      unit: template.unit,
      capabilities: [...template.capabilities],
      extra: { name: nameInput.value.trim() || deviceId, riskLevel: riskSelect.value },
    };
    addBtn.disabled = true;
    try {
      await home.addDevice(device);
      idInput.value = '';
      nameInput.value = '';
      renderList();
      ui?.toast('设备已添加');
    } catch (error) {
      ui?.toast(`添加失败：${error.message}`, 'warn', 5000);
    } finally {
      addBtn.disabled = false;
    }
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
