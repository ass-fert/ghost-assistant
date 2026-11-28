/** 工具定义与执行：单工具 5s 超时、结果写审计。 */
import {
  ROOM_CN,
  clampNumber,
  deviceLabel,
  isHighRisk,
  listDevices,
  resolveDevice,
} from '../devices/index.mjs';

export const MAX_TOOL_CALLS = 5;
export const TOOL_TIMEOUT_MS = 5000;

export const TOOL_DEFINITIONS = [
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

export function withTimeout(promise, ms, label) {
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

function parseArgs(raw) {
  if (raw === null || raw === undefined || raw === '') return {};
  if (typeof raw === 'object') return raw;
  try {
    const parsed = JSON.parse(String(raw));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    throw new Error('工具参数不是合法 JSON');
  }
}

export async function executeTool(agent, call, ctx) {
  const name = call?.function?.name ?? 'unknown';
  const startedAt = Date.now();
  let args = {};
  let result;
  try {
    args = parseArgs(call?.function?.arguments);
    result = await withTimeout(dispatchTool(agent, name, args, ctx), TOOL_TIMEOUT_MS, `工具 ${name}`);
    if (!result || typeof result !== 'object') result = { ok: true, data: result };
  } catch (error) {
    result = { ok: false, error: error.message };
  }
  const durationMs = Date.now() - startedAt;
  try {
    agent.store.addAudit({
      tool: name,
      args,
      result,
      source: 'agent',
      durationMs,
    });
  } catch (error) {
    agent.logger?.warn?.(`[agent] 审计写入失败：${error.message}`);
  }
  return result;
}

export async function dispatchTool(agent, name, args, ctx) {
  switch (name) {
    case 'control_device':
      return toolControlDevice(agent, args, ctx);
    case 'query_device':
      return toolQueryDevice(agent, args, ctx);
    case 'query_sensor_history':
      return toolSensorHistory(agent, args, ctx);
    case 'set_live2d':
      return toolSetLive2d(args, ctx);
    case 'plugin_tool':
      return toolPlugin(args, ctx);
    default:
      return { ok: false, error: `未知工具：${name}` };
  }
}

async function toolControlDevice(agent, args, ctx) {
  const devices = listDevices(ctx);
  const device = resolveDevice(devices, args.deviceId ?? args.device);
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
    agent.store.addAudit({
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

function toolQueryDevice(agent, args, ctx) {
  const devices = listDevices(ctx);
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

async function toolSensorHistory(agent, args, ctx) {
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
        fallback: syntheticSensor(ctx, params),
      };
    }
  }
  return { ok: true, ...syntheticSensor(ctx, params) };
}

function syntheticSensor(ctx, params) {
  const devices = listDevices(ctx);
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

function toolSetLive2d(args, ctx) {
  const motions = new Set(['idle', 'nod', 'tilt', 'surprise', 'wave']);
  const motionId = motions.has(String(args.motionId)) ? String(args.motionId) : 'idle';
  ctx.send?.({ type: 'live2d_motion', motionId });
  if (args.emotion) ctx.send?.({ type: 'live2d_param', key: 'emotion', value: String(args.emotion) });
  return { ok: true, motionId };
}

async function toolPlugin(args, ctx) {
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
