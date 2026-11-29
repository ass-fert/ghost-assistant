/**
 * 传输工厂：决定「主服务怎么跟 AstrBot 说话」。
 *
 *   http   —— AstrBot 官方 OpenAPI（子进程 / 远程）
 *   direct —— 进程内直连，调用 pythonHost.chat()，没有端口与 API Key
 *
 * 选择依据由 runtime 给出（宿主是否 inprocess 且提供 chat），
 * 本文件只做分派与参数校验，不含策略。
 */
import { createHttpTransport } from './http.mjs';
import { createDirectTransport } from './direct.mjs';

export const TRANSPORT_KINDS = Object.freeze({
  http: 'http',
  direct: 'direct',
});

export const TRANSPORT_KIND_LIST = Object.freeze([TRANSPORT_KINDS.http, TRANSPORT_KINDS.direct]);

/**
 * @param {string} kind
 * @param {object} options
 *   http:   baseUrl / clientFactory / onLog
 *   direct: host / onLog
 */
export function createTransport(kind = TRANSPORT_KINDS.http, options = {}) {
  if (!TRANSPORT_KIND_LIST.includes(kind)) {
    throw new Error(`未知的 AstrBot 传输类型：${kind}（可选 ${TRANSPORT_KIND_LIST.join(' / ')}）`);
  }
  if (kind === TRANSPORT_KINDS.direct) return createDirectTransport(options);
  return createHttpTransport(options);
}

export { createHttpTransport, createDirectTransport };
export default createTransport;
