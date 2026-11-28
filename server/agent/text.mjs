/** 文本工具：按句拆分与情绪猜测。 */

/** 按句拆分，兼顾没有标点的长文本。 */
export function splitSentences(text, maxLength = 120) {
  const source = String(text ?? '').trim();
  if (!source) return [];
  const chunks = source
    .split(/(?<=[。！？!?；;])/)
    .map((s) => s.trim())
    .filter(Boolean);
  const out = [];
  for (const chunk of chunks) {
    if (chunk.length <= maxLength) {
      out.push(chunk);
      continue;
    }
    for (let i = 0; i < chunk.length; i += maxLength) out.push(chunk.slice(i, i + maxLength));
  }
  return out;
}

export function guessEmotion(text) {
  const content = String(text ?? '');
  if (/告警|危险|报警|紧急/.test(content)) return 'alert';
  if (/注意|小心|抱歉|无法|失败|确认|危险/.test(content)) return 'worried';
  if (/已|好|欢迎|开心|完成|可以|不用谢/.test(content)) return 'happy';
  return 'neutral';
}
