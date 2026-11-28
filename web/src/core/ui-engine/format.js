export const SVG_NS = 'http://www.w3.org/2000/svg';
export const DEFAULT_COLOR = '#7a5af8';
/** update() 最小间隔：100ms，即最多 10 次/秒。 */
export const UPDATE_INTERVAL_MS = 100;
/** history:// 查询结果缓存时长，避免图表每次 update 都打一次查询。 */
export const HISTORY_TTL_MS = 15000;

export const HISTORY_AGG_LABELS = { raw: '原始', avg: '平均', max: '最大', min: '最小' };

/* ------------------------------------------------------------------ */
/* DOM 小工具                                                          */
/* ------------------------------------------------------------------ */

export function make(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

export function makeSvg(tag, attributes) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attributes ?? {})) node.setAttribute(key, String(value));
  return node;
}

export function pad2(value) {
  return String(value).padStart(2, '0');
}

/* ------------------------------------------------------------------ */
/* 值格式化与判断                                                      */
/* ------------------------------------------------------------------ */

export function formatValue(value) {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'number') return Number.isFinite(value) ? String(Math.round(value * 100) / 100) : '—';
  if (typeof value === 'boolean') return value ? '开' : '关';
  return String(value);
}

export function formatCell(key, value) {
  if (value === undefined || value === null || value === '') return '—';
  if (typeof value === 'object') return '—';
  const lower = String(key).toLowerCase();
  if (['ts', 'time', 'timestamp', 'hour'].includes(lower) && typeof value === 'number' && value > 1e11) {
    const date = new Date(value);
    return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  }
  return formatValue(value);
}

/** 状态类字段（on / off / open / locked...）的布尔化。 */
export function isOnLike(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value > 0;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    return !['', 'off', 'false', 'closed', 'locked', 'idle', '0', 'no', '关', '关闭'].includes(normalized);
  }
  return Boolean(value);
}

export function normalizeColor(value, fallback = DEFAULT_COLOR) {
  const text = String(value ?? '').trim();
  if (/^#[0-9a-f]{6}$/i.test(text)) return text.toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(text)) {
    return `#${text[1]}${text[1]}${text[2]}${text[2]}${text[3]}${text[3]}`.toLowerCase();
  }
  return fallback;
}

export function normalizeColumns(columns) {
  if (!Array.isArray(columns)) return [];
  return columns
    .filter((column) => column !== null && column !== undefined)
    .map((column) => {
      if (typeof column === 'string') return { key: column, title: column, align: 'left' };
      const key = String(column.key ?? column.field ?? column.title ?? '');
      return {
        key,
        title: String(column.title ?? column.label ?? key),
        align: column.align === 'right' ? 'right' : 'left',
      };
    })
    .filter((column) => column.key);
}

export function normalizeOptions(options) {
  if (!Array.isArray(options)) return [];
  return options
    .filter((option) => option !== null && option !== undefined)
    .map((option) => {
      if (option && typeof option === 'object') {
        return { label: String(option.label ?? option.title ?? option.value ?? ''), value: option.value ?? option.label ?? '' };
      }
      return { label: String(option), value: option };
    });
}

export function childrenOf(node) {
  return Array.isArray(node?.children) ? node.children : [];
}
