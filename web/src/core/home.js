import { toEntity } from './protocol.js';

/**
 * 设备目录与本地控制。
 * 对应 :home 模块的协议适配器 + 设备状态总线（原型使用内置目录模拟 HA-MQTT）。
 */
export const ROOMS = Object.freeze({
  living_room: '客厅',
  bedroom: '卧室',
  entry: '玄关',
});

const makeDevice = (config) => ({
  adapter: 'ha_mqtt',
  online: true,
  unit: '',
  ...config,
  extra: { name: config.name, riskLevel: config.riskLevel ?? 'low' },
});

export const CATALOG = [
  makeDevice({
    deviceId: 'light_living_01',
    deviceType: 'light',
    room: 'living_room',
    name: '客厅主灯',
    state: 'on',
    value: 80,
    unit: '%',
    capabilities: ['power', 'brightness'],
  }),
  makeDevice({
    deviceId: 'ac_living_01',
    deviceType: 'ac',
    room: 'living_room',
    name: '客厅空调',
    state: 'on',
    value: 26,
    unit: '°C',
    capabilities: ['power', 'temperature'],
  }),
  makeDevice({
    deviceId: 'curtain_living_01',
    deviceType: 'curtain',
    room: 'living_room',
    name: '客厅窗帘',
    state: 'open',
    value: 60,
    unit: '%',
    capabilities: ['open'],
  }),
  makeDevice({
    deviceId: 'light_bed_01',
    deviceType: 'light',
    room: 'bedroom',
    name: '床头灯',
    state: 'off',
    value: 35,
    unit: '%',
    capabilities: ['power', 'brightness'],
  }),
  makeDevice({
    deviceId: 'humidifier_living_01',
    deviceType: 'humidifier',
    room: 'living_room',
    name: '加湿器',
    state: 'off',
    value: 55,
    unit: '%',
    capabilities: ['power'],
  }),
  makeDevice({
    deviceId: 'lock_entry_01',
    deviceType: 'lock',
    room: 'entry',
    name: '玄关门锁',
    state: 'locked',
    value: 0,
    unit: '',
    capabilities: ['lock'],
    riskLevel: 'high',
  }),
];

export const SCENES = [
  { id: 'home', name: '回家' },
  { id: 'movie', name: '观影' },
  { id: 'sleep', name: '睡眠' },
  { id: 'away', name: '离家' },
];

const SCENE_PRESETS = {
  home: [
    ['light_living_01', { state: 'on', value: 70 }],
    ['ac_living_01', { state: 'on', value: 26 }],
    ['curtain_living_01', { state: 'open', value: 80 }],
    ['light_bed_01', { state: 'off' }],
  ],
  movie: [
    ['light_living_01', { state: 'on', value: 18 }],
    ['curtain_living_01', { state: 'closed', value: 0 }],
    ['ac_living_01', { state: 'on', value: 25 }],
  ],
  sleep: [
    ['light_living_01', { state: 'off' }],
    ['light_bed_01', { state: 'off' }],
    ['curtain_living_01', { state: 'closed', value: 0 }],
    ['ac_living_01', { state: 'on', value: 27 }],
  ],
  away: [
    ['light_living_01', { state: 'off' }],
    ['light_bed_01', { state: 'off' }],
    ['ac_living_01', { state: 'off' }],
    ['curtain_living_01', { state: 'closed', value: 0 }],
  ],
};

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function stateText(device) {
  if (!device.online) return '离线';
  switch (device.deviceType) {
    case 'lock':
      return device.state === 'locked' ? '已上锁' : '已开锁';
    case 'curtain':
      return device.state === 'open' ? `开到 ${Math.round(device.value)}%` : '已关闭';
    case 'ac':
      return device.state === 'on' ? `制冷 · ${Math.round(device.value)}°C` : '已关闭';
    case 'light':
      return device.state === 'on' ? `亮度 ${Math.round(device.value)}%` : '已关闭';
    case 'humidifier':
      return device.state === 'on' ? `湿度 ${Math.round(device.value)}%` : '已关闭';
    default:
      return device.state;
  }
}

