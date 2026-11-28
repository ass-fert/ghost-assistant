/**
 * 告警模块公共入口：parser（DSL 解析）+ engine（状态机）。
 * 调用方继续 `import { AlertEngine, parseRule } from './alerts.js'`。
 */
export * from './alerts/parser.js';
export * from './alerts/engine.js';
