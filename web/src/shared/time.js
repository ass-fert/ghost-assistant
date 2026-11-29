/** 时间范围常量与免打扰判定：控制台历史、插件面板与设置共用。 */
export const HOUR_MS = 60 * 60 * 1000;

export const RANGE_MS = {
  '1h': HOUR_MS,
  '24h': 24 * HOUR_MS,
  '7d': 7 * 24 * HOUR_MS,
  '30d': 30 * 24 * HOUR_MS,
};

/** 聚合桶大小：原始数据不聚合，其余按范围取粒度。 */
export const BUCKET_MS = {
  '1h': 60e3,
  '24h': 600e3,
  '7d': 3600e3,
  '30d': 6 * 3600e3,
};

/** "HH:MM" → 当日分钟数；非法返回 null。 */
export function parseClock(text) {
  const match = /^(?:[01]\d|2[0-3]):([0-5]\d)$/.exec(String(text ?? '').trim());
  if (!match) return null;
  return Number(match[0].slice(0, 2)) * 60 + Number(match[1]);
}

/**
 * 是否处于免打扰区间（支持跨零点，例如 22:00-07:00）。
 * 空值、格式非法或起止相同一律视为「不启用」，避免误静音。
 */
export function inQuietHours(date, range) {
  const match = /^((?:[01]\d|2[0-3]):[0-5]\d)-((?:[01]\d|2[0-3]):[0-5]\d)$/.exec(String(range ?? '').trim());
  if (!match) return false;
  const start = parseClock(match[1]);
  const end = parseClock(match[2]);
  if (start === null || end === null || start === end) return false;
  const now = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(now.getTime())) return false;
  const minutes = now.getHours() * 60 + now.getMinutes();
  return start < end
    ? minutes >= start && minutes < end
    : minutes >= start || minutes < end;
}
