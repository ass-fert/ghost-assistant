/**
 * AstrBot 侧 Agent
 *
 * - OpenAI 兼容 /chat/completions；连接 3s、总 15s 超时；未配置或失败时走规则兜底；
 * - 工具：control_device / query_device / query_sensor_history / set_live2d / plugin_tool；
 * - 单轮最多 5 次工具调用，单工具 5s 超时，全部写入 tool_audit；
 * - 工具结果以 role=tool 回传模型继续推理；
 * - 回复按句下发 tts_speak（由 bridge 的 speak 实现 streamId / emotion）；
 * - 长期记忆关键词召回注入 system prompt。
 */
const MAX_TOOL_CALLS = 5;
const TOOL_TIMEOUT_MS = 5000;
const LLM_CONNECT_TIMEOUT_MS = 3000;
const LLM_TOTAL_TIMEOUT_MS = 15000;

const SEVERITIES = new Set(['info', 'warning', 'critical']);

const DEFAULT_CATALOG = [
  { deviceId: 'light_living_01', deviceType: 'light', name: '客厅主灯', room: 'living_room', state: 'off', value: 0 },
  { deviceId: 'ac_living_01', deviceType: 'ac', name: '客厅空调', room: 'living_room', state: 'off', value: 26 },
  { deviceId: 'curtain_living_01', deviceType: 'curtain', name: '客厅窗帘', room: 'living_room', state: 'closed', value: 0 },
  { deviceId: 'light_bed_01', deviceType: 'light', name: '床头灯', room: 'bedroom', state: 'off', value: 0 },
  { deviceId: 'humidifier_living_01', deviceType: 'humidifier', name: '加湿器', room: 'living_room', state: 'off', value: 0 },
  { deviceId: 'lock_entry_01', deviceType: 'lock', name: '玄关门锁', room: 'entry', state: 'locked', value: 0 },
];

const NAME_ALIASES = [
  ['light_living_01', ['客厅灯', '客厅主灯', '主灯', '大灯']],
  ['light_bed_01', ['床头灯', '卧室灯', '小夜灯']],
  ['ac_living_01', ['空调', '冷气']],
  ['curtain_living_01', ['窗帘']],
  ['humidifier_living_01', ['加湿器']],
  ['lock_entry_01', ['门锁', '大门', '门']],
];

const ROOM_CN = { living_room: '客厅', bedroom: '卧室', entry: '玄关' };

const clampNumber = (value, min, max) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.min(max, Math.max(min, Math.trunc(n)));
};

const deviceLabel = (device) => device?.extra?.name ?? device?.name ?? device?.deviceId ?? '设备';

const isHighRisk = (device) =>
  device?.extra?.riskLevel === 'high' || /(^|_)lock(_|$)/.test(String(device?.deviceId ?? ''));

const isOn = (device) => !['off', 'closed', 'locked'].includes(device?.state);

function withTimeout(promise, ms, label) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(`${label} 超时`);
      error.code = 'TIMEOUT';
      reject(error);
    }, ms);
  });
  return Promise.race([Promise.resolve(promise), timeout]).finally(() => clearTimeout(timer));
}

/** 按句拆分，兼顾没有标点的长文本。 */
export function splitSentences(text, maxLength = 120) {
  const source = String(text ?? '').trim();
  if (!source) return [];
  const chunks = source
    .split(/(?<=[。！？!?；;])/)
    .map((s) => s.trim())
    .filter(Boolean);
  const out = [];
  for (const chunk of chunks) {
    if (chunk.length <= maxLength) {
      out.push(chunk);
      continue;
    }
    for (let i = 0; i < chunk.length; i += maxLength) out.push(chunk.slice(i, i + maxLength));
  }
  return out;
}

function normalizeBaseUrl(base) {
  const value = String(base ?? '').trim().replace(/\/+$/, '');
  if (!value) return '';
  return value.endsWith('/chat/completions') ? value : `${value}/chat/completions`;
}

function guessEmotion(text) {
  const content = String(text ?? '');
  if (/告警|危险|报警|紧急/.test(content)) return 'alert';
  if (/注意|小心|抱歉|无法|失败|确认|危险/.test(content)) return 'worried';
  if (/已|好|欢迎|开心|完成|可以|不用谢/.test(content)) return 'happy';
  return 'neutral';
}

