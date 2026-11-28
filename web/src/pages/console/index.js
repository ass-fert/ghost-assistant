/**
 * 控制台壳层：标签切换、滚动容器、关闭/返回。
 * 每个标签页是独立模块，通过统一的 (ctx, body, nav) 契约接入。
 */
import { h } from '../../shared/dom.js';
import { renderAdmin } from './admin.js';
import { renderAlerts } from './alerts.js';
import { renderData } from './data.js';
import { renderDevices } from './devices.js';
import { renderHistory } from './history.js';
import { renderMarket } from './market.js';
import { renderPlugins } from './plugins.js';

const TITLES = {
  history: ['时间与历史', '历史'],
  alerts: ['告警规则', '告警'],
  devices: ['设备目录', '设备'],
  plugins: ['插件运行时', '插件'],
  market: ['插件市场', '市场'],
  data: ['数据与备份', '数据'],
  admin: ['局域网后台', '后台'],
};

const VIEWS = {
  history: renderHistory,
  alerts: renderAlerts,
  devices: renderDevices,
  plugins: renderPlugins,
  market: renderMarket,
  data: renderData,
  admin: renderAdmin,
};

export function createConsole(ctx) {
  const el = {
    root: document.querySelector('#console'),
    scrim: document.querySelector('#console-scrim'),
    body: document.querySelector('#console-body'),
    title: document.querySelector('#console-title'),
    eyebrow: document.querySelector('#console-eyebrow'),
    nav: document.querySelector('.console-nav'),
  };
  let currentTab = 'history';
  let cleanup = null;

  function open(tab = 'history') {
    el.root.hidden = false;
    el.scrim.hidden = false;
    el.root.classList.add('open');
    switchTab(tab);
  }

  function close() {
    cleanup?.();
    cleanup = null;
    el.root.hidden = true;
    el.scrim.hidden = true;
  }

  async function switchTab(tab) {
    cleanup?.();
    cleanup = null;
    currentTab = tab;

    for (const button of el.nav.querySelectorAll('.console-tab')) {
      button.classList.toggle('active', button.dataset.tab === tab);
    }
    const [eyebrow, title] = TITLES[tab] ?? ['', tab];
    el.eyebrow.textContent = eyebrow.toUpperCase();
    el.title.textContent = title;
    el.body.innerHTML = '';
    el.body.scrollTop = 0;

    const render = VIEWS[tab];
    if (!render) return;
    try {
      const nav = {
        switchTab,
        onCleanup: (fn) => { cleanup = fn; },
      };
      cleanup = (await render(ctx, el.body, nav)) ?? null;
    } catch (error) {
      console.error(error);
      el.body.append(h('div', { class: 'empty', text: `加载失败：${error.message}` }));
    }
  }

  for (const button of el.nav.querySelectorAll('.console-tab')) {
    button.addEventListener('click', () => switchTab(button.dataset.tab));
  }
  document.querySelector('#console-close').addEventListener('click', close);
  el.scrim.addEventListener('click', close);
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !el.root.hidden) close();
  });

  return {
    open,
    close,
    switchTab,
    get currentTab() {
      return currentTab;
    },
  };
}
