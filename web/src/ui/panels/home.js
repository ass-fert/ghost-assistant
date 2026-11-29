/**
 * 自带面板「家」：把原有设备面板（device-panel）包装成 builtin 面板。
 *
 * 保留命令式 DOM 与增量同步（不改成 uiSchema），只把「固定区块」换成
 * 由 panel-host 挂载的视图；`mount()` 返回 { el, update, destroy } 契约。
 */
import { createDevicePanel } from '../device-panel.js';

const MARKUP = `
  <div class="panel-head">
    <div>
      <h1>家</h1>
      <p class="panel-sub"><span id="panel-env">正在读取环境…</span></p>
    </div>
    <span class="panel-count" id="panel-count"></span>
  </div>
  <div class="device-list" id="device-list"></div>
  <div class="scene-row" id="scene-row"></div>`;

export function createHomePanel() {
  return {
    id: 'home',
    title: '家',
    icon: '🏠',
    order: 10,
    source: 'builtin',
    async mount(ctx) {
      const el = document.createElement('section');
      el.className = 'home-panel';
      el.setAttribute('aria-label', '家居设备');
      el.innerHTML = MARKUP;

      const view = createDevicePanel({ store: ctx.store, home: ctx.home, root: el });
      view.build();
      view.buildScenes();
      view.sync();

      return {
        el,
        update: () => view.sync(),
      };
    },
  };
}

export const HOME_PANEL = createHomePanel();
