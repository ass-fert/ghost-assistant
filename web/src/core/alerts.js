/**
 * 告警引擎（对应 :alerts 模块）。
 *
 * 规则结构 {id,name,expr,forSeconds,severity,cooldownSeconds,enabled}
 * DSL 示例：
 *   light_living_01.value > 80
 *   sensor_living_01.value >= 27 && ac_living_01.state == "on"
 * 支持 > < >= <= == !=、&& || !、括号、数字 / 字符串 / true / false 字面量；
 * `for 120s` 作为后缀由 parseRule 解析，不进表达式。
 *
 * 语义：条件首次为真记录 since，持续 ≥ forSeconds 才触发一次；
 * 冷却期内不重复；条件恢复后重置计时。全程不用 eval，非法表达式抛中文 Error。
 */

const SEVERITIES = ['info', 'warn', 'critical'];
const HOUR_SECONDS = 3600;

/** 字段中文名，用于告警文案。 */
const FIELD_LABELS = {
  state: '状态',
  value: '数值',
  online: '在线状态',
  temp: '温度',
  temperature: '温度',
  humidity: '湿度',
  brightness: '亮度',
  power: '电源',
  level: '档位',
};

/** 字符串状态里视为「假」的取值，与 home.js 的 isOn 语义保持一致。 */
const FALSY_STATES = new Set(['off', 'false', 'closed', 'locked', 'idle', 'no', '0', '关', '关闭', '已关闭']);

/* ------------------------------------------------------------------ */
/* 词法                                                                */
/* ------------------------------------------------------------------ */

const PUNCTUATION = ['>=', '<=', '==', '!=', '&&', '||', '>', '<', '!', '(', ')', '.', '='];

function syntaxError(source, position, message) {
  const error = new Error(`表达式错误：${message}（第 ${position + 1} 个字符）— ${source}`);
  error.name = 'ExpressionError';
  error.position = position;
  error.source = source;
  return error;
}

function tokenize(source) {
  const tokens = [];
  let index = 0;

  while (index < source.length) {
    const char = source[index];

    if (/\s/.test(char)) {
      index += 1;
      continue;
    }

    const start = index;

    // 字符串字面量：支持单双引号与常见转义
    if (char === '"' || char === "'") {
      const quote = char;
      index += 1;
      let value = '';
      let closed = false;
      while (index < source.length) {
        const current = source[index];
        if (current === '\\') {
          const next = source[index + 1];
          const escapes = { n: '\n', t: '\t', r: '\r', '\\': '\\', '"': '"', "'": "'" };
          value += escapes[next] ?? next ?? '';
          index += 2;
          continue;
        }
        if (current === quote) {
          closed = true;
          index += 1;
          break;
        }
        value += current;
        index += 1;
      }
      if (!closed) throw syntaxError(source, start, '字符串缺少结束引号');
      tokens.push({ type: 'string', value, pos: start });
      continue;
    }

    // 数字：整数或小数
    if (/[0-9]/.test(char)) {
      const match = /^[0-9]+(?:\.[0-9]+)?/.exec(source.slice(index));
      tokens.push({ type: 'number', value: Number(match[0]), pos: start });
      index += match[0].length;
      continue;
    }

    // 标识符：设备 id / 字段名，允许下划线与中文
    if (/[A-Za-z_$\u4e00-\u9fa5]/.test(char)) {
      const match = /^[A-Za-z0-9_$\u4e00-\u9fa5]+/.exec(source.slice(index));
      tokens.push({ type: 'ident', value: match[0], pos: start });
      index += match[0].length;
      continue;
    }

    const punct = PUNCTUATION.find((item) => source.startsWith(item, index));
    if (punct) {
      tokens.push({ type: 'punct', value: punct, pos: start });
      index += punct.length;
      continue;
    }

    throw syntaxError(source, start, `无法识别的字符 “${char}”`);
  }

  tokens.push({ type: 'eof', value: null, pos: source.length });
  return tokens;
}

/* ------------------------------------------------------------------ */
/* 语法（递归下降，优先级：|| < && < 比较 < ! < 括号/字面量/引用）      */
/* ------------------------------------------------------------------ */

const COMPARE_OPS = new Set(['>', '<', '>=', '<=', '==', '!=', '=']);
/** 交换两侧时把比较方向翻过来，保证「字段 运算符 阈值」的语义。 */
const FLIP_OPS = { '>': '<', '<': '>', '>=': '<=', '<=': '>=', '==': '==', '!=': '!=' };

