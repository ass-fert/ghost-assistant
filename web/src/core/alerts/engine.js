/**
 * 告警引擎：规则状态机、持续判定、冷却、文案与事件输出。
 * 表达式解析见 ./alerts/parser.js。
 */
import { parseRule, FIELD_LABELS, readField } from './parser.js';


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
