/**
 * AstrBot 侧 Agent 运行时。
 *
 * - OpenAI 兼容 LLM（连接 3s、总 15s 超时）；未配置或失败时走规则兜底；
 * - 工具：control_device / query_device / query_sensor_history / set_live2d / plugin_tool；
 * - 单轮最多 5 次工具调用，单工具 5s 超时，全部写入 tool_audit；
 * - 工具结果以 role=tool 回传模型继续推理；
 * - 回复按句下发 tts_speak（由 bridge 的 speak 实现 streamId / emotion）；
 * - 长期记忆关键词召回注入 system prompt。
 *
 * 具体实现拆分：llm（补全客户端）/ tools（定义与执行）/ rules（规则兜底）/
 * devices（目录与名称解析）/ text（分句与情绪）。
 */
import { chatCompletion, readLlmConfig } from './llm.mjs';
import { guessEmotion } from './text.mjs';
import { executeTool, MAX_TOOL_CALLS, TOOL_DEFINITIONS } from './tools.mjs';
import { runRules } from './rules.mjs';
import {
  ROOM_CN,
  deviceLabel,
  findDeviceId,
  listDevices,
  resolveDevice,
} from './devices.mjs';

const SEVERITIES = new Set(['info', 'warning', 'critical']);

export class Agent {
  constructor({ store, llm = undefined, logger = console, maxToolCalls = MAX_TOOL_CALLS } = {}) {
    this.store = store;
    this.logger = logger;
    this.llm = llm === undefined ? readLlmConfig() : llm || null;
    this.maxToolCalls = Math.max(1, Number(maxToolCalls) || MAX_TOOL_CALLS);
  }

  get llmEnabled() {
    return Boolean(this.llm?.baseUrl);
  }

  /**
   * 处理一次用户话语。
   * @param {string} text
   * @param {object} ctx bridge 会话上下文：
   *   { send, speak(text,emotion), control(deviceId,cmd,{awaitRisk}), listDevices(),
   *     rpc(method,params,timeout), invokePlugin(payload,timeout), source }
   */
  async handleUtterance(text, ctx) {
    const utterance = String(text ?? '').trim();
    if (!utterance || !ctx) return { ok: false, reason: 'empty' };
    const history = this._recentHistory(8);
    this.store.addChat({
      role: 'user',
      text: utterance,
      meta: { source: ctx.source ?? 'client' },
    });
    ctx.send?.({ type: 'dialog_state', state: 'THINKING' });

    let result;
    if (this.llmEnabled) {
      try {
        result = await this.runLlm(utterance, ctx, history);
      } catch (error) {
        this.logger?.warn?.(`[agent] LLM 调用失败，使用规则兜底：${error.message}`);
        this.store.addChat({
          role: 'system',
          text: `LLM 调用失败：${error.message}`,
          meta: { source: 'agent', level: 'warn' },
        });
        result = await this.runRules(utterance, ctx);
      }
    } else {
      result = await this.runRules(utterance, ctx);
    }

    if (!result) return { ok: false, reason: 'no_reply' };
    if (result.speech) {
      ctx.speak?.(result.speech, result.emotion ?? 'neutral');
      this.store.addChat({
        role: 'assistant',
        text: result.speech,
        meta: { source: result.source ?? 'agent', emotion: result.emotion ?? 'neutral' },
      });
    }
    return { ok: true, ...result };
  }

  _recentHistory(limit) {
    const { items } = this.store.listChat({ limit, offset: 0 });
    return items
      .slice()
      .reverse()
      .filter((row) => row.role === 'user' || row.role === 'assistant')
      .map((row) => ({ role: row.role, content: String(row.text).slice(0, 2000) }));
  }

  _systemPrompt(ctx) {
    const devices = listDevices(ctx);
    const deviceLines = devices
      .map((device) => {
        const label = deviceLabel(device);
        const room = ROOM_CN[device.room] ?? device.room ?? '';
        const state = device.state ?? 'unknown';
        const value = device.value !== undefined && device.value !== null ? `，数值 ${device.value}` : '';
        // 风险等级只存在于服务端，不写入提示词。
        return `- ${label}（${device.deviceId}，${room || '未分区'}，${state}${value}）`;
      })
      .join('\n');
    const memories = this.store.searchMemory(this._lastUserText ?? '', 6);
    const memoryLines = memories.length
      ? memories.map((row) => `- ${row.text}`).join('\n')
      : '- （暂无长期记忆）';
    const now = new Date().toLocaleString('zh-CN', { hour12: false });
    return [
      '你是「幽灵」，一位住在平板里的 Live2D AI 智能家居管家。',
      '回答要口语化、简短、可靠，中文，通常 1-3 句；不要输出 Markdown。',
      '需要操作设备时必须调用工具，不要编造设备状态。',
      '高风险设备（例如门锁）绝不能在未经用户屏幕确认时执行，相关操作应提示用户确认。',
      '',
      `当前时间：${now}`,
      '可用设备：',
      deviceLines || '- （暂无设备）',
      '',
      '与用户相关的长期记忆：',
      memoryLines,
    ].join('\n');
  }