function readLlmConfig() {
  if (String(process.env.LLM_DISABLED ?? '') === '1') return null;
  const baseUrl = String(process.env.LLM_BASE_URL ?? '').trim();
  if (!baseUrl) return null;
  return {
    baseUrl,
    apiKey: String(process.env.LLM_API_KEY ?? '').trim(),
    model: String(process.env.LLM_MODEL ?? 'gpt-4o-mini').trim() || 'gpt-4o-mini',
  };
}

const TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'control_device',
      description: '控制一个家居设备，例如开灯、关灯、调节空调温度、开合窗帘、门锁。',
      parameters: {
        type: 'object',
        properties: {
          deviceId: { type: 'string', description: '设备 ID，优先使用系统提示中的 ID' },
          device: { type: 'string', description: '设备名称或房间，不知道 ID 时填写' },
          state: {
            type: 'string',
            enum: ['on', 'off', 'open', 'closed', 'locked', 'unlocked'],
            description: '目标状态',
          },
          value: { type: 'number', description: '亮度 / 温度 / 开合度等数值' },
        },
        required: ['state'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'query_device',
      description: '查询设备当前状态，可按设备 ID、名称或房间筛选。',
      parameters: {
        type: 'object',
        properties: {
          deviceId: { type: 'string' },
          device: { type: 'string', description: '设备名称或房间' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'query_sensor_history',
      description: '查询温湿度等传感器历史数据。',
      parameters: {
        type: 'object',
        properties: {
          deviceId: { type: 'string' },
          metric: { type: 'string', enum: ['temperature', 'humidity'] },
          hours: { type: 'number', description: '回溯小时数，1-24' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'set_live2d',
      description: '控制虚拟形象动作与情绪。',
      parameters: {
        type: 'object',
        properties: {
          motionId: { type: 'string', enum: ['idle', 'nod', 'tilt', 'surprise', 'wave'] },
          emotion: { type: 'string', enum: ['neutral', 'happy', 'worried', 'alert'] },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'plugin_tool',
      description: '调用已安装插件提供的工具（会转发到平板端执行）。',
      parameters: {
        type: 'object',
        properties: {
          pluginId: { type: 'string' },
          tool: { type: 'string' },
          args: { type: 'object', description: '插件工具参数' },
        },
        required: ['pluginId', 'tool'],
      },
    },
  },
];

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
    const devices = this._devices(ctx);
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
      const data = await this._chatCompletion(messages, TOOL_DEFINITIONS);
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
        const result = await this._executeTool(call, ctx);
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

  async _chatCompletion(messages, tools) {
    const url = normalizeBaseUrl(this.llm.baseUrl);
    const controller = new AbortController();
    let totalTimer = null;
    let connectTimer = null;
    try {
      totalTimer = setTimeout(() => controller.abort(new Error('LLM 总超时')), LLM_TOTAL_TIMEOUT_MS);
      connectTimer = setTimeout(() => controller.abort(new Error('LLM 连接超时')), LLM_CONNECT_TIMEOUT_MS);
      const headers = { 'content-type': 'application/json' };
      if (this.llm.apiKey) headers.authorization = `Bearer ${this.llm.apiKey}`;
      const response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: this.llm.model,
          messages,
          tools,
          tool_choice: 'auto',
          temperature: 0.4,
        }),
        signal: controller.signal,
      });
      clearTimeout(connectTimer);
      connectTimer = null;
      const raw = await response.text();
      if (!response.ok) throw new Error(`LLM HTTP ${response.status}：${raw.slice(0, 200)}`);
      try {
        return JSON.parse(raw);
      } catch {
        throw new Error('LLM 返回不是合法 JSON');
      }
    } finally {
      if (totalTimer) clearTimeout(totalTimer);
      if (connectTimer) clearTimeout(connectTimer);
    }
  }

  /* ------------------------------ 工具 ------------------------------ */

  async _executeTool(call, ctx) {
    const name = call?.function?.name ?? 'unknown';
    const startedAt = Date.now();
    let args = {};
    let result;
    try {
      args = this._parseArgs(call?.function?.arguments);
      result = await withTimeout(this._dispatchTool(name, args, ctx), TOOL_TIMEOUT_MS, `工具 ${name}`);
      if (!result || typeof result !== 'object') result = { ok: true, data: result };
    } catch (error) {
      result = { ok: false, error: error.message };
    }
    const durationMs = Date.now() - startedAt;
    try {
      this.store.addAudit({
        tool: name,
        args,
        result,
        source: 'agent',
        durationMs,
      });
    } catch (error) {
      this.logger?.warn?.(`[agent] 审计写入失败：${error.message}`);
    }
    return result;
  }

  _parseArgs(raw) {
    if (raw === null || raw === undefined || raw === '') return {};
    if (typeof raw === 'object') return raw;
    try {
      const parsed = JSON.parse(String(raw));
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      throw new Error('工具参数不是合法 JSON');
    }
  }

  async _dispatchTool(name, args, ctx) {
    switch (name) {
      case 'control_device':
        return this._toolControlDevice(args, ctx);
      case 'query_device':
        return this._toolQueryDevice(args, ctx);
      case 'query_sensor_history':
        return this._toolSensorHistory(args, ctx);
      case 'set_live2d':
        return this._toolSetLive2d(args, ctx);
      case 'plugin_tool':
        return this._toolPlugin(args, ctx);
      default:
        return { ok: false, error: `未知工具：${name}` };
    }
  }

  async _toolControlDevice(args, ctx) {
    const devices = this._devices(ctx);
    const device = this._resolveDevice(devices, args.deviceId ?? args.device);
    if (!device) return { ok: false, error: '没有找到对应设备' };
    const state = String(args.state ?? '').toLowerCase();
    const allowed = ['on', 'off', 'open', 'closed', 'locked', 'unlocked'];
    if (!allowed.includes(state)) return { ok: false, error: '目标状态不合法' };
    const cmd = { state };
    if (args.value !== undefined && args.value !== null && args.value !== '') {
      const value = clampNumber(args.value, 0, 100);
      if (value !== null) cmd.value = value;
    }
    const risk = isHighRisk(device);
    if (risk) {
      // 下发后由平板端强制二次确认，Agent 不等待、不假定成功。
      await ctx.control?.(device.deviceId, cmd, { awaitRisk: false });
      this.store.addAudit({
        tool: 'control_device.risk',
        args: { deviceId: device.deviceId, cmd, riskLevel: 'high' },
        result: { pendingConfirm: true },
        source: 'agent',
        durationMs: 0,
      });
      return {
        ok: true,
        pendingConfirm: true,
        deviceId: device.deviceId,
        name: deviceLabel(device),
        message: '已下发指令，等待用户在平板屏幕二次确认',
      };
    }
    const accepted = await ctx.control?.(device.deviceId, cmd, { awaitRisk: false });
    return {
      ok: accepted !== false,
      deviceId: device.deviceId,
      name: deviceLabel(device),
      state,
      ...(cmd.value !== undefined ? { value: cmd.value } : {}),
    };
  }

  _toolQueryDevice(args, ctx) {
    const devices = this._devices(ctx);
    const query = String(args.deviceId ?? args.device ?? '').trim();
    const rows = query
      ? devices.filter(
          (device) =>
            device.deviceId === query ||
            deviceLabel(device).includes(query) ||
            String(ROOM_CN[device.room] ?? device.room ?? '').includes(query),
        )
      : devices;
    return {
      ok: true,
      items: rows.map((device) => ({
        deviceId: device.deviceId,
        name: deviceLabel(device),
        room: ROOM_CN[device.room] ?? device.room ?? '',
        online: device.online !== false,
        state: device.state,
        value: device.value,
        unit: device.unit ?? null,
      })),
    };
  }

  async _toolSensorHistory(args, ctx) {
    const params = {
      deviceId: args.deviceId ? String(args.deviceId) : 'sensor_living_01',
      metric: args.metric === 'humidity' ? 'humidity' : 'temperature',
      hours: clampNumber(args.hours ?? 6, 1, 24) ?? 6,
    };
    if (typeof ctx.rpc === 'function') {
      try {
        const data = await withTimeout(ctx.rpc('sensor.history', params), TOOL_TIMEOUT_MS, '传感器历史');
        return { ok: true, ...data, source: 'client' };
      } catch (error) {
        return {
          ok: false,
          error: `平板端历史数据不可用：${error.message}`,
          fallback: this._syntheticSensor(params, ctx),
        };
      }
    }
    return { ok: true, ...this._syntheticSensor(params, ctx) };
  }

  _syntheticSensor(params, ctx) {
    const devices = this._devices(ctx);
    const sensor = devices.find((device) => device.deviceId === params.deviceId) ?? {};
    const base = params.metric === 'humidity' ? Number(sensor.extra?.humidity ?? 52) : Number(sensor.value ?? 24.6);
    const unit = params.metric === 'humidity' ? '%' : '℃';
    const now = Date.now();
    const items = Array.from({ length: 6 }, (_, index) => ({
      ts: now - (5 - index) * 60 * 60 * 1000,
      value: Math.round((base + Math.sin(index * 1.3) * 0.9) * 10) / 10,
      unit,
    }));
    return { ok: true, items, source: 'fallback' };
  }

  _toolSetLive2d(args, ctx) {
    const motions = new Set(['idle', 'nod', 'tilt', 'surprise', 'wave']);
    const motionId = motions.has(String(args.motionId)) ? String(args.motionId) : 'idle';
    ctx.send?.({ type: 'live2d_motion', motionId });
    if (args.emotion) ctx.send?.({ type: 'live2d_param', key: 'emotion', value: String(args.emotion) });
    return { ok: true, motionId };
  }

  async _toolPlugin(args, ctx) {
    const pluginId = String(args.pluginId ?? '').trim();
    const tool = String(args.tool ?? '').trim();
    if (!pluginId || !tool) return { ok: false, error: 'pluginId 与 tool 不能为空' };
    if (typeof ctx.invokePlugin !== 'function') return { ok: false, error: '平板端未连接，无法调用插件' };
    const result = await withTimeout(
      ctx.invokePlugin({ pluginId, tool, args: args.args ?? {} }),
      TOOL_TIMEOUT_MS,
      '插件工具',
    );
    return { ok: true, result };
  }

  /* ------------------------------ 规则兜底 ------------------------------ */

  async runRules(text, ctx) {
    const utterance = String(text ?? '');
    const devices = this._devices(ctx);
    const byId = new Map(devices.map((device) => [device.deviceId, device]));
    const control = (deviceId, cmd, options) => this._ruleControl(ctx, byId.get(deviceId), deviceId, cmd, options);

    if (/晚安|睡觉|睡眠/.test(utterance)) {
      await control('light_living_01', { state: 'off' });
      await control('light_bed_01', { state: 'off' });
      await control('curtain_living_01', { state: 'closed', value: 0 });
      await control('ac_living_01', { state: 'on', value: 27 });
      return { speech: '晚安。灯都关了，空调调到 27 度，做个好梦。', emotion: 'happy', source: 'rule' };
    }
    if (/回家/.test(utterance)) {
      await control('light_living_01', { state: 'on', value: 70 });
      await control('ac_living_01', { state: 'on', value: 26 });
      await control('curtain_living_01', { state: 'open', value: 80 });
      return { speech: '欢迎回家，客厅已经准备好了。', emotion: 'happy', source: 'rule' };
    }
    if (/观影|看电影/.test(utterance)) {
      await control('light_living_01', { state: 'on', value: 18 });
      await control('curtain_living_01', { state: 'closed', value: 0 });
      await control('ac_living_01', { state: 'on', value: 25 });
      return { speech: '观影模式已开启，灯光调暗了。', emotion: 'happy', source: 'rule' };
    }
    if (/离家|出门/.test(utterance)) {
      await control('light_living_01', { state: 'off' });
      await control('light_bed_01', { state: 'off' });
      await control('ac_living_01', { state: 'off' });
      await control('curtain_living_01', { state: 'closed', value: 0 });
      return { speech: '已关闭灯光、空调和窗帘。路上小心。', emotion: 'neutral', source: 'rule' };
    }

    if (/温度|几度|室温|湿度|空气/.test(utterance)) {
      const sensor = byId.get('sensor_living_01') ?? devices.find((device) => device.deviceType === 'sensor') ?? {};
      const temp = Number(sensor?.value ?? 24.6).toFixed(1);
      const humidity = sensor?.extra?.humidity ?? 52;
      const ac = byId.get('ac_living_01');
      const acPart = ac && isOn(ac) ? `空调设在 ${Math.round(ac.value)} 度。` : '空调现在是关着的。';
      return { speech: `客厅 ${temp} 度，湿度 ${humidity}%。${acPart}`, emotion: 'neutral', source: 'rule' };
    }

    const deviceId = this._findDeviceId(utterance);
    if (deviceId) {
      const device = byId.get(deviceId) ?? DEFAULT_CATALOG.find((item) => item.deviceId === deviceId);
      const turningOn = /打开|开启|开一下|亮|启动|开/.test(utterance) && !/关/.test(utterance);
      const turningOff = /关掉|关闭|关上|熄|关/.test(utterance);

      if (isHighRisk(device)) {
        const ok = await control(deviceId, { state: 'unlocked' }, { awaitRisk: true });
        if (ok) {
          return { speech: '门锁已经打开了。注意安全，记得关好。', emotion: 'worried', source: 'rule' };
        }
        return null;
      }

      if (device?.deviceType === 'ac' && /度|温度/.test(utterance)) {
        const degree = Number((utterance.match(/(\d{2})/) ?? [])[1]);
        if (degree >= 16 && degree <= 30) {
          await control(deviceId, { state: 'on', value: degree });
          return { speech: `空调调到 ${degree} 度了。`, emotion: 'happy', source: 'rule' };
        }
      }

      if (turningOn) {
        const value = device?.value || (device?.deviceType === 'curtain' ? 60 : undefined);
        await control(deviceId, { state: 'on', ...(value ? { value } : {}) });
        return { speech: `已打开${deviceLabel(device)}。`, emotion: 'happy', source: 'rule' };
      }
      if (turningOff) {
        await control(deviceId, { state: 'off' });
        return { speech: `已关闭${deviceLabel(device)}。`, emotion: 'neutral', source: 'rule' };
      }
      return {
        speech: `${deviceLabel(device)}现在是${isOn(device) ? '开着的' : '关着的'}。`,
        emotion: 'neutral',
        source: 'rule',
      };
    }

    if (/你好|在吗|你是谁|名字/.test(utterance)) {
      return { speech: '我是幽灵，你的管家。灯、空调、窗帘，都可以交给我。', emotion: 'happy', source: 'rule' };
    }
    if (/笑话|无聊/.test(utterance)) {
      return {
        speech: '从前有个智能音箱，它最怕停电。因为一停电，它就失去了存在感。',
        emotion: 'happy',
        source: 'rule',
      };
    }
    if (/谢谢|辛苦/.test(utterance)) {
      return { speech: '不用谢，这是我该做的。', emotion: 'happy', source: 'rule' };
    }
    return {
      speech: '我在。你可以直接说「打开客厅灯」，或者试试「晚安」。',
      emotion: 'neutral',
      source: 'rule',
    };
  }

  async _ruleControl(ctx, device, deviceId, cmd, options = {}) {
    const startedAt = Date.now();
    try {
      const accepted = await ctx.control?.(deviceId, cmd, options);
      this.store.addAudit({
        tool: 'rule.control_device',
        args: { deviceId, cmd, riskLevel: isHighRisk(device) ? 'high' : 'low' },
        result: { accepted: accepted !== false },
        source: 'rule',
        durationMs: Date.now() - startedAt,
      });
      return accepted !== false;
    } catch (error) {
      this.store.addAudit({
        tool: 'rule.control_device',
        args: { deviceId, cmd },
        result: { ok: false, error: error.message },
        source: 'rule',
        durationMs: Date.now() - startedAt,
      });
      return false;
    }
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

    const devices = this._devices(ctx);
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

  /* ------------------------------ 设备解析 ------------------------------ */

  _devices(ctx) {
    let list = [];
    try {
      list = ctx.listDevices?.() ?? [];
    } catch {
      list = [];
    }
    if (!Array.isArray(list) || !list.length) list = DEFAULT_CATALOG;
    return list.map((device) => {
      const fallback = DEFAULT_CATALOG.find((item) => item.deviceId === device.deviceId) ?? {};
      return {
        ...fallback,
        ...device,
        extra: {
          name: device.extra?.name ?? device.name ?? fallback.name ?? device.deviceId,
          riskLevel: device.extra?.riskLevel ?? (String(device.deviceId).includes('lock') ? 'high' : 'low'),
          ...(device.extra ?? {}),
        },
      };
    });
  }

  _findDeviceId(text) {
    for (const [deviceId, aliases] of NAME_ALIASES) {
      if (aliases.some((alias) => text.includes(alias))) return deviceId;
    }
    return null;
  }

  _resolveDevice(devices, key) {
    const query = String(key ?? '').trim();
    if (!query) return null;
    return (
      devices.find((device) => device.deviceId === query) ??
      devices.find((device) => deviceLabel(device) === query) ??
      devices.find((device) => deviceLabel(device).includes(query) || query.includes(deviceLabel(device))) ??
      devices.find((device) => String(ROOM_CN[device.room] ?? device.room ?? '') === query) ??
      null
    );
  }
}

export { DEFAULT_CATALOG, TOOL_DEFINITIONS, MAX_TOOL_CALLS, TOOL_TIMEOUT_MS };
export default Agent;
