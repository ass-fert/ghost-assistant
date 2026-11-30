/**
 * 控制台展示格式化（纯函数）：把领域层返回值翻译成用户能读的文案。
 *
 * 这里不放 DOM，也不读 db，方便单测；页面只负责把结果塞进 toast / 说明行。
 */

/** db.prune() 返回 { rawRemoved, hourlyRemoved, hourlyWritten }，不是数字。 */
export function summarizePrune(result) {
  const raw = Math.max(0, Number(result?.rawRemoved) || 0);
  const hourly = Math.max(0, Number(result?.hourlyRemoved) || 0);
  const written = Math.max(0, Number(result?.hourlyWritten) || 0);
  const total = raw + hourly;
  if (total === 0) return { raw, hourly, written, total, text: '没有可清理的过期数据' };
  const detail = [`原始 ${raw} 条`, `聚合 ${hourly} 条`];
  if (written > 0) detail.push(`新写入聚合 ${written} 条`);
  return { raw, hourly, written, total, text: `已清理 ${total} 条历史数据（${detail.join('，')}）` };
}
