/**
 * 开发者锁：软隔离，挡误触与乱改，不挡能读客户端代码或直接连桥的人。
 *
 * 状态只存在内存：刷新页面 / 重启 App 回到锁定。
 * 纯函数（verifyPin / recordFailure / cooldownLeft）与控制器分离，时钟可注入，
 * 单测不需要真等 60 秒。
 */
import { escapeHtml } from '../../shared/dom.js';

/** 仅在客户端校验的开发者口令；服务端 ADMIN_PASSWORD 是另一套，两者不共用。 */
export const DEV_PIN = 'admin123';
export const MAX_ATTEMPTS = 3;
export const COOLDOWN_MS = 60 * 1000;
/** 想更严时改成 true：关闭设置即重新锁定。 */
export const RELOCK_ON_CLOSE = false;

export function createLockState() {
  return { failures: 0, cooldownUntil: 0, unlocked: false };
}

/** 口令比较：trim 后大小写敏感；空输入不算一次失败。 */
export function verifyPin(input, pin = DEV_PIN) {
  const value = String(input ?? '').trim();
  if (!value) return { ok: false, empty: true };
  return { ok: value === pin, empty: false };
}

export function cooldownLeft(state, now) {
  const until = Number(state?.cooldownUntil) || 0;
  return until > now ? until - now : 0;
}

/** 记一次失败；达到上限进入冷却并清零计数，冷却结束后可重新尝试。 */
export function recordFailure(state, now, { maxAttempts = MAX_ATTEMPTS, cooldownMs = COOLDOWN_MS } = {}) {
  if (cooldownLeft(state, now) > 0) return { ...state };
  const failures = (state?.failures ?? 0) + 1;
  if (failures >= maxAttempts) {
    return { failures: 0, cooldownUntil: now + cooldownMs, unlocked: false };
  }
  return { failures, cooldownUntil: 0, unlocked: false };
}

export function markUnlocked() {
  return { failures: 0, cooldownUntil: 0, unlocked: true };
}

export function createDevLock({
  now = () => Date.now(),
  pin = DEV_PIN,
  maxAttempts = MAX_ATTEMPTS,
  cooldownMs = COOLDOWN_MS,
} = {}) {
  let state = createLockState();

  const controller = {
    get unlocked() {
      return state.unlocked;
    },
    get attemptsLeft() {
      // 冷却期间「还可尝试 0 次」，冷却结束后失败计数已清零
      if (cooldownLeft(state, now()) > 0) return 0;
      return Math.max(0, maxAttempts - state.failures);
    },
    get cooldownRemaining() {
      return cooldownLeft(state, now());
    },
    get maxAttempts() {
      return maxAttempts;
    },
    cooldownLeft() {
      return cooldownLeft(state, now());
    },
    /** @returns {{ok:boolean, empty?:boolean, attemptsLeft?:number, cooldown?:number}} */
    submit(input) {
      const left = cooldownLeft(state, now());
      if (left > 0) return { ok: false, attemptsLeft: 0, cooldown: left };
      const check = verifyPin(input, pin);
      if (check.empty) return { ok: false, empty: true, attemptsLeft: controller.attemptsLeft };
      if (check.ok) {
        state = markUnlocked();
        return { ok: true };
      }
      state = recordFailure(state, now(), { maxAttempts, cooldownMs });
      return {
        ok: false,
        attemptsLeft: controller.attemptsLeft,
        cooldown: cooldownLeft(state, now()),
      };
    },
    lock() {
      state = createLockState();
    },
    /** 关闭设置时调用；默认保持当前状态，便于「关掉再打开继续调」。 */
    close() {
      if (RELOCK_ON_CLOSE) state = createLockState();
    },
  };
  return controller;
}

/* ------------------------------ HTML ------------------------------ */

export function lockedHtml({ attemptsLeft = MAX_ATTEMPTS } = {}) {
  return `
    <section class="dev-lock" data-dev-lock-view>
      <div class="dev-lock-row">
        <span class="dev-lock-icon" aria-hidden="true">🔒</span>
        <div class="dev-lock-copy">
          <strong>开发者选项</strong>
          <small>参数、调试工具与运行日志需要密码</small>
        </div>
        <button class="btn" type="button" data-dev-unlock>解锁</button>
      </div>
      <form class="dev-lock-form" hidden>
        <input class="text-input" type="password" inputmode="text" autocomplete="new-password"
          placeholder="输入开发者密码" enterkeyhint="go" aria-label="开发者密码" data-dev-pin />
        <button class="btn accent" type="submit">进入</button>
      </form>
      <p class="dev-lock-error" hidden>${escapeHtml(attemptsMessage(attemptsLeft))}</p>
      <p class="dev-lock-hint">这是软锁：只防误触和乱改，不构成安全边界。</p>
    </section>`;
}

export function bannerHtml() {
  return `
    <div class="dev-banner" data-dev-banner>
      <span>开发者模式已开启 · 刷新页面或点右侧「锁定」即关闭</span>
      <button class="btn" type="button" data-dev-lock>锁定</button>
    </div>`;
}

export function attemptsMessage(attemptsLeft) {
  if (attemptsLeft <= 0) return '密码错误次数过多，请稍后再试';
  return `密码错误，还可尝试 ${attemptsLeft} 次`;
}

export function cooldownMessage(ms) {
  return `尝试次数过多，请 ${Math.ceil(ms / 1000)} 秒后再试`;
}