class Parser {
  constructor(source) {
    this.source = source;
    this.tokens = tokenize(source);
    this.index = 0;
    this.comparisons = [];
  }

  peek(offset = 0) {
    return this.tokens[Math.min(this.index + offset, this.tokens.length - 1)];
  }

  next() {
    const token = this.tokens[this.index];
    this.index += 1;
    return token;
  }

  matchPunct(value) {
    const token = this.peek();
    if (token.type === 'punct' && token.value === value) {
      this.index += 1;
      return true;
    }
    return false;
  }

  expectPunct(value) {
    if (!this.matchPunct(value)) throw syntaxError(this.source, this.peek().pos, `缺少 “${value}”`);
  }

  parse() {
    if (this.peek().type === 'eof') throw syntaxError(this.source, 0, '表达式为空');
    const node = this.parseOr();
    const trailing = this.peek();
    if (trailing.type !== 'eof') {
      throw syntaxError(this.source, trailing.pos, `多余的内容 “${String(trailing.value)}”`);
    }
    return node;
  }

  parseOr() {
    let left = this.parseAnd();
    while (this.matchPunct('||')) left = { type: 'logical', op: '||', left, right: this.parseAnd() };
    return left;
  }

  parseAnd() {
    let left = this.parseComparison();
    while (this.matchPunct('&&')) left = { type: 'logical', op: '&&', left, right: this.parseComparison() };
    return left;
  }

  parseComparison() {
    const left = this.parseUnary();
    const token = this.peek();
    if (token.type !== 'punct' || !COMPARE_OPS.has(token.value)) return left;
    if (token.value === '=') throw syntaxError(this.source, token.pos, '比较请使用 “==” 而不是 “=”');
    this.index += 1;
    const right = this.parseUnary();
    const node = { type: 'compare', op: token.value, left, right, pos: token.pos };
    this.#collectComparison(node);
    return node;
  }

  parseUnary() {
    if (this.matchPunct('!')) return { type: 'not', operand: this.parseUnary() };
    return this.parsePrimary();
  }

  parsePrimary() {
    const token = this.peek();
    if (token.type === 'punct' && token.value === '(') {
      this.index += 1;
      const node = this.parseOr();
      this.expectPunct(')');
      return node;
    }
    if (token.type === 'number' || token.type === 'string') {
      this.index += 1;
      return { type: 'literal', value: token.value, pos: token.pos };
    }
    if (token.type === 'ident') return this.parseReference();
    if (token.type === 'eof') throw syntaxError(this.source, token.pos, '表达式意外结束');
    throw syntaxError(this.source, token.pos, `无法解析 “${String(token.value)}”`);
  }

  parseReference() {
    const token = this.next();
    if (token.value === 'true') return { type: 'literal', value: true, pos: token.pos };
    if (token.value === 'false') return { type: 'literal', value: false, pos: token.pos };
    if (token.value === 'null') return { type: 'literal', value: null, pos: token.pos };

    const path = [token.value];
    while (this.matchPunct('.')) {
      const fieldToken = this.peek();
      if (fieldToken.type !== 'ident') throw syntaxError(this.source, fieldToken.pos, '“.” 后应为字段名');
      this.index += 1;
      path.push(fieldToken.value);
    }

    // 单段标识符按 `<deviceId>.state` 处理，双段为 `<deviceId>.<field>`
    if (path.length === 1) return { type: 'ref', deviceId: path[0], field: 'state', path, pos: token.pos };
    return { type: 'ref', deviceId: path[0], field: path[1], path, pos: token.pos };
  }

  /** 收集「字段 运算符 字面量」形式的比较，用于事件里的 deviceId / threshold。 */
  #collectComparison(node) {
    const refLeft = node.left?.type === 'ref' ? node.left : null;
    const refRight = node.right?.type === 'ref' ? node.right : null;
    const literalLeft = node.left?.type === 'literal' ? node.left : null;
    const literalRight = node.right?.type === 'literal' ? node.right : null;

    if (refLeft && literalRight) {
      this.comparisons.push({ deviceId: refLeft.deviceId, field: refLeft.field, op: node.op, value: literalRight.value });
    } else if (refRight && literalLeft) {
      this.comparisons.push({
        deviceId: refRight.deviceId,
        field: refRight.field,
        op: FLIP_OPS[node.op] ?? node.op,
        value: literalLeft.value,
      });
    }
  }
}

