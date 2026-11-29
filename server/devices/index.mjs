/** 设备目录与名称解析：默认目录、中文别名、风险判断、名称匹配。 */

export const DEFAULT_CATALOG = [
  { deviceId: 'light_living_01', deviceType: 'light', name: '客厅主灯', room: 'living_room', state: 'off', value: 0 },
  { deviceId: 'ac_living_01', deviceType: 'ac', name: '客厅空调', room: 'living_room', state: 'off', value: 26 },
  { deviceId: 'curtain_living_01', deviceType: 'curtain', name: '客厅窗帘', room: 'living_room', state: 'closed', value: 0 },
  { deviceId: 'light_bed_01', deviceType: 'light', name: '床头灯', room: 'bedroom', state: 'off', value: 0 },
  { deviceId: 'humidifier_living_01', deviceType: 'humidifier', name: '加湿器', room: 'living_room', state: 'off', value: 0 },
  { deviceId: 'lock_entry_01', deviceType: 'lock', name: '玄关门锁', room: 'entry', state: 'locked', value: 0 },
];

export const NAME_ALIASES = [
  ['light_living_01', ['客厅灯', '客厅主灯', '主灯', '大灯']],
  ['light_bed_01', ['床头灯', '卧室灯', '小夜灯']],
  ['ac_living_01', ['空调', '冷气']],
  ['curtain_living_01', ['窗帘']],
  ['humidifier_living_01', ['加湿器']],
  ['lock_entry_01', ['门锁', '大门', '门']],
];

export const ROOM_CN = { living_room: '客厅', bedroom: '卧室', entry: '玄关' };

export const clampNumber = (value, min, max) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.min(max, Math.max(min, Math.trunc(n)));
};

export const deviceLabel = (device) => device?.extra?.name ?? device?.name ?? device?.deviceId ?? '设备';

export const isHighRisk = (device) =>
  device?.extra?.riskLevel === 'high' || /(^|_)lock(_|$)/.test(String(device?.deviceId ?? ''));

export const isOn = (device) => !['off', 'closed', 'locked'].includes(device?.state);

/** 把 ctx 里的设备列表补全为目录结构（缺少 extra 时用默认目录兜底）。 */
export function listDevices(ctx) {
  let list = [];
  try {
    list = ctx.listDevices?.() ?? [];
  } catch {
    list = [];
  }
  if (!Array.isArray(list) || !list.length) list = DEFAULT_CATALOG;
  return list.map((device) => {
    const fallback = DEFAULT_CATALOG.find((item) => item.deviceId === device.deviceId) ?? {};
    return {
      ...fallback,
      ...device,
      extra: {
        name: device.extra?.name ?? device.name ?? fallback.name ?? device.deviceId,
        riskLevel: device.extra?.riskLevel ?? (isHighRisk({ deviceId: device.deviceId, extra: device.extra }) ? 'high' : 'low'),
        ...(device.extra ?? {}),
      },
    };
  });
}

export function findDeviceId(text) {
  for (const [deviceId, aliases] of NAME_ALIASES) {
    if (aliases.some((alias) => text.includes(alias))) return deviceId;
  }
  return null;
}

export function resolveDevice(devices, key) {
  const query = String(key ?? '').trim();
  if (!query) return null;
  return (
    devices.find((device) => device.deviceId === query) ??
    devices.find((device) => deviceLabel(device) === query) ??
    devices.find((device) => deviceLabel(device).includes(query) || query.includes(deviceLabel(device))) ??
    devices.find((device) => String(ROOM_CN[device.room] ?? device.room ?? '') === query) ??
    null
  );
}
