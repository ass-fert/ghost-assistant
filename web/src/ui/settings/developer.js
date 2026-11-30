/**
 * 设置 · 开发者：软锁门 → 形象微调 / 调试工具 / 运行日志。
 *
 * 锁定时只渲染一张卡片；解锁后原地替换为完整开发者区（不整页重渲染）。
 */
import { sectionsOfGroup } from '../../core/settings-schema.js';
import {
  attemptsMessage,
  bannerHtml,
  cooldownMessage,
  lockedHtml,
} from './dev-lock.js';
import { groupHtml } from './fields.js';
import { bindLogPanel, logPanelHtml } from './log-view.js';

export function renderDeveloper({ settings, lock }) {
  if (!lock.unlocked) {
    return lockedHtml({ attemptsLeft: lock.attemptsLeft });
  }
  const tuning = sectionsOfGroup('developer')[0];
  return `
    ${bannerHtml()}
    ${groupHtml('形象微调', tuning?.fields ?? [], settings)}
    <section class="setting-group">
      <h3 class="setting-group-title">调试工具</h3>
      <div class="setting-actions">
        <button class="btn" type="button" data-dev-action="alert">触发演示告警</button>
        <button class="btn" type="button" data-dev-action="reconnect">重新连接</button>
        <button class="btn" type="button" data-dev-action="export">导出设置</button>
      </div>
      <p class="sheet-note">演示告警会走一遍「服务端播报但绝不自动操作设备」的链路。</p>
    </section>
    ${logPanelHtml()}`;
}

function shake(element) {
  if (!element) return;
  element.classList.add('dev-shake');
  setTimeout(() => element.classList.remove('dev-shake'), 320);
}

function showError(node, text, { warn = true } = {}) {
  if (!node) return;
  node.hidden = false;
  node.textContent = text;
  node.classList.toggle('warn', warn);
}

/** 冷却倒计时：输入禁用、文案显示剩余秒数；倒计时结束自动恢复。 */
function startCooldown(ctx, form, input, submit, errorNode, initialMs) {
  const setDisabled = (disabled) => {
    if (input) input.disabled = disabled;
    if (submit) submit.disabled = disabled;
  };
  setDisabled(true);

  const tick = () => {
    const left = initialMs > 0 ? initialMs : ctx.lock.cooldownLeft();
    if (left <= 0) {
      setDisabled(false);
      if (input) {
        input.value = '';
        input.focus();
      }
      showError(errorNode, '可以重新尝试了', { warn: false });
      return true;
    }
    showError(errorNode, cooldownMessage(left));
    initialMs = 0;
    return false;
  };

  if (tick()) return;
  const timer = setInterval(() => {
    if (tick()) clearInterval(timer);
  }, 500);
  ctx.timers.add(timer);
}

function bindLocked(root, ctx) {
  const unlockButton = root.querySelector?.('[data-dev-unlock]');
  const form = root.querySelector?.('.dev-lock-form');
  const input = root.querySelector?.('[data-dev-pin]');
  const errorNode = root.querySelector?.('.dev-lock-error');
  const submit = form?.querySelector?.('button[type="submit"]');
  if (!form || !input) return;

  const openForm = () => {
    form.hidden = false;
    ctx.setDevFormOpen?.(true);
    if (unlockButton) unlockButton.hidden = true;
    input.value = '';
    input.focus?.();
    form.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  };

  unlockButton?.addEventListener('click', openForm);

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const result = ctx.lock.submit(input.value);
    if (result.ok) {
      ctx.rerender();
      return;
    }
    if (result.empty) {
      showError(errorNode, '请输入开发者密码');
      input.focus?.();
      return;
    }
    shake(input);
    input.value = '';
    if (result.cooldown > 0) {
      startCooldown(ctx, form, input, submit, errorNode, result.cooldown);
      return;
    }
    showError(errorNode, attemptsMessage(result.attemptsLeft));
    input.focus?.();
  });

  // 关闭设置再打开时冷却仍可能有效：直接展开表单并禁用输入
  const remaining = ctx.lock.cooldownLeft?.() ?? 0;
  if (remaining > 0) {
    form.hidden = false;
    ctx.setDevFormOpen?.(true);
    if (unlockButton) unlockButton.hidden = true;
    startCooldown(ctx, form, input, submit, errorNode, remaining);
  }
}

function bindUnlocked(root, ctx) {
  root.querySelector?.('[data-dev-lock]')?.addEventListener('click', () => {
    ctx.lock.lock();
    ctx.rerender();
  });

  const buttons = root.querySelectorAll?.('[data-dev-action]') ?? [];
  for (const button of buttons) {
    button.addEventListener('click', () => {
      const action = button.dataset.devAction;
      if (action === 'alert') ctx.home?.triggerDemoAlert?.();
      else if (action === 'reconnect') ctx.actions.reconnect();
      else if (action === 'export') ctx.actions.exportSettings?.();
    });
  }

  const unsubscribe = bindLogPanel(root, {
    logs: ctx.logs,
    toast: ctx.toast,
    appVersion: ctx.appVersion,
    connection: ctx.connection,
    settingsVersion: ctx.settingsVersion,
  });
  if (typeof unsubscribe === 'function') ctx.subscriptions.push(unsubscribe);
}

export function bindDeveloper(root, ctx) {
  if (!ctx.lock.unlocked) bindLocked(root, ctx);
  else bindUnlocked(root, ctx);
}
