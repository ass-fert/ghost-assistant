/**
 * 控制台时序图：数值序列归一化（纯函数）+ SVG 折线。
 *
 * 传感器/开关混在同一张表里：开关状态是字符串，不能参与 min/max 与坐标计算，
 * 否则会出现 NaN 坐标和一条画不出来的线。归一化单独放在这里，便于单测。
 */

/** 只保留可绘制的数值点，按原始顺序。 */
export function toSeries(points) {
  const list = Array.isArray(points) ? points : [];
  const series = [];
  for (const point of list) {
    const raw = point?.value;
    // Number(null) === 0、Number('') === 0：缺值必须先按「无数据」丢弃
    if (raw === null || raw === undefined || raw === '') continue;
    const value = Number(raw);
    if (!Number.isFinite(value)) continue;
    const ts = Number(point?.ts);
    series.push({ ts: Number.isFinite(ts) ? ts : 0, value });
  }
  return series;
}

/** 序列统计：空序列返回 null，调用方无需再各自判空。 */
export function seriesStats(series) {
  if (!Array.isArray(series) || series.length === 0) return null;
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  for (const point of series) {
    if (point.value < min) min = point.value;
    if (point.value > max) max = point.value;
    sum += point.value;
  }
  return {
    last: series[series.length - 1].value,
    min,
    max,
    avg: sum / series.length,
    count: series.length,
  };
}

/**
 * 把序列映射到 0..100 × 0..100 的 viewBox 坐标。
 * 单点没有横向跨度，取左侧起点，避免除零产生 NaN。
 */
export function toPolyline(series, { top = 14, bottom = 92, width = 100 } = {}) {
  if (!Array.isArray(series) || series.length === 0) {
    return { min: 0, max: 0, coords: [], points: '' };
  }
  const values = series.map((point) => point.value);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const step = series.length > 1 ? width / (series.length - 1) : 0;
  const coords = series.map((point, index) => ({
    x: Number((index * step).toFixed(2)),
    y: Number((bottom - ((point.value - min) / span) * (bottom - top)).toFixed(2)),
  }));
  return {
    min,
    max,
    coords,
    points: coords.map((coord) => `${coord.x},${coord.y}`).join(' '),
  };
}

let gradientSeq = 0;

/** 生成折线 SVG；调用方负责外层容器与元信息。 */
export function createLineChart(series, { height = 150 } = {}) {
  const polyline = toPolyline(series);
  const gradientId = `consoleFill${++gradientSeq}`;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'spark');
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.style.height = `${height}px`;
  svg.innerHTML = `
    <defs><linearGradient id="${gradientId}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#7a5af8" stop-opacity="0.18"/>
      <stop offset="100%" stop-color="#7a5af8" stop-opacity="0"/>
    </linearGradient></defs>
    <polygon fill="url(#${gradientId})" points="0,100 ${polyline.points} 100,100"/>
    <polyline points="${polyline.points}" fill="none"/>
  `;
  return svg;
}