/* ------------------------------------------------------------------ */
/* 求值                                                                */
/* ------------------------------------------------------------------ */

function truthy(value) {
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (!normalized) return false;
    return !FALSY_STATES.has(normalized);
  }
  return Boolean(value);
}

function looseEqual(left, right) {
  if (left === null || left === undefined || right === null || right === undefined) return left === right;
  if (typeof right === 'boolean') return truthy(left) === right;
  if (typeof left === 'boolean') return truthy(right) === left;
  if (typeof left === 'number' || typeof right === 'number') {
    const a = Number(left);
    const b = Number(right);
    if (Number.isFinite(a) && Number.isFinite(b)) return a === b;
    return String(left) === String(right);
  }
  return String(left) === String(right);
}

function compareValues(left, op, right) {
  if (op === '==' || op === '!=') {
    const equal = looseEqual(left, right);
    return op === '==' ? equal : !equal;
  }
  const a = Number(left);
  const b = Number(right);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  if (op === '>') return a > b;
  if (op === '<') return a < b;
  if (op === '>=') return a >= b;
  if (op === '<=') return a <= b;
  return false;
}

function readField(device, field) {
  if (!device || typeof device !== 'object') return undefined;
  if (field in device) return device[field];
  if (device.extra && typeof device.extra === 'object' && field in device.extra) return device.extra[field];
  return undefined;
}

/**
 * ctx 支持四种形态，任一即可：
 * - 函数 (deviceId, field) => value
 * - 对象 { get(deviceId, field) }
 * - 对象 { getDevice(deviceId) } / { devices: Map }
 * - 普通映射 { [deviceId]: {state,value,...} }
 */
function resolveRef(ctx, deviceId, field) {
  if (!ctx) return undefined;
  try {
    if (typeof ctx === 'function') return ctx(deviceId, field);
    if (typeof ctx.get === 'function') {
      const value = ctx.get(deviceId, field);
      if (value !== undefined) return value;
    }
    if (typeof ctx.getDevice === 'function') {
      const device = ctx.getDevice(deviceId);
      if (device) return readField(device, field);
    }
    if (ctx.devices instanceof Map) {
      const device = ctx.devices.get(deviceId);
      if (device) return readField(device, field);
    }
    const device = ctx[deviceId];
    if (device && typeof device === 'object') return readField(device, field);
  } catch (error) {
    console.warn('[alerts] 读取设备字段失败：', deviceId, field, error);
  }
  return undefined;
}

function compileNode(node) {
  switch (node.type) {
    case 'literal': {
      const value = node.value;
      return () => value;
    }
    case 'ref': {
      const deviceId = node.deviceId;
      const field = node.field;
      return (ctx) => resolveRef(ctx, deviceId, field);
    }
    case 'not': {
      const operand = compileNode(node.operand);
      return (ctx) => !truthy(operand(ctx));
    }
    case 'logical': {
      const left = compileNode(node.left);
      const right = compileNode(node.right);
      return node.op === '&&'
        ? (ctx) => truthy(left(ctx)) && truthy(right(ctx))
        : (ctx) => truthy(left(ctx)) || truthy(right(ctx));
    }
    case 'compare': {
      const left = compileNode(node.left);
      const right = compileNode(node.right);
      const op = node.op;
      return (ctx) => compareValues(left(ctx), op, right(ctx));
    }
    default:
      throw new Error('表达式错误：无法编译的语法节点');
  }
}

/**
 * 解析表达式，返回 (ctx) => boolean。
 * 返回值上附带 ast / source / comparisons，便于引擎与设置页复用。
 */
export function parseExpression(expression) {
  if (typeof expression !== 'string') throw new Error('表达式错误：需要一个字符串');
  const source = expression.trim();
  if (!source) throw new Error('表达式错误：不能为空');
  const parser = new Parser(source);
  const ast = parser.parse();
  const evaluate = compileNode(ast);
  const test = (ctx) => truthy(evaluate(ctx));
  test.ast = ast;
  test.source = source;
  test.comparisons = parser.comparisons;
  return test;
}

/* ------------------------------------------------------------------ */
/* 规则                                                                */
/* ------------------------------------------------------------------ */

