/**
 * 面板宿主：最右 60px 面板栏 + 352px 面板列。
 *
 * 三层结构（见 PLAN §6.2.1）：
 *   全局层 舞台 / 顶栏 / 左下对话 / 确认框 —— 面板切换不重建；
 *   面板层 右列当前面板 —— 只换内容区，单面板失败隔离；
 *   导航层 面板栏 —— 自带在前、下载在后，按启停过滤，底部固定控制台。
 *
 * 纯函数（sortPanels / resolveActiveId）与 DOM 编排分开，便于单测。
 */
import {
  builtinPanels,
  downloadedPanels,
  emptyPanelHtml,
  panelErrorHtml,
  railHtml,
} from './panels/index.js';

export const PANEL_BUILTIN_PREFS_KEY = 'panels.builtin';
export const PANEL_LAST_KEY = 'panels.last';
export const PANEL_CONSOLE_SEEN_KEY = 'panels.consoleSeen';
export const NARROW_MEDIA = '(max-width: 1100px)';

/** 自带在前（按 order），下载在后（按 order、安装序、id）。 */
export function sortPanels(panels = []) {
  const rank = (panel) => (panel.source === 'builtin' ? 0 : 1);
  return [...panels].sort((a, b) => rank(a) - rank(b)
    || Number(a.order ?? 100) - Number(b.order ?? 100)
    || Number(a.installedAt ?? 0) - Number(b.installedAt ?? 0)
    || String(a.id).localeCompare(String(b.id)));
}

/** 上次面板仍可用就沿用，否则回退到第一个可用面板；全关时返回 null。 */
export function resolveActiveId(panels = [], preferred = null) {
  const enabled = panels.filter((panel) => panel.enabled !== false);
  if (preferred && enabled.some((panel) => panel.id === preferred)) return preferred;
  return enabled[0]?.id ?? null;
}

