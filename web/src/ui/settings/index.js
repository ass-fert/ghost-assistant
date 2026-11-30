/**
 * 设置弹层（v3）：一级列表 → 二级页。
 *
 * 一级固定 5 行：连接 / 助手 / 外观 / 高级 / 开发者。
 * 开发者区由 dev-lock.js 的软锁保护；锁状态只存在控制器内存里，关闭设置不重置。
 *
 * 本文件只做编排：导航、渲染、生命周期（定时器与订阅清理）、字段绑定。
 * 具体页面在 connection / assistant / appearance / advanced / developer 中。
 */
import { DEFAULT_MODEL_ID, modelOf } from '../../core/models.js';
import { SETTINGS_VERSION } from '../../core/settings-schema.js';
import { escapeHtml } from '../../shared/dom.js';
import { bindAdvanced, renderAdvanced } from './advanced.js';
import { bindAppearance, renderAppearance } from './appearance.js';
import { bindAssistant, renderAssistant } from './assistant.js';
import { bindConnection, renderConnection } from './connection.js';
import { createDevLock } from './dev-lock.js';
import { bindDeveloper, renderDeveloper } from './developer.js';
import { bindFields } from './fields.js';
import { pageOf, PAGES, summaryOf } from './navigation.js';

const CLOSE_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="m6 6 12 12M18 6 6 18"/></svg>';