const UNIT_MS = {
  ms: 1,
  s: 1000, sec: 1000, secs: 1000, second: 1000, seconds: 1000,
  m: 60000, min: 60000, mins: 60000, minute: 60000, minutes: 60000,
  h: 3600000, hr: 3600000, hour: 3600000, hours: 3600000,
};

const FOR_SUFFIX = /\s+for\s+([0-9]+(?:\.[0-9]+)?)\s*(ms|s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hour|hours)?\s*$/i;

/** 解析时长（秒）：120s / 2m / 1h / 纯数字按秒。 */
export function parseDuration(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, value);
  const text = String(value ?? '').trim();
  const match = /^([0-9]+(?:\.[0-9]+)?)\s*(ms|s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hour|hours)?$/i.exec(text);
  if (!match) throw new Error(`时间格式错误：“${value}”，示例 120s / 2m / 1h`);
  const unit = (match[2] ?? 's').toLowerCase();
  return (Number(match[1]) * UNIT_MS[unit]) / 1000;
}

/** 没写 id 的规则在同一对象上复用同一个生成的 id，避免状态每次刷新被清空。 */
const generatedIds = new WeakMap();

function ruleIdOf(rule) {
  if (rule.id !== undefined && rule.id !== null && String(rule.id).trim()) return String(rule.id);
  if (generatedIds.has(rule)) return generatedIds.get(rule);
  const id = `rule_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  generatedIds.set(rule, id);
  return id;
}

/**
 * 归一化一条规则：拆 for 后缀、编译表达式、收敛默认值。
 * 表达式非法时抛 Error（中文信息），带上规则名方便定位。
 */
export function parseRule(rule) {
  if (!rule || typeof rule !== 'object') throw new Error('规则解析失败：规则必须是对象');
  const id = ruleIdOf(rule);
  const label = rule.name ? `${rule.name}` : id;
  const rawExpr = typeof rule.expr === 'string' ? rule.expr.trim() : '';
  if (!rawExpr) throw new Error(`规则解析失败（${label}）：缺少 expr 表达式`);

  let expr = rawExpr;
  let suffixSeconds = null;
  const suffix = FOR_SUFFIX.exec(expr);
  if (suffix) {
    try {
      suffixSeconds = parseDuration(`${suffix[1]}${suffix[2] ?? 's'}`);
    } catch (error) {
      throw new Error(`规则解析失败（${label}）：${error.message}`);
    }
    expr = expr.slice(0, suffix.index).trim();
  }

  let test;
  try {
    test = parseExpression(expr);
  } catch (error) {
    throw new Error(`规则解析失败（${label}）：${error.message}`);
  }

  const hasFor = rule.forSeconds !== undefined && rule.forSeconds !== null && rule.forSeconds !== '';
  const hasCooldown = rule.cooldownSeconds !== undefined && rule.cooldownSeconds !== null && rule.cooldownSeconds !== '';

  let forSeconds;
  let cooldownSeconds;
  try {
    forSeconds = hasFor ? parseDuration(rule.forSeconds) : (suffixSeconds ?? 0);
    cooldownSeconds = hasCooldown ? parseDuration(rule.cooldownSeconds) : 0;
  } catch (error) {
    throw new Error(`规则解析失败（${label}）：${error.message}`);
  }

  const comparisons = test.comparisons ?? [];
  return {
    id,
    name: String(rule.name ?? expr).trim() || expr,
    expr,
    forSeconds,
    cooldownSeconds,
    severity: SEVERITIES.includes(rule.severity) ? rule.severity : 'warn',
    enabled: rule.enabled !== false,
    test,
    comparisons,
    devices: [...new Set(comparisons.map((item) => item.deviceId).filter(Boolean))],
  };
}

function createState(expr) {
  return {
    expr,
    since: null,
    fired: false,
    lastFiredAt: 0,
    deviceId: null,
    field: null,
    value: undefined,
    threshold: undefined,
  };
}

function formatValue(value) {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'number') return Number.isFinite(value) ? String(Math.round(value * 100) / 100) : '—';
  if (typeof value === 'boolean') return value ? '开' : '关';
  return String(value);
}

function safeDevice(getDevice, deviceId) {
  try {
    return getDevice?.(deviceId) ?? null;
  } catch (error) {
    console.warn('[alerts] getDevice 失败：', deviceId, error);
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* 引擎                                                                */
/* ------------------------------------------------------------------ */

export class AlertEngine {
  constructor({ getDevice, getHistory, onAlert } = {}) {
    this.getDevice = typeof getDevice === 'function' ? getDevice : () => null;
    this.getHistory = typeof getHistory === 'function' ? getHistory : null;
    this.onAlert = typeof onAlert === 'function' ? onAlert : () => ({});

    this.rules = [];
    this.states = new Map();
    /** 最近一次 ingest 的字段值，按 `deviceId|field` 存，供无实体的传感器规则使用。 */
    this.latest = new Map();
  }

  /**
   * 装载规则。默认宽松模式：单条规则写错只跳过并 warn；
   * strict:true 时直接抛错，供设置页做即时校验。
   */
  setRules(rules, { strict = false } = {}) {
    const list = Array.isArray(rules) ? rules : [];
    const nextRules = [];
    const nextStates = new Map();

    for (const rule of list) {
      let parsed;
      try {
        parsed = parseRule(rule);
      } catch (error) {
        if (strict) throw error;
        console.warn('[alerts] 规则已跳过：', error?.message ?? error);
        continue;
      }
      const previous = this.states.get(parsed.id);
      // 表达式没变就沿用计时状态，避免刷新规则时把 for 计时清零
      const state = previous && previous.expr === parsed.expr ? previous : createState(parsed.expr);
      nextStates.set(parsed.id, state);
      nextRules.push(parsed);
    }

    this.rules = nextRules;
    this.states = nextStates;
    return this.rules.length;
  }

  /** 实测值入口：设备 / 传感器上报时调用，返回本次触发的事件数组。 */
  ingest(deviceId, field, value, ts) {
    if (!deviceId || !field) return [];
    const at = Number.isFinite(Number(ts)) ? Number(ts) : Date.now();
    this.latest.set(`${deviceId}|${field}`, value);

    const fired = [];
    for (const rule of this.rules) {
      if (!rule.enabled) continue;
      if (!this.#touches(rule, deviceId)) continue;
      const event = this.#apply(rule, at, { deviceId, field, value });
      if (event) fired.push(event);
    }
    return fired;
  }

  /** 心跳入口：上层每 5 秒调一次，用来推进 for 计时。 */
  tick(now) {
    const at = Number.isFinite(Number(now)) ? Number(now) : Date.now();
    const fired = [];
    for (const rule of this.rules) {
      if (!rule.enabled) continue;
      const event = this.#apply(rule, at, null);
      if (event) fired.push(event);
    }
    return fired;
  }

  /** 当前处于「条件成立」状态的规则。 */
  active() {
    const now = Date.now();
    const result = [];
    for (const rule of this.rules) {
      const state = this.states.get(rule.id);
      if (!state || state.since === null) continue;
      result.push({
        ruleId: rule.id,
        name: rule.name,
        severity: rule.severity,
        since: state.since,
        elapsedSeconds: Math.max(0, Math.round((now - state.since) / 1000)),
        deviceId: state.deviceId,
        field: state.field,
        value: state.value,
        threshold: state.threshold,
        fired: state.fired,
      });
    }
    return result;
  }

  /**
   * 可选预热：用 getHistory 回放最近一段历史，把 since 回填到「条件已经持续这么久」。
   * 只回填计时，不发事件；复合条件按各比较项分别回放，属于近似处理。
   */
  async prime({ now = Date.now(), windowSeconds } = {}) {
    if (!this.getHistory) return 0;
    let primed = 0;

    for (const rule of this.rules) {
      if (!rule.enabled) continue;
      const refs = (rule.comparisons ?? []).filter((item) => item.deviceId && !safeDevice(this.getDevice, item.deviceId));
      if (!refs.length) continue;

      const span = Math.max(rule.forSeconds, Number(windowSeconds) || 0, 60) * 1000;
      for (const ref of refs) {
        let history = [];
        try {
          history = await this.getHistory({ deviceId: ref.deviceId, field: ref.field, from: now - span, to: now });
        } catch (error) {
          console.warn('[alerts] 读取历史失败，跳过预热：', ref.deviceId, ref.field, error);
          continue;
        }
        const rows = Array.isArray(history) ? [...history] : [];
        rows.sort((a, b) => Number(a?.ts ?? 0) - Number(b?.ts ?? 0));
        for (const row of rows) {
          const ts = Number(row?.ts);
          const value = row?.value ?? row?.avg;
          if (!Number.isFinite(ts) || value === undefined) continue;
          this.latest.set(`${ref.deviceId}|${ref.field}`, value);
          this.#apply(rule, ts, { deviceId: ref.deviceId, field: ref.field, value }, { emit: false });
        }
      }
      this.#apply(rule, now, null, { emit: false });
      primed += 1;
    }
    return primed;
  }

  #touches(rule, deviceId) {
    if (!rule.devices.length) return true;
    return rule.devices.includes(deviceId);
  }

  /**
   * 字段解析优先级：最近一次 ingest 的实测值 > 设备实体字段 > 设备 extra。
   * ingest 是「刚测到的值」，比设备快照更新；没上报过的字段（如 state）才回落实体。
   */
  #resolver() {
    return (deviceId, field) => {
      if (deviceId === null || deviceId === undefined) return undefined;
      const key = `${deviceId}|${field}`;
      if (this.latest.has(key)) return this.latest.get(key);
      const device = safeDevice(this.getDevice, deviceId);
      if (device && Object.prototype.hasOwnProperty.call(device, field)) return device[field];
      if (device) return readField(device, field);
      return undefined;
    };
  }

  /** 选出本次触发对应的设备 / 字段 / 阈值。 */
  #triggerOf(rule, hint) {
    const comparisons = rule.comparisons ?? [];
    if (!comparisons.length) {
      if (!hint) return {};
      return { deviceId: hint.deviceId, field: hint.field, value: hint.value, threshold: undefined };
    }

    const matched = hint
      ? comparisons.find((item) => item.deviceId === hint.deviceId && item.field === hint.field)
        ?? comparisons.find((item) => item.deviceId === hint.deviceId)
      : null;
    const primary = matched ?? comparisons[0];
    const sameAsHint = hint && hint.deviceId === primary.deviceId && hint.field === primary.field;
    return {
      deviceId: primary.deviceId,
      field: primary.field,
      value: sameAsHint ? hint.value : this.#resolver()(primary.deviceId, primary.field),
      threshold: primary.value,
    };
  }

  #describe(rule, state) {
    const device = state.deviceId ? safeDevice(this.getDevice, state.deviceId) : null;
    const name = device?.extra?.name ?? device?.name ?? state.deviceId ?? '设备';
    const label = FIELD_LABELS[state.field] ?? state.field ?? '条件';
    const threshold = state.threshold === undefined || state.threshold === null
      ? ''
      : `（阈值 ${formatValue(state.threshold)}）`;
    return `${name} ${label} ${formatValue(state.value)}${threshold} · ${rule.name}`;
  }

  #apply(rule, now, hint, { emit = true } = {}) {
    const state = this.states.get(rule.id);
    if (!state) return null;

    let hit = false;
    try {
      hit = Boolean(rule.test(this.#resolver()));
    } catch (error) {
      console.warn('[alerts] 规则求值失败：', rule.name, error);
      return null;
    }

    // 条件恢复：清空计时，下次成立重新开始
    if (!hit) {
      state.since = null;
      state.fired = false;
      state.deviceId = null;
      state.field = null;
      state.value = undefined;
      state.threshold = undefined;
      return null;
    }

    const trigger = this.#triggerOf(rule, hint);
    if (state.since === null || now < state.since) {
      state.since = now;
      state.fired = false;
      state.deviceId = trigger.deviceId ?? null;
      state.field = trigger.field ?? null;
      state.value = trigger.value;
      state.threshold = trigger.threshold;
    } else {
      if (trigger.deviceId) {
        state.deviceId = trigger.deviceId;
        state.field = trigger.field;
        state.value = trigger.value;
      }
      if (trigger.threshold !== undefined) state.threshold = trigger.threshold;
    }

    if (state.fired) return null;
    if (now - state.since < rule.forSeconds * 1000) return null;
    if (rule.cooldownSeconds > 0 && state.lastFiredAt > 0
      && now - state.lastFiredAt < rule.cooldownSeconds * 1000) {
      return null; // 冷却期内不重复；条件恢复后重新计时再判
    }

    state.fired = true;
    state.lastFiredAt = now;
    if (!emit) return null;

    const event = {
      ruleId: rule.id,
      name: rule.name,
      deviceId: state.deviceId,
      field: state.field,
      value: state.value,
      threshold: state.threshold,
      severity: rule.severity,
      msg: this.#describe(rule, state),
      ts: now,
    };

    try {
      this.onAlert(event);
    } catch (error) {
      console.error('[alerts] onAlert 回调失败：', error);
    }
    return event;
  }
}
