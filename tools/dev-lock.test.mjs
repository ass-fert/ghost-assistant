/**
 * 开发者锁回归测试（M1）：纯函数 + 可注入时钟的控制器，不真等 60 秒。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  COOLDOWN_MS,
  MAX_ATTEMPTS,
  attemptsMessage,
  cooldownLeft,
  cooldownMessage,
  createDevLock,
  createLockState,
  lockedHtml,
  markUnlocked,
  recordFailure,
  RELOCK_ON_CLOSE,
  verifyPin,
} from '../web/src/ui/settings/dev-lock.js';

test('verifyPin 忽略首尾空白、大小写敏感、空输入不算失败', () => {
  assert.equal(verifyPin('  admin123  ').ok, true);
  assert.equal(verifyPin('ADMIN123').ok, false);
  assert.deepEqual(verifyPin('   '), { ok: false, empty: true });
});

test('recordFailure 连续三次进入冷却并清零计数', () => {
  let state = createLockState();
  const now = 1000;
  state = recordFailure(state, now);
  assert.equal(state.failures, 1);
  state = recordFailure(state, now);
  assert.equal(state.failures, 2);
  state = recordFailure(state, now);
  assert.equal(state.failures, 0, '进入冷却后重新计数');
  assert.equal(state.cooldownUntil, now + COOLDOWN_MS);
  assert.equal(cooldownLeft(state, now + 1000), COOLDOWN_MS - 1000);
  assert.equal(cooldownLeft(state, now + COOLDOWN_MS + 1), 0);
});

test('markUnlocked 清零失败与冷却', () => {
  const state = markUnlocked();
  assert.deepEqual(state, { failures: 0, cooldownUntil: 0, unlocked: true });
});

test('控制器：错误口令递减次数，第三次进入冷却，冷却期拒绝输入', () => {
  let now = 0;
  const lock = createDevLock({ now: () => now });

  assert.equal(lock.submit('').empty, true, '空输入不计入失败');
  assert.equal(lock.attemptsLeft, MAX_ATTEMPTS);

  assert.equal(lock.submit('bad').attemptsLeft, 2);
  assert.equal(lock.submit('bad').attemptsLeft, 1);
  const third = lock.submit('bad');
  assert.equal(third.ok, false);
  assert.equal(third.cooldown, COOLDOWN_MS);
  assert.equal(lock.attemptsLeft, 0);

  const during = lock.submit('admin123');
  assert.equal(during.ok, false, '冷却期间正确口令也不放行');
  assert.ok(during.cooldown > 0);

  now += COOLDOWN_MS;
  assert.equal(lock.cooldownLeft(), 0);
  const after = lock.submit('admin123');
  assert.equal(after.ok, true);
  assert.equal(lock.unlocked, true);
});

test('控制器：成功一次清零失败次数', () => {
  const lock = createDevLock();
  lock.submit('bad');
  lock.submit('bad');
  assert.equal(lock.attemptsLeft, 1);
  assert.equal(lock.submit('admin123').ok, true);
  assert.equal(lock.attemptsLeft, MAX_ATTEMPTS);
  assert.equal(lock.unlocked, true);
});

test('关闭设置保持当前锁定状态（RELOCK_ON_CLOSE 默认 false）', () => {
  const lock = createDevLock();
  lock.submit('admin123');
  lock.close();
  assert.equal(lock.unlocked, true);
  assert.equal(RELOCK_ON_CLOSE, false);
});

test('lock() 立即回到锁定并清除冷却', () => {
  let now = 0;
  const lock = createDevLock({ now: () => now });
  lock.submit('bad');
  lock.submit('bad');
  lock.submit('bad');
  assert.ok(lock.cooldownLeft() > 0);
  lock.lock();
  assert.equal(lock.unlocked, false);
  assert.equal(lock.cooldownLeft(), 0);
  assert.equal(lock.attemptsLeft, MAX_ATTEMPTS);
});

test('锁定卡片只包含解锁入口，不含设置字段或明文口令', () => {
  const html = lockedHtml({ attemptsLeft: 2 });
  assert.ok(html.includes('data-dev-unlock'));
  assert.ok(html.includes('data-dev-pin'));
  assert.ok(html.includes('type="password"'));
  assert.ok(!html.includes('data-setting='));
  assert.ok(!html.includes('admin123'));
  assert.ok(html.includes('密码错误，还可尝试 2 次'));
});

test('提示文案包含剩余次数与秒数', () => {
  assert.match(attemptsMessage(2), /还可尝试 2 次/);
  assert.match(attemptsMessage(0), /次数过多/);
  assert.match(cooldownMessage(60_000), /60 秒/);
});
