/**
 * 触摸互动：本地分区反馈 + 服务端记忆台词。
 *
 * 两条验收来自 v0.5 M2：
 *   - 本地响应不依赖网络（分区 → 动作/表情是纯函数，同一帧可用）；
 *   - 服务端只挑「有记忆」的台词（首次 / 久别 / 连戳 / 按区域），且不与上一句重复。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  classifyTouch,
  localReaction,
  normalizeTouchZone,
  TOUCH_ZONES,
} from '../web/src/core/touch.js';
import {
  emptyTouchMemory,
  normalizeTouchMemory,
  pickTouchLine,
  readTouchMemory,
  TOUCH_AWAY_MS,
  writeTouchMemory,
} from '../server/bridge/touch.mjs';

test('触摸分区：头部 / 身体 / 舞台空白与非法输入', () => {
  assert.equal(classifyTouch({ x: 0.5, y: 0.2 }), 'head');
  assert.equal(classifyTouch({ x: 0.5, y: 0.6 }), 'body');
  assert.equal(classifyTouch({ x: 0.05, y: 0.6 }), 'stage');
  assert.equal(classifyTouch({ x: 0.5, y: 0.95 }), 'stage');
  assert.equal(classifyTouch({ x: 'a', y: 0.2 }), 'stage');
  assert.equal(classifyTouch({ x: 1.4, y: 0.2 }), 'stage');
  assert.equal(classifyTouch(), 'stage');
  assert.deepEqual([...TOUCH_ZONES], ['head', 'body', 'stage']);
  assert.equal(normalizeTouchZone('face'), 'stage');
});

test('触摸分区：本地反馈是纯函数且动作/表情都在支持集合内', () => {
  const motions = new Set(['nod', 'tilt', 'shake', 'wave', 'surprise', 'bounce', 'idle']);
  const emotions = new Set(['happy', 'worried', 'alert', 'neutral']);
  for (const zone of TOUCH_ZONES) {
    const reaction = localReaction(zone);
    assert.ok(motions.has(reaction.motion), `${zone} 的动作 ${reaction.motion} 不受支持`);
    assert.ok(emotions.has(reaction.emotion), `${zone} 的表情 ${reaction.emotion} 不受支持`);
    assert.deepEqual(localReaction(zone), reaction, '同一区域应得到相同反馈');
  }
  assert.deepEqual(localReaction('nope'), localReaction('stage'));
});

test('触摸台词：首次、按区域、连戳与久别都有专门的话', () => {
  const t0 = 1_700_000_000_000;
  const first = pickTouchLine({ zone: 'head', memory: emptyTouchMemory(), now: t0 });
  assert.match(first.text, /我在|第一次/, '首次触摸应先自报家门');
  assert.equal(first.memory.total, 1);
  assert.equal(first.memory.byZone.head, 1);

  // 同一区域连戳三次：第三次进入「别戳了」分支，情绪变 worried
  let memory = first.memory;
  memory = pickTouchLine({ zone: 'head', memory, now: t0 + 1000 }).memory;
  const third = pickTouchLine({ zone: 'head', memory, now: t0 + 2000 });
  assert.match(third.text, /戳|生气|晕/, '连戳三次应换语气');
  assert.equal(third.emotion, 'worried');
  assert.equal(third.memory.streak.count, 3);

  // 换区域后连击计数清零
  const switched = pickTouchLine({ zone: 'body', memory: third.memory, now: t0 + 3000 });
  assert.equal(switched.memory.streak.zone, 'body');
  assert.equal(switched.memory.streak.count, 1);

  // 超过久别阈值：优先说「你回来啦」
  const away = pickTouchLine({ zone: 'body', memory: switched.memory, now: t0 + TOUCH_AWAY_MS + 5000 });
  assert.match(away.text, /回来|好久|忘了/, '久别后应先打招呼');
});

test('触摸台词：不与上一句重复，且记忆可被容错归一化', () => {
  let memory = emptyTouchMemory();
  const seen = [];
  for (let i = 0; i < 12; i += 1) {
    const picked = pickTouchLine({ zone: 'body', memory, now: 1 + i * 1000 });
    assert.notEqual(picked.text, memory.lastLine, '连续两次不应完全重复');
    seen.push(picked.text);
    memory = picked.memory;
  }
  assert.ok(seen.length === 12);

  const dirty = normalizeTouchMemory({ total: -3, byZone: { head: 'x' }, streak: { zone: 'face', count: 2 }, lastLine: 5 });
  assert.deepEqual(dirty, emptyTouchMemory());

  const store = {
    data: new Map(),
    getConfig(key, fallback) {
      return this.data.has(key) ? this.data.get(key) : fallback;
    },
    setConfig(key, value) {
      this.data.set(key, value);
    },
  };
  assert.equal(readTouchMemory(store).total, 0);
  writeTouchMemory(store, { ...emptyTouchMemory(), total: 2 });
  assert.equal(readTouchMemory(store).total, 2);
});
