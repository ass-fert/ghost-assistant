/**
 * 告警运行时：把规则引擎与设备/传感器/播报/上行串起来。
 * 规则本身由 core/alerts.js 求值，这里只做接线与持久化。
 */
import { AlertEngine } from '../core/alerts.js';
import { UPLINK } from '../core/protocol.js';

const TICK_MS = 5000;

export function createAlertsRuntime({ store, db, home, client, ui, avatar, chat, savedRules = [] }) {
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
      ui.toast(`${event.severity === 'critical' ? '严重告警' : '提醒'}：${event.msg}`, 'warn', 5200);
      avatar.setEmotion('worried');
      avatar.playMotion('tilt');
      chat.push('assistant', `${event.msg}。`, { fresh: true, kind: 'alert' });
    },
  });

  alerts.setRules(savedRules);
  const timer = setInterval(() => {
    try {
      alerts.tick();
    } catch (error) {
      console.warn('[alerts] tick failed', error.message);
    }
  }, TICK_MS);

  return {
    alerts,
    dispose() {
      clearInterval(timer);
    },
  };
}