  async runLlm(utterance, ctx, history = []) {
    this._lastUserText = utterance;
    const messages = [
      { role: 'system', content: this._systemPrompt(ctx) },
      ...history,
      { role: 'user', content: utterance },
    ];
    let toolCalls = 0;

    for (let round = 0; round < this.maxToolCalls + 2; round += 1) {
      const data = await chatCompletion(this.llm, messages, TOOL_DEFINITIONS);
      const message = data?.choices?.[0]?.message;
      if (!message) throw new Error('LLM 返回为空');
      const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
      messages.push({
        role: 'assistant',
        content: message.content ?? '',
        ...(calls.length ? { tool_calls: calls } : {}),
      });

      if (!calls.length) {
        const content = String(message.content ?? '').trim();
        if (!content) throw new Error('LLM 未返回文本');
        return { speech: content, emotion: guessEmotion(content), source: 'llm' };
      }

      for (const call of calls) {
        if (toolCalls >= this.maxToolCalls) {
          messages.push({
            role: 'tool',
            tool_call_id: call.id,
            content: JSON.stringify({ ok: false, error: '本轮工具调用已达上限' }),
          });
          continue;
        }
        toolCalls += 1;
        const result = await executeTool(this, call, ctx);
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          name: call.function?.name,
          content: JSON.stringify(result).slice(0, 8000),
        });
      }

      if (toolCalls >= this.maxToolCalls) {
        // 已经拿到工具结果，让模型收尾；不再接受新的工具调用。
        messages.push({ role: 'system', content: '工具调用次数已达上限，请直接用中文总结结果，不要再调用工具。' });
      }
    }
    return { speech: '我已经处理好了，还需要我做什么吗？', emotion: 'neutral', source: 'llm' };
  }

  async runRules(text, ctx) {
    return runRules(this, text, ctx);
  }

  /* ------------------------------ 主动告警 ------------------------------ */

  /**
   * 客户端 alert 上行：落库并生成简短播报；绝不自动执行设备操作。
   */
  async handleAlert(ctx, payload = {}) {
    const severity = SEVERITIES.has(String(payload.severity)) ? String(payload.severity) : 'warning';
    const rawMsg = String(payload.msg ?? payload.message ?? '检测到异常').trim().slice(0, 500) || '检测到异常';
    const ruleId = payload.ruleId ?? payload.rule_id ?? null;
    const deviceId = payload.deviceId ?? payload.device_id ?? null;

    if (ruleId) {
      const rule = this.store.getAlertRule(ruleId);
      if (rule && rule.enabled === false) return { ok: true, skipped: true, reason: '规则已停用' };
    }

    const devices = listDevices(ctx);
    const device = deviceId ? devices.find((item) => item.deviceId === String(deviceId)) : null;
    const name = device ? deviceLabel(device) : deviceId ? String(deviceId) : '家里';
    const prefix = severity === 'critical' ? '紧急提醒' : severity === 'warning' ? '提醒你一下' : '小提示';
    const speech = `${prefix}，${name}${rawMsg.startsWith('，') ? '' : '：'}${rawMsg}`.replace(/：\s*$/, '。');

    try {
      this.store.addAlertEvent({ ruleId, deviceId, msg: rawMsg, severity });
    } catch (error) {
      this.logger?.warn?.(`[agent] 告警落库失败：${error.message}`);
    }

    ctx.speak?.(speech, severity === 'critical' ? 'alert' : 'worried');
    this.store.addChat({
      role: 'assistant',
      text: speech,
      meta: { source: 'alert', ruleId, deviceId, severity },
    });
    return { ok: true, speech, severity };
  }

  /* ------------------------------ 兼容旧调用 ------------------------------ */

  _devices(ctx) {
    return listDevices(ctx);
  }

  _findDeviceId(text) {
    return findDeviceId(text);
  }

  _resolveDevice(devices, key) {
    return resolveDevice(devices, key);
  }
}

export { DEFAULT_CATALOG } from './devices.mjs';
export { TOOL_DEFINITIONS, MAX_TOOL_CALLS, TOOL_TIMEOUT_MS } from './tools.mjs';
export { splitSentences } from './text.mjs';
export default Agent;
