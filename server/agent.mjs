/**
 * Agent 公共入口。
 * 实现拆分在 agent/ 下：llm（补全客户端）、tools（工具）、rules（规则兜底）、
 * devices（目录/名称解析）、text（分句/情绪）。
 */
export { Agent, default } from './agent/index.mjs';
export {
  DEFAULT_CATALOG,
  TOOL_DEFINITIONS,
  MAX_TOOL_CALLS,
  TOOL_TIMEOUT_MS,
  splitSentences,
} from './agent/index.mjs';
