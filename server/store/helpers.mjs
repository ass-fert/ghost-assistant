/** 数据层内部小工具：JSON 解析、分页夹取、字符串规范化。 */

export const parseJson = (text, fallback) => {
  if (text === undefined || text === null) return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
};

export const toJsonText = (value) => JSON.stringify(value === undefined ? null : value);

export const clampLimit = (value, def = 50, max = 500) => {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return def;
  return Math.min(max, Math.max(1, Math.trunc(n)));
};

export const clampOffset = (value) => {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.trunc(n);
};

export const norm = (value) => String(value ?? '').trim();

export const sqlDate = (ts) => new Date(ts).toISOString().slice(0, 10);
