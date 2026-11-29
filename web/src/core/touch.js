/**
 * 触摸分区与即时反馈（:live2d 的交互子模块）。
 *
 * 目标：手指落下的**同一帧**就有动作/表情反馈，不等网络往返。
 * 所以这里只做两件纯函数的事：
 *   1. 把归一化坐标判成区域（头 / 身 / 舞台空白）；
 *   2. 给出该区域的本地动作与表情。
 *
 * 服务端不参与「立即反馈」：它只按区域和历史挑一句台词（见 server/bridge/touch.mjs）。
 * 本模块不碰 DOM、不碰网络，便于单测。
 */

export const TOUCH_ZONES = Object.freeze(['head', 'body', 'stage']);

/** 每个区域的本地反馈：动作必须落在 Avatar.playMotion 支持的动作里。 */
const REACTIONS = Object.freeze({
  head: Object.freeze({ motion: 'surprise', emotion: 'happy' }),
  body: Object.freeze({ motion: 'bounce', emotion: 'happy' }),
  stage: Object.freeze({ motion: 'tilt', emotion: 'neutral' }),
});

export function normalizeTouchZone(zone) {
  return TOUCH_ZONES.includes(zone) ? zone : 'stage';
}

/**
 * 把舞台归一化坐标（0–1，左上原点）判成区域。
 *
 * 角色锚点在底部中央、约占屏高 94.5%，所以用屏幕比例做近似：
 *   - 头部：上部 42%，水平 25%–75%
 *   - 身体：上部 88%，水平 18%–82%
 *   - 其余：舞台空白
 */
export function classifyTouch(pos = {}) {
  const x = Number(pos?.x);
  const y = Number(pos?.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return 'stage';
  if (x < 0 || x > 1 || y < 0 || y > 1) return 'stage';
  if (y <= 0.42 && x >= 0.25 && x <= 0.75) return 'head';
  if (y <= 0.88 && x >= 0.18 && x <= 0.82) return 'body';
  return 'stage';
}

/** 区域 → 本地动作/表情；未知区域退化成舞台反馈，绝不抛错。 */
export function localReaction(zone) {
  return { ...(REACTIONS[normalizeTouchZone(zone)] ?? REACTIONS.stage) };
}
