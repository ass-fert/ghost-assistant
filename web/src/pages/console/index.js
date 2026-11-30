/**
 * 控制台壳层：标签切换、滚动容器、关闭/返回。
 *
 * 每个标签页是独立模块，通过统一的 (ctx, host, nav) 契约接入：
 *   - host 是尚未挂载的容器，渲染期间不污染其它标签；
 *   - nav.onCleanup 注册的清理函数由 lifecycle 统一回收；
 *   - 异步渲染的结果若已过期（用户切走了）会被直接丢弃。
 */
import { h } from '../../shared/dom.js';
import { createTabLifecycle } from './lifecycle.js';
import { DEFAULT_TAB, tabOf } from './tabs.js';

export function createConsole(ctx) {
  const el = {
    root: document.querySelector('#console'),
    scrim: document.querySelector('#console-scrim'),
    body: document.querySelector('#console-body'),
    title: document.querySelector('#console-title'),
    eyebrow: document.querySelector('#console-eyebrow'),
    nav: document.querySelector('.console-nav'),
  };
  if (!el.root || !el.scrim || !el.body || !el.title || !el.eyebrow || !el.nav) {
    throw new Error('控制台壳层缺少 #console / #console-scrim / #console-body / .console-nav');
  }

  const lifecycle = createTabLifecycle();
  const buttons = [...el.nav.querySelectorAll('.console-tab')];
  let currentTab = DEFAULT_TAB;
  let returnFocus = null;

  el.nav.setAttribute('role', 'tablist');
  el.nav.setAttribute('aria-label', '控制台分类');
  for (const button of buttons) {
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-selected', String(button.dataset.tab === currentTab));
    button.setAttribute('tabindex', button.dataset.tab === currentTab ? '0' : '-1');
  }

  function markActive(tab) {
    for (const button of buttons) {
      const active = button.dataset.tab === tab;
      button.classList.toggle('active', active);
      button.setAttribute('aria-selected', String(active));
      button.setAttribute('tabindex', active ? '0' : '-1');
    }
  }

  function errorView(tabId, label, error) {
    return h('div', { class: 'pane' },
      h('div', { class: 'empty', text: `「${label}」加载失败：${error?.message ?? error}` }),
      h('div', { class: 'pane-row' },
        h('button', {
          class: 'mini-btn', type: 'button', text: '重试',
          onclick: () => switchTab(tabId),
        })));
  }

  function open(tab = DEFAULT_TAB) {
    if (el.root.hidden) returnFocus = document.activeElement;
    el.root.hidden = false;
    el.scrim.hidden = false;
    el.root.classList.add('open');
    el.root.setAttribute('aria-hidden', 'false');
    const switching = switchTab(tab);
    // 键盘用户打开控制台后应能继续用方向键切标签；无头环境没有焦点也不影响
    requestAnimationFrame(() => {
      if (el.root.hidden) return;
      buttons.find((button) => button.dataset.tab === currentTab)?.focus?.({ preventScroll: true });
    });
    return switching;
  }

  function close() {
    lifecycle.cancel();
    el.root.classList.remove('open');
    el.root.hidden = true;
    el.scrim.hidden = true;
    el.root.setAttribute('aria-hidden', 'true');
    if (returnFocus && typeof returnFocus.focus === 'function' && document.contains(returnFocus)) {
      returnFocus.focus({ preventScroll: true });
    }
    returnFocus = null;
  }

  async function switchTab(id) {
    const tab = tabOf(id);
    if (!tab) return false;
    currentTab = tab.id;
    markActive(tab.id);
    el.eyebrow.textContent = tab.eyebrow.toUpperCase();
    el.title.textContent = tab.title;
    el.body.innerHTML = '';
    el.body.scrollTop = 0;

    // 渲染到游离容器：过期渲染只会写自己的 host，不会串到当前标签
    const host = h('div', { class: 'console-page' });
    const outcome = await lifecycle.run(async ({ onCleanup, isCurrent }) => {
      await tab.render(ctx, host, { switchTab, onCleanup, isCurrent });
      return null;
    });

    if (outcome.stale) return false;
    if (outcome.error) {
      console.error(`[console] ${tab.id} 渲染失败`, outcome.error);
      host.innerHTML = '';
      host.append(errorView(tab.id, tab.title, outcome.error));
    }
    el.body.append(host);
    return true;
  }

  for (const button of buttons) {
    button.addEventListener('click', () => switchTab(button.dataset.tab));
  }

  // 方向键 / Home / End 在标签间移动，符合 tablist 的键盘约定
  el.nav.addEventListener('keydown', (event) => {
    const index = buttons.indexOf(document.activeElement);
    if (index < 0) return;
    let next = null;
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') next = (index + 1) % buttons.length;
    else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') next = (index - 1 + buttons.length) % buttons.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = buttons.length - 1;
    if (next === null) return;
    event.preventDefault();
    const button = buttons[next];
    button.focus();
    switchTab(button.dataset.tab);
  });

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
    get isOpen() {
      return !el.root.hidden;
    },
  };
}
