/**
 * 首页的「示例插件面板」：用 core/ui-engine 渲染同一份 uiSchema，
 * 不再自己维护一套简化版 renderSchemaNode。
 */
import { renderUiPage } from '../core/ui-engine.js';

const SAMPLE_SCHEMA = {
  type: 'page',
  schemaVersion: 1,
  title: '夜晚助眠',
  children: [
    { type: 'text', title: '23:00 自动调暗', content: '床头灯将在 23:00 起用 20 分钟缓慢熄灭。' },
    {
      type: 'card',
      title: '床头灯',
      children: [
        { type: 'switch', title: '电源', bind: 'state://light_bed_01/state', action: 'device://light_bed_01/power' },
        { type: 'slider', title: '亮度', min: 0, max: 100, bind: 'state://light_bed_01/value', action: 'device://light_bed_01/brightness' },
      ],
    },
    { type: 'chart', title: '过去 24 小时室温', mode: 'line', queryKey: 'history://sensor_living_01?field=temp&range=24h&agg=avg' },
    { type: 'button', title: '播放白噪音', action: 'device://speaker_bed/play' },
  ],
};

const isOn = (device) => !['off', 'closed', 'locked'].includes(device.state);

export function createPluginDemo({ home, toast }) {
  const page = document.getElementById('plugin-page');
  const title = document.getElementById('plugin-title');
  const body = document.getElementById('plugin-body');
  const scrim = document.getElementById('plugin-scrim');
  let view = null;

  function runAction(address) {
    if (!address?.startsWith('device://')) return;
    const [, rest] = address.split('device://');
    const [deviceId, command] = rest.split('/');
    const device = home.get(deviceId);
    if (!device) {
      toast('插件动作已提交');
      return;
    }
    if (command === 'power') home.setPower(deviceId, !isOn(device));
    else if (command === 'brightness') {
      const next = device.value >= 60 ? 20 : 80;
      home.setValue(deviceId, next);
      toast(`${device.extra.name}亮度 ${next}%`);
    } else {
      toast(`已提交 ${device.extra.name} 指令`);
    }
  }

  function ensureView() {
    if (view) return view;
    view = renderUiPage(SAMPLE_SCHEMA, {
      getDevice: (id) => home.get(id),
      listDevices: () => home.list(),
      onAction: (address) => runAction(address),
      history: () => [],
      toast: (message) => toast(message),
    });
    return view;
  }

  function open() {
    const current = ensureView();
    title.textContent = SAMPLE_SCHEMA.title;
    body.innerHTML = '';
    body.append(current.el);
    page.hidden = false;
    scrim.hidden = false;
  }

  function close() {
    page.hidden = true;
    scrim.hidden = true;
  }

  document.getElementById('plugin-close')?.addEventListener('click', close);
  scrim?.addEventListener('click', close);

  return {
    open,
    close,
    get isOpen() {
      return page ? page.hidden === false : false;
    },
    destroy() {
      view?.destroy?.();
      view = null;
    },
  };
}
