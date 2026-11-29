/**
 * 技能命中指标：命中次数、LLM 调用次数、LLM 跳过率。
 *
 * 「省 token」如果只是感觉就无法验收，所以这里把三个数字落进 store 并打日志：
 *   命中数（skill）/ LLM 调用（llm + astrbot）/ 跳过率 = 命中 / (命中 + LLM 调用)。
 * 规则兜底（rule）不计入分母：它本来就不是模型调用。
 */

export const SKILL_METRICS_KEY = 'agent.skills.metrics';

const REPLY_SOURCES = ['skill', 'llm', 'astrbot', 'rule'];

function empty() {
  return { hits: {}, totalHits: 0, replies: { skill: 0, llm: 0, astrbot: 0, rule: 0 }, since: 0, lastHitAt: 0 };
}

function count(value) {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? Math.floor(num) : 0;
}

export function normalizeMetrics(raw) {
  const base = empty();
  if (!raw || typeof raw !== 'object') return base;
  const hits = {};
  for (const [key, value] of Object.entries(raw.hits ?? {})) {
    // 归零的条目没有信息量（负数也会被 count 归零），直接丢掉。
    if (typeof key === 'string' && key && count(value) > 0) hits[key] = count(value);
  }
  return {
    hits,
    totalHits: count(raw.totalHits),
    replies: {
      skill: count(raw.replies?.skill),
      llm: count(raw.replies?.llm),
      astrbot: count(raw.replies?.astrbot),
      rule: count(raw.replies?.rule),
    },
    since: count(raw.since),
    lastHitAt: count(raw.lastHitAt),
  };
}

export function summarizeMetrics(raw) {
  const state = normalizeMetrics(raw);
  const llmCalls = state.replies.llm + state.replies.astrbot;
  const denominator = state.totalHits + llmCalls;
  const skipRate = denominator > 0 ? Number((state.totalHits / denominator).toFixed(3)) : 0;
  return {
    totalHits: state.totalHits,
    hits: { ...state.hits },
    replies: { ...state.replies },
    llmCalls,
    skipRate,
    since: state.since,
    lastHitAt: state.lastHitAt,
  };
}

/**
 * @param {object} options
 * @param {object} [options.store] 需要 getConfig/setConfig
 * @param {Console|object} [options.logger]
 */
export function createSkillMetrics({ store = null, logger = console } = {}) {
  let state = normalizeMetrics(store?.getConfig?.(SKILL_METRICS_KEY, null));
  if (!state.since) state.since = Date.now();

  function persist() {
    try {
      store?.setConfig?.(SKILL_METRICS_KEY, state);
    } catch {
      /* 指标不是关键路径，写失败不影响对话 */
    }
  }

  function hit(skillId) {
    const id = String(skillId ?? '').trim() || 'unknown';
    state.hits[id] = count(state.hits[id]) + 1;
    state.totalHits += 1;
    state.lastHitAt = Date.now();
    persist();
    const summary = summarizeMetrics(state);
    logger?.log?.(`[skills] 命中 ${id}（累计 ${summary.totalHits} 次；LLM 调用 ${summary.llmCalls} 次；跳过率 ${Math.round(summary.skipRate * 100)}%）`);
    return summary;
  }

  function reply(source) {
    const key = REPLY_SOURCES.includes(source) ? source : 'rule';
    state.replies[key] = count(state.replies[key]) + 1;
    persist();
    return state;
  }

  return {
    hit,
    reply,
    snapshot: () => summarizeMetrics(state),
    reset() {
      state = { ...empty(), since: Date.now() };
      persist();
      return summarizeMetrics(state);
    },
  };
}

export default createSkillMetrics;
