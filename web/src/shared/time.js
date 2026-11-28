/** 时间范围常量：控制台历史与插件面板共用。 */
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
