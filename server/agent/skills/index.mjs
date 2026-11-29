/**
 * 技能层公共入口：匹配 → 执行 → 记指标。
 *
 * Agent 在「AstrBot / LLM / 规则」之前先问一次这里；命中就直接返回，不再调用模型。
 * 未命中返回 null，Agent 保持原有链路（AstrBot → LLM → 规则兜底）。
 */
import { executeSkill } from './executor.mjs';
import { createSkillMetrics } from './metrics.mjs';
import { matchSkill } from './matcher.mjs';
import { listDevices } from '../../devices/index.mjs';

/**
 * @param {object} options
 * @param {object} [options.store] 指标持久化（getConfig/setConfig）
 * @param {Console|object} [options.logger]
 */
export function createSkillLayer({ store = null, logger = console } = {}) {
  const metrics = createSkillMetrics({ store, logger });

  return {
    metrics,

    /**
     * @param {string} text 用户话语
     * @param {object} ctx 会话上下文（control / speak / send …）
     * @param {object} [options]
     * @param {Date} [options.now]
     * @returns {Promise<object|null>} 命中并执行成功才返回结果
     */
    async run(text, ctx, { now = new Date() } = {}) {
      const matched = matchSkill(text);
      if (!matched) return null;
      try {
        const result = await executeSkill(matched.skill, matched.slots, ctx, {
          now,
          store,
          devices: listDevices(ctx),
        });
        if (!result) return null;
        metrics.hit(matched.skill.id);
        return result;
      } catch (error) {
        logger?.warn?.(`[skills] 执行失败（${matched.skill.id}）：${error?.message ?? error}`);
        return null;
      }
    },
  };
}

export { SKILLS } from './definitions.mjs';
export { matchSkill, extractRoom } from './matcher.mjs';
export { executeSkill } from './executor.mjs';
export { createSkillMetrics, summarizeMetrics, SKILL_METRICS_KEY } from './metrics.mjs';
export default createSkillLayer;