const SENSOR_DEFAULTS = Object.freeze({ sensorIntervalMs: 15000, sensorSimulation: true });

function sanitizeSensorOptions(input = {}) {
  const source = input && typeof input === 'object' ? input : {};
  const numeric = Number(source.sensorIntervalMs);
  return {
    sensorIntervalMs: Number.isFinite(numeric) ? Math.min(300000, Math.max(1000, numeric)) : SENSOR_DEFAULTS.sensorIntervalMs,
    sensorSimulation: source.sensorSimulation === undefined
      ? SENSOR_DEFAULTS.sensorSimulation
      : Boolean(source.sensorSimulation),
  };
}

export class HomeController {
  constructor({ onChange, onPublish, onNeedConfirm, onRiskResult, onAlert, onSensor, onSample, options = {} }) {
    this.devices = new Map(CATALOG.map((device) => [device.deviceId, { ...device }]));
    this.sensor = { temperature: 24.6, humidity: 52 };
    this.sensorOptions = sanitizeSensorOptions(options);
    this.sensorTimer = null;
    this.onChange = onChange ?? (() => {});
    this.onPublish = onPublish ?? (() => {});
    this.onNeedConfirm = onNeedConfirm ?? (async () => false);
    this.onRiskResult = onRiskResult ?? (() => {});
    this.onAlert = onAlert ?? (() => {});
    this.onSensor = onSensor ?? (() => {});
    this.onSample = onSample ?? (() => {});
    this.#startSensorDrift();
  }

  /** 运行时调整采样周期或关闭演示传感器（开发者选项）；变更后立即按新周期重启。 */
  configure(options = {}) {
    this.sensorOptions = sanitizeSensorOptions({ ...this.sensorOptions, ...options });
    this.#startSensorDrift();
    return this.sensorOptions;
  }

  /** 从持久化快照恢复设备（保留目录里新增的默认设备）。 */
  hydrate(devices = []) {
    for (const device of devices) {
      if (!device?.deviceId) continue;
      this.devices.set(device.deviceId, { ...this.devices.get(device.deviceId), ...device });
    }
    this.onChange(this.list());
  }

  async addDevice(device) {
    if (!device?.deviceId) throw new Error('缺少 deviceId');
    this.devices.set(device.deviceId, { adapter: 'manual', online: true, unit: '', ...device });
    this.onChange(this.list());
    this.onPublish(null, device);
    return device;
  }

  async removeDevice(deviceId) {
    this.devices.delete(deviceId);
    this.onChange(this.list());
  }

  list() {
    return [...this.devices.values()];
  }

  get(deviceId) {
    return this.devices.get(deviceId);
  }

  getName(deviceId) {
    return this.devices.get(deviceId)?.extra.name ?? deviceId;
  }

  /** 本地 UI 操作入口（低风险直接执行，高风险走二次确认）。 */
  async setPower(deviceId, on) {
    const device = this.devices.get(deviceId);
    if (!device) return { ok: false, reason: '设备不存在' };
    const cmd = device.deviceType === 'curtain'
      ? { state: on ? 'open' : 'closed', value: on ? device.value : 0 }
      : device.deviceType === 'lock'
        ? { state: on ? 'unlocked' : 'locked' }
        : { state: on ? 'on' : 'off' };
    return this.execute(deviceId, cmd, { source: 'ui' });
  }

  async setValue(deviceId, value) {
    const device = this.devices.get(deviceId);
    if (!device) return { ok: false, reason: '设备不存在' };
    const cmd = { value: Math.round(value) };
    if (device.deviceType === 'curtain') cmd.state = value > 0 ? 'open' : 'closed';
    return this.execute(deviceId, cmd, { source: 'ui' });
  }

  async runScene(sceneId) {
    const preset = SCENE_PRESETS[sceneId];
    if (!preset) return;
    for (const [deviceId, cmd] of preset) {
      await this.execute(deviceId, cmd, { source: 'scene' });
    }
    this.onChange(this.list());
    this.onPublish(`已切换「${SCENES.find((s) => s.id === sceneId)?.name}」场景`);
  }

