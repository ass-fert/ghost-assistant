/**
 * 兼容入口：AstrBot 进程监管。
 *
 * 实现在 ./host/process-host.mjs；新代码请直接从 ../astrbot/index.mjs 取
 * createProcessHost / createHost，不要再依赖 "supervisor" 这个名字。
 * 保留本文件只为不破坏既有 import 与外部脚本。
 */
export { createProcessHost as createSupervisor, createProcessHost } from './host/process-host.mjs';
export { createProcessHost as default } from './host/process-host.mjs';
