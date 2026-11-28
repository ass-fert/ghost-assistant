/**
 * 设备持久化与告警喂料：store 中设备变化时防抖写库，并把状态/数值送进告警引擎。
 */
export function wireDeviceSync({ store, db, alerts, onChange = () => {} }) {
  let lastDevices = store.get().devices;
  let persistTimer = null;

  const unsubscribe = store.subscribe((state) => {
    if (state.devices === lastDevices) return;
    lastDevices = state.devices;
    onChange();
    clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      db.replaceDevices(state.devices).catch(() => {});
    }, 400);
    for (const device of state.devices) {
      alerts.ingest(device.deviceId, 'value', device.value, Date.now());
      alerts.ingest(device.deviceId, 'state', device.state, Date.now());
    }
  });

  // 启动时先喂一遍当前状态，避免首条告警规则要等下一次变化
  for (const device of store.get().devices) {
    alerts.ingest(device.deviceId, 'value', device.value, Date.now());
    alerts.ingest(device.deviceId, 'state', device.state, Date.now());
  }

  return () => {
    unsubscribe();
    clearTimeout(persistTimer);
  };
}
