/**
 * 触摸台词：服务端只负责「有记忆」的那一句。
 *
 * 即时反馈（动作/表情）由客户端本地完成（web/src/core/touch.js），这里管的是：
 *   - 记住戳过哪里、戳了几下、多久没戳（跨重启存 store）；
 *   - 按区域与历史挑一句不重复的台词，并给出情绪。
 *
 * 纯函数 + 一个存储读写；会话层只负责发 tts_speak，不在这里做 I/O 之外的判断。
 */

export const TOUCH_MEMORY_KEY = 'touch.memory';

/** 超过这个间隔再戳，就当作「人回来了」。 */
export const TOUCH_AWAY_MS = 10 * 60 * 1000;

const ZONES = ['head', 'body', 'stage'];

const LINES = {
  head: ['嗯？在呢。', '摸头会长不高的。', '诶，别戳脸。', '我在听，你说。'],
  body: ['有点痒。', '我在呢。', '轻一点啦。', '今天也要开开心心的。'],
  stage: ['我在这儿。', '点错地方啦。', '往我身上点才有反应。'],
};

const FIRST_LINES = ['嗯，我在。', '第一次见面，我是幽灵。'];

const AWAY_LINES = ['你回来啦。', '好久不见，我还以为你把我忘了。'];

const STREAK_LINES = ['再戳我可要生气了。', '别戳啦，真的会晕。', '好啦好啦，我出来。'];

export function normalizeTouchZone(zone) {
  return ZONES.includes(zone) ? zone : 'stage';
}

export function emptyTouchMemory() {
  return {
    total: 0,
    byZone: { head: 0, body: 0, stage: 0 },
    streak: { zone: '', count: 0 },
    firstAt: 0,
    lastAt: 0,
    lastLine: '',
  };
}

/** 容错：磁盘上是旧结构 / 脏数据时补齐成合法状态，而不是抛错。 */
export function normalizeTouchMemory(raw) {
  const base = emptyTouchMemory();
  if (!raw || typeof raw !== 'object') return base;
  const count = (value) => {
    const num = Number(value);
    return Number.isFinite(num) && num > 0 ? Math.floor(num) : 0;
  };
  const zone = ZONES.includes(raw.streak?.zone) ? raw.streak.zone : '';
  return {
    total: count(raw.total),
    byZone: {
      head: count(raw.byZone?.head),
      body: count(raw.byZone?.body),
      stage: count(raw.byZone?.stage),
    },
    streak: {
      zone,
      // 区域不合法时连击数没有意义，一并归零。
      count: zone ? count(raw.streak?.count) : 0,
    },
    firstAt: count(raw.firstAt),
    lastAt: count(raw.lastAt),
    lastLine: typeof raw.lastLine === 'string' ? raw.lastLine : '',
  };
}

export function readTouchMemory(store) {
  try {
    return normalizeTouchMemory(store?.getConfig?.(TOUCH_MEMORY_KEY, null));
  } catch {
    return emptyTouchMemory();
  }
}

export function writeTouchMemory(store, memory) {
  try {
    store?.setConfig?.(TOUCH_MEMORY_KEY, normalizeTouchMemory(memory));
    return true;
  } catch {
    return false;
  }
}

/** 确定性挑一句：同一状态总给同一句，且不与上一句重复。 */
function pickLine(pool, seed, lastLine) {
  if (!pool.length) return '';
  let index = Math.abs(Math.floor(seed)) % pool.length;
  if (pool[index] === lastLine && pool.length > 1) index = (index + 1) % pool.length;
  return pool[index];
}

/**
 * @param {object} options
 * @param {'head'|'body'|'stage'} [options.zone]
 * @param {object} [options.memory] 上一次的触摸记忆
 * @param {number} [options.now]
 * @returns {{ text: string, emotion: string, memory: object }}
 */
export function pickTouchLine({ zone = 'stage', memory = emptyTouchMemory(), now = Date.now() } = {}) {
  const state = normalizeTouchMemory(memory);
  const current = normalizeTouchZone(zone);
  const streak = state.streak.zone === current ? state.streak.count + 1 : 1;
  const away = state.lastAt > 0 && now - state.lastAt > TOUCH_AWAY_MS;

  const next = {
    total: state.total + 1,
    byZone: { ...state.byZone, [current]: (state.byZone[current] ?? 0) + 1 },
    streak: { zone: current, count: streak },
    firstAt: state.firstAt || now,
    lastAt: now,
    lastLine: state.lastLine,
  };

  let pool = LINES[current];
  let emotion = 'happy';
  if (state.total === 0) {
    pool = FIRST_LINES;
  } else if (away) {
    pool = AWAY_LINES;
  } else if (streak >= 3) {
    pool = STREAK_LINES;
    emotion = 'worried';
  }

  const text = pickLine(pool, state.total + current.length, state.lastLine);
  next.lastLine = text;
  return { text, emotion, memory: next };
}