export function createPanelHost({
  store,
  home,
  actions,
  toast,
  plugins = null,
  db = null,
  openConsole = () => {},
  builtins = null,
} = {}) {
  const hostEl = document.getElementById('panel-host');
  const column = document.getElementById('panel-column');
  const rail = document.getElementById('panel-rail');
  if (!hostEl || !column || !rail) {
    throw new Error('panel-host 需要 #panel-host / #panel-column / #panel-rail');
  }

  let panels = [];
  let activeId = null;
  let current = null;
  let builtinPrefs = {};
  let consoleSeen = 0;
  let mountToken = 0;
  let refreshing = null;
  let bound = false;

  /* ------------------------------ 小工具 ------------------------------ */

  const panelCtx = (def) => ({
    store,
    home,
    actions,
    toast,
    can: (address) => (def?.can ? def.can(address) : Boolean(address)),
  });

  const alertsCount = () => store?.get?.().alerts?.length ?? 0;
  const unreadCount = () => Math.max(0, alertsCount() - consoleSeen);
  const isNarrow = () => Boolean(globalThis.matchMedia?.(NARROW_MEDIA).matches);
  const enabledPanels = () => panels.filter((panel) => panel.enabled !== false);

  function openOverlay() {
    hostEl.classList.add('panel-open');
  }

  function closeOverlay() {
    hostEl.classList.remove('panel-open');
  }

  function closeButton() {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'panel-close';
    button.setAttribute('data-panel-close', '');
    button.setAttribute('aria-label', '收起面板');
    button.textContent = '×';
    return button;
  }

  function renderRail() {
    rail.innerHTML = railHtml({ panels: enabledPanels(), activeId, consoleBadge: unreadCount() });
  }

  function updateConsoleBadge() {
    const badge = rail.querySelector('[data-panel-console] .panel-rail-badge');
    if (!badge) return;
    const count = unreadCount();
    badge.textContent = count > 99 ? '99+' : String(count);
    badge.hidden = count <= 0;
  }

  function destroyCurrent() {
    if (!current) return;
    try {
      current.view?.destroy?.();
    } catch {
      /* 视图清理失败不应阻塞切换 */
    }
    current = null;
  }

  /* ------------------------------ 挂载 ------------------------------ */

  async function mountActive() {
    const token = ++mountToken;
    destroyCurrent();
    column.innerHTML = '';

    const def = panels.find((panel) => panel.id === activeId && panel.enabled !== false);
    if (!def) {
      column.innerHTML = emptyPanelHtml();
      return;
    }

    try {
      const view = await def.mount(panelCtx(def));
      if (token !== mountToken) {
        view?.destroy?.();
        return;
      }
      if (!view?.el) throw new Error('面板 mount() 未返回元素');
      column.append(closeButton(), view.el);
      current = { def, view };
    } catch (error) {
      if (token !== mountToken) return;
      // 单面板失败只影响本面板：栏位保留、舞台与对话不受影响
      column.innerHTML = panelErrorHtml(def, error);
    }
  }

  /* ------------------------------ 刷新 ------------------------------ */

  async function doRefresh(preferred) {
    try {
      builtinPrefs = (await db?.getConfig?.(PANEL_BUILTIN_PREFS_KEY, builtinPrefs)) ?? {};
    } catch {
      builtinPrefs = builtinPrefs ?? {};
    }
    const definitions = (builtins ? builtins() : builtinPanels()).map((def) => ({
      ...def,
      enabled: builtinPrefs[def.id] !== false,
    }));
    const downloaded = downloadedPanels({ plugins, db });
    panels = sortPanels([...definitions, ...downloaded]);
    activeId = resolveActiveId(panels, preferred ?? activeId);
    renderRail();
    await mountActive();
    return api;
  }

  /** 并发刷新合并为一次（插件事件与 UI 动作可能同时触发）。 */
  function refresh({ preferred = activeId } = {}) {
    if (refreshing) return refreshing;
    refreshing = doRefresh(preferred).finally(() => {
      refreshing = null;
    });
    return refreshing;
  }

  /* ------------------------------ 交互 ------------------------------ */

  async function selectPanel(id) {
    const def = panels.find((panel) => panel.id === id && panel.enabled !== false);
    if (!def) return false;
    if (activeId === id) {
      // 窄屏再点当前面板 = 收起浮层；宽屏保持常驻
      if (isNarrow()) closeOverlay();
      return true;
    }
    activeId = id;
    renderRail();
    await mountActive();
    openOverlay();
    try {
      await db?.setConfig?.({ [PANEL_LAST_KEY]: id });
    } catch {
      /* 持久化失败不影响本次切换 */
    }
    return true;
  }

  async function setPanelEnabled(id, enabled) {
    const def = panels.find((panel) => panel.id === id);
    if (!def) return false;
    if (def.source === 'builtin') {
      builtinPrefs = { ...builtinPrefs, [id]: Boolean(enabled) };
      try {
        await db?.setConfig?.({ [PANEL_BUILTIN_PREFS_KEY]: builtinPrefs });
      } catch {
        /* 持久化失败时仍按内存状态生效 */
      }
      await refresh({ preferred: activeId });
      return true;
    }
    if (!plugins?.setEnabled) return false;
    await plugins.setEnabled(id, Boolean(enabled));
    await refresh({ preferred: activeId });
    return true;
  }

  function markConsoleSeen() {
    consoleSeen = alertsCount();
    updateConsoleBadge();
    try {
      Promise.resolve(db?.setConfig?.({ [PANEL_CONSOLE_SEEN_KEY]: consoleSeen })).catch(() => {});
    } catch {
      /* 忽略 */
    }
  }

  function update() {
    try {
      current?.view?.update?.();
    } catch (error) {
      console.warn('[panels] 面板更新失败', error?.message ?? error);
    }
    updateConsoleBadge();
  }

  function bindEvents() {
    if (bound) return;
    bound = true;

    rail.addEventListener('click', (event) => {
      const panelButton = event.target.closest?.('[data-panel]');
      if (panelButton) {
        selectPanel(panelButton.getAttribute('data-panel'));
        return;
      }
      if (event.target.closest?.('[data-panel-console]')) {
        markConsoleSeen();
        openConsole();
        return;
      }
      if (event.target.closest?.('[data-panel-toggle]')) {
        if (hostEl.classList.contains('panel-open')) closeOverlay();
        else {
          openOverlay();
          if (!current) mountActive();
        }
      }
    });

    column.addEventListener('click', (event) => {
      if (event.target.closest?.('[data-panel-close]')) {
        closeOverlay();
        return;
      }
      if (event.target.closest?.('[data-panel-manage]')) {
        openConsole('plugins');
        return;
      }
      if (event.target.closest?.('[data-panel-retry]')) {
        mountActive();
      }
    });
  }

  /* ------------------------------ 生命周期 ------------------------------ */

  async function init() {
    bindEvents();
    try {
      consoleSeen = Number(await db?.getConfig?.(PANEL_CONSOLE_SEEN_KEY, 0)) || 0;
    } catch {
      consoleSeen = 0;
    }
    let last = null;
    try {
      last = await db?.getConfig?.(PANEL_LAST_KEY, null);
    } catch {
      last = null;
    }
    await refresh({ preferred: last });
    return api;
  }

  function destroy() {
    destroyCurrent();
    rail.innerHTML = '';
    column.innerHTML = '';
    hostEl.classList.remove('panel-open');
  }

  const api = {
    init,
    refresh,
    update,
    selectPanel,
    setPanelEnabled,
    /** 供重试与故障注入测试使用：重新挂载当前面板。 */
    remount: mountActive,
    markConsoleSeen,
    destroy,
    /** 只读：当前面板定义列表（含 enabled）。 */
    list() {
      return panels;
    },
    get activeId() {
      return activeId;
    },
    get narrow() {
      return isNarrow();
    },
  };
  return api;
}
