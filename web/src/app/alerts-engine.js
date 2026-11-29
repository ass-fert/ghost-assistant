/**
 * 告警运行时：把规则引擎与设备/传感器/播报/上行串起来。
 * 规则本身由 core/alerts.js 求值，这里只做接线与持久化。
 */
import { AlertEngine } from '../core/alerts.js';
import { UPLINK } from '../core/protocol.js';

const TICK_MS = 5000;
const TOAST_MS = 5200;

function sanitizeOptions(input = {}) {
  const source = input && typeof input === 'object' ? input : {};
  const num = (value, fallback, min, max) => {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? Math.min(max, Math.max(min, numeric)) : fallback;
  };
  return {
    alertsTickMs: num(source.alertsTickMs, TICK_MS, 500, 60000),
    alertToastMs: num(source.alertToastMs, TOAST_MS, 1000, 30000),
  };
}

export function createAlertsRuntime({ store, db, home, client, ui, avatar, chat, savedRules = [], options = {} }) {
  const config = sanitizeOptions(options);
  const alerts = new AlertEngine({
    getDevice: (deviceId) => {
      if (deviceId === 'sensor_living_01') {
        return {
          deviceId,
          state: 'reporting',
          value: Number(home.sensor.temperature.toFixed(1)),
          extra: { name: '客厅温湿度', riskLevel: 'low', humidity: home.sensor.humidity },
        };
      }
      return home.get(deviceId);
    },
    getHistory: (query) => db.querySensor(query),
    onAlert: (event) => {
      store.set({ alerts: [...store.get().alerts, event] });
      db.appendAlertEvent(event).catch(() => {});
      client.send({
        type: UPLINK.ALERT,
        ruleId: event.ruleId,
        deviceId: event.deviceId,
        msg: event.msg,
        severity: event.severity === 'warn' ? 'warning' : event.severity,
        ts: event.ts ?? Date.now(),
      });
      ui.toast(`${event.severity === 'critical' ? '严重告警' : '提醒'}：${event.msg}`, 'warn', config.alertToastMs);
      avatar.setEmotion('worried');
      avatar.playMotion('tilt');
      chat.push('assistant', `${event.msg}。`, { fresh: true, kind: 'alert' });
    },
  });

  alerts.setRules(savedRules);
  let timer = null;
  const start = () => {
    if (timer) clearInterval(timer);
    timer = setInterval(() => {
      try {
        alerts.tick();
      } catch (error) {
        console.warn('[alerts] tick failed', error.message);
      }
    }, config.alertsTickMs);
  };
  start();

  return {
    alerts,
    /** 运行时调整规则心跳与提示时长（开发者选项）。 */
    configure(next = {}) {
      Object.assign(config, sanitizeOptions({ ...config, ...next }));
      start();
      return config;
    },
    dispose() {
      clearInterval(timer);
      timer = null;
    },
  };
}