export function createSettingsSheet({
  store,
  home,
  actions,
  toast,
  platform = {},
  dialog,
  llm = null,
  tts = null,
  logs = null,
  voice = null,
}) {
  const sheet = document.getElementById('settings-sheet');
  const backdrop = document.getElementById('sheet-backdrop');
  const lock = createDevLock();
  let page = null;
  let devFormOpen = false;
  let openIntent = false;
  let hideTimer = null;
  let returnFocus = null;
  let timers = new Set();
  let subscriptions = [];

  function clearTimers() {
    for (const id of timers) {
      clearInterval(id);
      clearTimeout(id);
    }
    timers = new Set();
  }

  function clearSubscriptions() {
    for (const unsubscribe of subscriptions) {
      try {
        unsubscribe?.();
      } catch {
        /* 订阅清理失败不阻塞渲染 */
      }
    }
    subscriptions = [];
  }

  function open({ page: target = null } = {}) {
    openIntent = true;
    clearTimeout(hideTimer);
    if (sheet.hidden) returnFocus = document.activeElement;
    page = target;
    render();
    sheet.hidden = false;
    backdrop.hidden = false;
    sheet.scrollTop = 0;
    // 首帧再加 class 才有滑入动画；无头/后台标签页可能不产帧，用超时兜底保证可见
    const show = () => {
      if (!openIntent) return;
      sheet.classList.add('open');
      backdrop.classList.add('open');
      sheet.focus?.({ preventScroll: true });
    };
    requestAnimationFrame(show);
    setTimeout(show, 80);
  }

  function close() {
    openIntent = false;
    sheet.classList.remove('open');
    backdrop.classList.remove('open');
    clearTimers();
    clearSubscriptions();
    page = null;
    lock.close();
    hideTimer = setTimeout(() => {
      if (openIntent) return;
      sheet.hidden = true;
      backdrop.hidden = true;
    }, 340);
    // 关闭后把焦点还给触发按钮，键盘用户不会掉到 body 上
    if (returnFocus && typeof returnFocus.focus === 'function' && document.contains(returnFocus)) {
      returnFocus.focus({ preventScroll: true });
    }
    returnFocus = null;
  }

  function dynamicOptions() {
    return { ttsVoices: voice?.listVoices?.() ?? [] };
  }

  /* ------------------------------ 渲染 ------------------------------ */

  function currentContext() {
    const { settings, connection } = store.get();
    const appVersion = platform.appVersion?.() ?? '';
    return {
      store,
      home,
      actions,
      toast,
      platform,
      dialog,
      llm,
      tts,
      logs,
      voice,
      lock,
      settings,
      connection,
      appVersion,
      settingsVersion: SETTINGS_VERSION,
      timers,
      subscriptions,
      rerender: render,
      navigate,
      setDevFormOpen(open) {
        devFormOpen = Boolean(open);
      },
    };
  }

  function listHtml(ctx) {
    const modelName = modelOf(ctx.settings.modelId ?? DEFAULT_MODEL_ID)?.name ?? '';
    const rows = PAGES.map((entry) => {
      const summary = summaryOf(entry.id, {
        settings: ctx.settings,
        connection: ctx.connection,
        modelName,
        devLocked: !lock.unlocked,
      });
      const locked = entry.id === 'developer' && !lock.unlocked;
      return `
        <button class="settings-row" type="button" data-page="${entry.id}">
          <span class="settings-row-icon" aria-hidden="true">${entry.icon}</span>
          <span class="settings-row-body">
            <strong>${escapeHtml(entry.title)}${locked ? ' <span class="settings-lock" aria-label="需要密码">🔒</span>' : ''}</strong>
            <small>${escapeHtml(summary)}</small>
          </span>
          <span class="settings-row-arrow" aria-hidden="true">›</span>
        </button>`;
    }).join('');

    return `
      <div class="sheet-head">
        <h2>设置</h2>
        <button class="icon-btn" type="button" data-close aria-label="关闭">${CLOSE_ICON}</button>
      </div>
      <nav class="settings-nav" aria-label="设置分类">${rows}</nav>
      <details class="about-block">
        <summary>关于与第三方许可</summary>
        <p class="sheet-note">幽灵 AI 管家 · 设置结构 v${SETTINGS_VERSION}</p>
        <p class="sheet-note">
          Live2D Cubism SDK 与模型受各自许可约束；内置 AstrBot 以 AGPL-3.0 发布，
          源码见 <code>vendor/astrbot/</code>。
        </p>
      </details>
      <p class="sheet-foot">
        幽灵 AI 管家 · <span id="app-version">${ctx.appVersion ? `v${escapeHtml(ctx.appVersion)}` : 'Web 预览'}</span><br />
        Cubism 原生渲染 + AstrBot 事件协议
      </p>`;
  }

  function sectionHtml(id, ctx) {
    switch (id) {
      case 'connection':
        return renderConnection(ctx);
      case 'assistant':
        return renderAssistant({
          ...ctx,
          dynamicOptions: dynamicOptions(),
          llmState: llm?.getCached?.() ?? null,
          ttsState: tts?.getCached?.() ?? null,
        });
      case 'appearance':
        return renderAppearance(ctx);
      case 'advanced':
        return renderAdvanced(ctx);
      case 'developer':
        return renderDeveloper(ctx);
      default:
        return '';
    }
  }

  function pageHtml(id, ctx) {
    const definition = pageOf(id);
    if (!definition) return listHtml(ctx);
    return `
      <div class="sheet-head">
        <button class="icon-btn" type="button" data-back aria-label="返回">‹</button>
        <h2>${escapeHtml(definition.title)}</h2>
        <button class="icon-btn" type="button" data-close aria-label="关闭">${CLOSE_ICON}</button>
      </div>
      ${sectionHtml(id, ctx)}`;
  }

  function render() {
    clearTimers();
    clearSubscriptions();
    devFormOpen = false;
    const ctx = currentContext();
    const scrollTop = sheet.scrollTop;
    sheet.innerHTML = page ? pageHtml(page, ctx) : listHtml(ctx);
    bind(ctx);
    // 部分刷新（音色列表 / 模型列表）不该把用户滚到顶部；换页由 navigate 显式归零
    if (scrollTop > 0) sheet.scrollTop = scrollTop;
  }

  /* ------------------------------ 绑定 ------------------------------ */

  function handleSetting(key, value) {
    if (key === 'voiceWatch') {
      const accepted = actions.setVoiceWatch?.(Boolean(value));
      // 权限/平台不支持时控制器会回滚设置；开关必须跟着回滚，不能停在“已开启”
      if (accepted === false) render();
      return;
    }
    actions.updateSettings({ [key]: value });
  }

  function bind(ctx) {
    sheet.querySelector('[data-close]')?.addEventListener('click', close);
    sheet.querySelector('[data-back]')?.addEventListener('click', () => navigate(null));
    for (const row of sheet.querySelectorAll('[data-page]')) {
      row.addEventListener('click', () => navigate(row.getAttribute('data-page')));
    }

    const options = dynamicOptions();
    bindFields(sheet, { onChange: handleSetting, dynamicOptions: options });

    if (!page) return;
    const pageCtx = { ...ctx, dynamicOptions: options };
    if (page === 'connection') bindConnection(sheet, pageCtx);
    else if (page === 'assistant') bindAssistant(sheet, pageCtx);
    else if (page === 'appearance') bindAppearance(sheet, pageCtx);
    else if (page === 'advanced') bindAdvanced(sheet, pageCtx);
    else if (page === 'developer') bindDeveloper(sheet, pageCtx);
  }

  function navigate(id) {
    page = id ? pageOf(id)?.id ?? null : null;
    render();
    if (page) sheet.scrollTop = 0;
  }

  /** Esc 优先收起密码框，其次从二级页返回；返回 false 表示交给上层关闭弹层。 */
  function handleEscape() {
    if (page === 'developer' && !lock.unlocked && devFormOpen) {
      devFormOpen = false;
      const form = sheet.querySelector('.dev-lock-form');
      if (form) form.hidden = true;
      const unlock = sheet.querySelector('[data-dev-unlock]');
      if (unlock) {
        unlock.hidden = false;
        unlock.focus?.();
      }
      const error = sheet.querySelector('.dev-lock-error');
      if (error) error.hidden = true;
      return true;
    }
    if (page) {
      navigate(null);
      return true;
    }
    return false;
  }

  backdrop?.addEventListener('click', close);

  return {
    render,
    open,
    close,
    refreshModels() {
      // 一级列表的摘要也带形象名，导入/切换后停在列表页也要刷新
      if (!page || page === 'appearance') render();
    },
    /** 原生语音包变化后刷新「本地音色」下拉框（只在助手页时重渲染）。 */
    refreshVoiceOptions() {
      if (page === 'assistant') render();
    },
    navigate,
    handleEscape,
    /** 测试与自动化用：提交一次开发者口令；成功时原地重渲染。 */
    submitDevPin(pin) {
      const result = lock.submit(pin);
      if (result.ok) render();
      return result;
    },
    lockDeveloper() {
      lock.lock();
      render();
    },
    get isOpen() {
      return sheet.classList.contains('open');
    },
    get page() {
      return page;
    },
    get devUnlocked() {
      return lock.unlocked;
    },
  };
}
