/**
 * 运行日志：环形缓冲 + 过滤 + 脱敏诊断包。
 *
 * 只负责内存中的日志，不碰 DOM、不写磁盘；UI 通过 subscribe 取增量。
 * 诊断包导出前必须脱敏：令牌、API key、密码一律替换成掩码。
 */
export const LOG_CAPACITY = 300;
export const LOG_LEVELS = ['debug', 'info', 'warn', 'error'];

const SENSITIVE_KEY = /token|key|secret|password|passwd|authorization/i;

/** 文本脱敏：URL 令牌、Bearer、常见 key 前缀。 */
export function redactText(text) {
  return String(text ?? '')
    .replace(/(\btoken=)[^&\s]+/gi, '$1••••')
    .replace(/(bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, '$1••••')
    .replace(/\bsk-[A-Za-z0-9_-]{6,}/g, 'sk-••••')
    .replace(/("(?:token|api_?key|secret|password)"\s*:\s*")[^"]*(")/gi, '$1••••$2');
}

/** 结构化脱敏：敏感字段值替换为掩码，其余递归保留。 */
export function redactValue(value, depth = 0) {
  if (depth > 4) return '[深层对象]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactText(value);
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => redactValue(item, depth + 1));
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] = SENSITIVE_KEY.test(key) ? '••••' : redactValue(item, depth + 1);
  }
  return out;
}

/** 单条日志转成一行文本（诊断包 / 复制用）。 */
export function formatEntry(entry) {
  const time = new Date(entry.ts).toISOString();
  const level = String(entry.level ?? 'info').toUpperCase();
  const scope = entry.scope ? `[${entry.scope}]` : '';
  const message = redactText(entry.message);
  const data = entry.data === undefined ? '' : ` ${JSON.stringify(redactValue(entry.data))}`;
  return `${time} ${level} ${scope} ${message}${data}`.replace(/\s+/g, ' ').trim();
}

/** 诊断包：版本信息 + 最近日志（默认 200 条）。 */
export function buildDiagnostics({ entries = [], appVersion = '未知', connection = '未知', settingsVersion = null, limit = 200 } = {}) {
  const header = [
    '幽灵 AI 管家 · 诊断包',
    `生成时间：${new Date().toISOString()}`,
    `应用版本：${appVersion}`,
    `连接状态：${connection}`,
    ...(settingsVersion === null ? [] : [`设置版本：${settingsVersion}`]),
    `日志条数：${Math.min(entries.length, limit)}`,
    '----------------------------------------',
  ];
  const lines = entries.slice(-limit).map(formatEntry);
  return [...header, ...lines].join('\n');
}

export function createLogBuffer({ capacity = LOG_CAPACITY, now = () => Date.now(), source = 'app' } = {}) {
  const entries = [];
  const listeners = new Set();
  let seq = 0;

  const emit = () => {
    for (const listener of listeners) {
      try {
        listener(entries);
      } catch (error) {
        console.warn('[log] 监听器失败', error?.message ?? error);
      }
    }
  };

  function push(level, scope, message, data) {
    const normalized = LOG_LEVELS.includes(level) ? level : 'info';
    const text = String(message ?? '').trim();
    if (!text) return null;
    const entry = { seq: ++seq, ts: now(), level: normalized, scope: String(scope ?? source), message: text, data };
    entries.push(entry);
    while (entries.length > capacity) entries.shift();
    emit();
    return entry;
  }

  const api = {
    /** 兼容 console 风格：logs.info('ws', '已连接', { clients: 1 }) */
    debug: (scope, message, data) => push('debug', scope, message, data),
    info: (scope, message, data) => push('info', scope, message, data),
    warn: (scope, message, data) => push('warn', scope, message, data),
    error: (scope, message, data) => push('error', scope, message, data),
    push,
    list({ level = 'all', scope = 'all', query = '', limit = 200 } = {}) {
      const needle = String(query ?? '').trim().toLowerCase();
      return entries
        .filter((entry) => level === 'all' || entry.level === level)
        .filter((entry) => scope === 'all' || entry.scope === scope)
        .filter((entry) => !needle || `${entry.message} ${JSON.stringify(entry.data ?? '')}`.toLowerCase().includes(needle))
        .slice(-limit);
    },
    scopes() {
      return [...new Set(entries.map((entry) => entry.scope))].sort();
    },
    get size() {
      return entries.length;
    },
    get capacity() {
      return capacity;
    },
    all() {
      return entries.slice();
    },
    clear() {
      entries.length = 0;
      emit();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return api;
}
