/**
 * 技能执行：步骤 → ctx.control(...)。
 *
 * 风险口径与工具调用完全一致：设备目录判定为高风险时，**必须**把 awaitRisk 交给
 * 会话层（屏幕二次确认）。技能层不提供任何「跳过确认」的开关。
 * 任一步被拒绝或失败，整体返回 null，由 Agent 回退到 LLM / 规则。
 */
import { DEFAULT_CATALOG, isHighRisk, listDevices } from '../../devices/index.mjs';

function deviceOf(devices, deviceId) {
  return devices.find((item) => item.deviceId === deviceId) ?? DEFAULT_CATALOG.find((item) => item.deviceId === deviceId) ?? { deviceId };
}

/**
 * @param {object} skill definitions.mjs 里的技能
 * @param {object} slots 匹配到的槽位
 * @param {object} ctx bridge 会话上下文（需要 control）
 * @param {object} [options]
 * @returns {Promise<{speech:string, emotion:string, source:'skill', skillId:string}|null>}
 */
export async function executeSkill(skill, slots, ctx, { now = new Date(), store = null, devices = null } = {}) {
  if (!skill || !ctx) return null;
  const catalog = Array.isArray(devices) ? devices : listDevices(ctx);

  if (skill.kind === 'query') {
    const speech = String(skill.speech?.({ slots, devices: catalog, now }) ?? '').trim();
    if (!speech) return null;
    return { speech, emotion: skill.emotion ?? 'neutral', source: 'skill', skillId: skill.id };
  }

  let actions = 0;
  for (const step of skill.steps ?? []) {
    const device = deviceOf(catalog, step.deviceId);
    const highRisk = isHighRisk(device);
    const startedAt = Date.now();
    let accepted = false;
    try {
      accepted = (await ctx.control?.(step.deviceId, step.cmd, { awaitRisk: highRisk })) !== false;
    } catch {
      accepted = false;
    }
    store?.addAudit?.({
      tool: 'skill.step',
      args: { skillId: skill.id, deviceId: step.deviceId, cmd: step.cmd, riskLevel: highRisk ? 'high' : 'low' },
      result: { accepted },
      source: 'skill',
      durationMs: Date.now() - startedAt,
    });
    if (!accepted) return null;
    actions += 1;
  }

  return {
    speech: String(skill.speech ?? ''),
    emotion: skill.emotion ?? 'neutral',
    source: 'skill',
    skillId: skill.id,
    actions,
  };
}

export default executeSkill;
