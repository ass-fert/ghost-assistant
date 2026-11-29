/**
 * 直连传输：对话不再经过 HTTP，直接调用进程内宿主的 Python 方法。
 *
 * 为什么要单独一层：runtime 只认 transport 接口，不关心底层是 HTTP 还是
 * 进程内调用；这样「桌面 HTTP / Android 直连」可以共用同一套运行时逻辑与状态机。
 *
 * 直连模式下没有 Dashboard、没有 OpenAPI Key、没有 6185 端口：
 *   - supportsCredentials = false，runtime 会跳过登录与 Key 签发；
 *   - probe 只看宿主状态；
 *   - chat 直接把文本交给 pythonHost.chat()。
 */
import { AstrBotError } from '../client.mjs';

/**
 * @param {object} options
 * @param {object} options.host 进程内宿主（需带 chat 方法）
 * @param {(line: string) => void} [options.onLog]
 */
export function createDirectTransport({ host, onLog = null } = {}) {
  if (!host) throw new Error('createDirectTransport 需要 host');

  return {
    kind: 'direct',
    supportsCredentials: false,
    client: null,

    async probe() {
      const status = host.status?.() ?? {};
      if (status.status !== 'running') {
        throw new AstrBotError(status.lastError || 'AstrBot 尚未就绪', { code: 'ASTRBOT_UNAVAILABLE' });
      }
      return { mode: 'inprocess', pid: status.pid ?? null };
    },

    /** 进程内直连没有 API Key 的概念：始终视为有效。 */
    async verifyApiKey() {
      return true;
    },

    async chat({ text = '', username, sessionId = '', timeoutMs, signal = null } = {}) {
      if (typeof host.chat !== 'function') {
        throw new AstrBotError('进程内宿主未提供 chat 直连能力', { code: 'ASTRBOT_NO_DIRECT_CHAT' });
      }
      const reply = await host.chat({ text, username, sessionId, timeoutMs, signal });
      const answer = String(reply?.text ?? '').trim();
      if (!answer) throw new AstrBotError('AstrBot 返回了空回复', { code: 'ASTRBOT_EMPTY' });
      onLog?.(`[astrbot] 直连对话完成（${answer.length} 字）`);
      return { text: answer, sessionId: reply?.sessionId || sessionId || '' };
    },
  };
}

export default createDirectTransport;