  /** AstrBot 下行 device_control：Android 本地必须重新校验权限与风险等级。 */
  async applyRemote({ toolCallId, deviceId, cmd }) {
    const result = await this.execute(deviceId, cmd, { source: 'agent' });
    if (result.risk) this.onRiskResult(toolCallId, result.ok);
    return result;
  }

  async execute(deviceId, cmd, { source }) {
    const device = this.devices.get(deviceId);
    if (!device) return { ok: false, reason: '设备不存在' };
    if (!device.online) return { ok: false, reason: '设备离线' };

    if (cmd.state === 'on' || cmd.state === 'off') {
      if (!device.capabilities.includes('power')) return { ok: false, reason: '不支持开关' };
    }
    if (typeof cmd.value === 'number') {
      const needs = device.deviceType === 'ac' ? 'temperature'
        : device.deviceType === 'curtain' ? 'open' : 'brightness';
      if (!device.capabilities.includes(needs) && device.deviceType !== 'lock') {
        return { ok: false, reason: '不支持该参数' };
      }
    }

    let confirmed = true;
    if (device.extra.riskLevel === 'high') {
      confirmed = await this.onNeedConfirm({ device, cmd, source });
      if (!confirmed) {
        this.onPublish(`已取消对「${device.extra.name}」的操作`);
        return { ok: false, reason: '用户取消', risk: true };
      }
    }

    if (cmd.state) device.state = cmd.state;
    if (typeof cmd.value === 'number') {
      const min = device.deviceType === 'ac' ? 16 : 0;
      const max = device.deviceType === 'ac' ? 30 : 100;
      device.value = clamp(cmd.value, min, max);
    }
    device.timestamp = Date.now();

    this.onChange(this.list());
    this.onPublish(null, device);
    this.onSample({ deviceId, field: 'value', value: device.value, ts: device.timestamp });
    this.onSample({ deviceId, field: 'state', value: device.state, ts: device.timestamp });
    return { ok: true, risk: device.extra.riskLevel === 'high' };
  }

  serialize(deviceId) {
    const device = this.devices.get(deviceId);
    return device ? toEntity(device) : null;
  }

  publishAll(client) {
    for (const device of this.devices.values()) client.send(toEntity(device));
  }

  envSummary() {
    return `客厅 · ${this.sensor.temperature.toFixed(1)}°C · 湿度 ${this.sensor.humidity}%`;
  }

  /** 温湿度传感器也按标准实体上行，供后端查询与告警使用。 */
  sensorPayload() {
    return {
      type: 'device_state',
      deviceId: 'sensor_living_01',
      deviceType: 'sensor',
      adapter: 'ha_mqtt',
      room: 'living_room',
      online: true,
      state: 'reporting',
      value: Number(this.sensor.temperature.toFixed(1)),
      unit: '°C',
      capabilities: ['temperature', 'humidity'],
      timestamp: Date.now(),
      extra: { name: '客厅温湿度', humidity: this.sensor.humidity },
    };
  }

  triggerDemoAlert() {
    this.onAlert({
      deviceId: 'sensor_living_01',
      msg: '客厅温度偏高，建议开启空调',
      threshold: 26,
      severity: 'warn',
    });
  }

  #startSensorDrift() {
    this.#stopSensorDrift();
    if (!this.sensorOptions.sensorSimulation) return;
    this.sensorTimer = setInterval(() => {
      this.sensor.temperature = clamp(this.sensor.temperature + (Math.random() - 0.5) * 0.2, 23.4, 26.2);
      this.sensor.humidity = Math.round(clamp(this.sensor.humidity + (Math.random() - 0.5) * 2, 44, 60));
      this.onChange(this.list());
      this.onSensor(this.sensorPayload());
      const ts = Date.now();
      this.onSample({ deviceId: 'sensor_living_01', field: 'temp', value: Number(this.sensor.temperature.toFixed(2)), ts });
      this.onSample({ deviceId: 'sensor_living_01', field: 'humidity', value: this.sensor.humidity, ts });
    }, this.sensorOptions.sensorIntervalMs);
  }

  #stopSensorDrift() {
    if (this.sensorTimer) clearInterval(this.sensorTimer);
    this.sensorTimer = null;
  }
}
