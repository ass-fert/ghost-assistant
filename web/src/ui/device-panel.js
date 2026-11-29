/**
 * 首页设备面板：按房间分组的开关/滑杆 + 场景按钮。
 * 只在设备增删/换房间时重建 DOM，其余状态变化走增量同步。
 */
import { ROOMS, SCENES, stateText } from '../core/home.js';
import { $, escapeHtml } from '../shared/dom.js';

const sliderConfig = (device) => {
  if (device.deviceType === 'ac') return { min: 16, max: 30, suffix: '°', capability: 'temperature' };
  if (device.deviceType === 'curtain') return { min: 0, max: 100, suffix: '%', capability: 'open' };
  if (device.deviceType === 'light') return { min: 0, max: 100, suffix: '%', capability: 'brightness' };
  return null;
};

const isOn = (device) => !['off', 'closed', 'locked'].includes(device.state);

const DEVICE_ICONS = {
  light: '<path d="M9.2 18h5.6M10.2 21h3.6M12 3a6 6 0 0 0-3.4 10.9c.5.4.9 1.1.9 1.9h5c0-.8.4-1.5.9-1.9A6 6 0 0 0 12 3Z"/>',
  ac: '<path d="M12 3.2v17.6M4.4 7.6l15.2 8.8M19.6 7.6 4.4 16.4M9 4.8l3 2 3-2M3.4 11.4l3.4.6-.8 3.4M20.6 11.4l-3.4.6.8 3.4M9 19.2l3-2 3 2"/>',
  curtain: '<path d="M4 4h16M5.5 4v16M18.5 4v16M9 7h6M9 11h6M9 15h6"/>',
  humidifier: '<path d="M12 3.4c2.9 3.5 5.2 6.2 5.2 9.2a5.2 5.2 0 1 1-10.4 0c0-3 2.3-5.7 5.2-9.2Z"/>',
  lock: '<rect x="5" y="10.2" width="14" height="9.6" rx="2.4"/><path d="M8.6 10.2V7.6a3.4 3.4 0 0 1 6.8 0v2.6M12 14v2.2"/>',
  sensor: '<path d="M12 3.5a8.5 8.5 0 1 1 0 17 8.5 8.5 0 0 1 0-17Z"/><path d="M12 8v5l3 2"/>',
};

const iconFor = (device) => DEVICE_ICONS[device.deviceType] ?? DEVICE_ICONS.sensor;

export function createDevicePanel({ store, home, root = document }) {
  const els = {
    list: root.querySelector('#device-list'),
    sceneRow: root.querySelector('#scene-row'),
    panelEnv: root.querySelector('#panel-env'),
    panelCount: root.querySelector('#panel-count'),
  };
  const rows = new Map();
  let renderedKey = '';

  const grouped = () => {
    const byRoom = new Map();
    for (const device of store.get().devices) {
      if (!byRoom.has(device.room)) byRoom.set(device.room, []);
      byRoom.get(device.room).push(device);
    }
    return byRoom;
  };

  function build() {
    renderedKey = store.get().devices.map((device) => `${device.deviceId}@${device.room}`).join('|');
    els.list.innerHTML = '';
    rows.clear();

    for (const [room, devices] of grouped()) {
      const label = document.createElement('p');
      label.className = 'group-label';
      label.textContent = ROOMS[room] ?? room;
      els.list.appendChild(label);

      for (const device of devices) {
        const config = sliderConfig(device);
        const row = document.createElement('div');
        row.className = 'device';
        row.dataset.id = device.deviceId;
        row.innerHTML = `
          <div class="device-row">
            <span class="device-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${iconFor(device)}</svg>
            </span>
            <div class="device-text">
              <span class="device-name">${escapeHtml(device.extra.name)}</span>
              <span class="device-meta"></span>
            </div>
            <button class="switch" type="button" role="switch" aria-label="${escapeHtml(device.extra.name)}开关"></button>
          </div>
          ${config ? `
          <div class="slider-row" ${device.deviceType === 'lock' ? 'hidden' : ''}>
            <input type="range" min="${config.min}" max="${config.max}" step="1" aria-label="${escapeHtml(device.extra.name)}参数">
            <span class="slider-value"></span>
          </div>` : ''}
        `;
        els.list.appendChild(row);

        const switchBtn = $('.switch', row);
        switchBtn.addEventListener('click', async () => {
          if (store.get().dialog === 'SPEAKING') return;
          await home.setPower(device.deviceId, !isOn(device));
        });

        const slider = $('input[type="range"]', row);
        if (slider) {
          slider.addEventListener('input', () => {
            const value = Number(slider.value);
            const p = ((value - config.min) / (config.max - config.min)) * 100;
            slider.style.setProperty('--p', `${p}%`);
            const label = $('.slider-value', row);
            if (label) label.textContent = `${value}${config.suffix}`;
          });
          slider.addEventListener('change', () => {
            home.setValue(device.deviceId, Number(slider.value));
          });
        }
        rows.set(device.deviceId, { row, switchBtn, slider, config });
      }
    }
  }

  function sync() {
    const { devices } = store.get();
    // 设备被新增/删除/换房间时重建列表，否则只更新状态
    const key = devices.map((device) => `${device.deviceId}@${device.room}`).join('|');
    if (key !== renderedKey) {
      build();
      return;
    }
    for (const device of devices) {
      const entry = rows.get(device.deviceId);
      if (!entry) continue;
      const { row, switchBtn, slider, config } = entry;
      const on = isOn(device);
      switchBtn.setAttribute('aria-checked', String(on));
      row.classList.toggle('off', !on);
      $('.device-meta', row).textContent = stateText(device);
      if (slider && config) {
        if (document.activeElement !== slider) {
          slider.value = String(device.value);
          const p = ((device.value - config.min) / (config.max - config.min)) * 100;
          slider.style.setProperty('--p', `${p}%`);
          const label = $('.slider-value', row);
          if (label) label.textContent = `${Math.round(device.value)}${config.suffix}`;
        }
        slider.disabled = !on;
        slider.style.opacity = on ? '1' : '0.45';
      }
    }
    els.panelCount.textContent = `${devices.length} 个设备`;
    els.panelEnv.textContent = home.envSummary();
  }

  function buildScenes() {
    els.sceneRow.innerHTML = '';
    for (const scene of SCENES) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = scene.name;
      button.addEventListener('click', () => home.runScene(scene.id));
      els.sceneRow.appendChild(button);
    }
  }

  return { build, sync, buildScenes };
}
