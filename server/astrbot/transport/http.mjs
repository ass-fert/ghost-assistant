/**
 * HTTP 传输：沿用 AstrBot 官方 OpenAPI（/api/v1/chat，SSE）。
 *
 * 适用两种场景：
 *   - 桌面上的本地托管（子进程监听 127.0.0.1:6185）；
 *   - 远程 AstrBot（ASTRBOT_MODE=remote）。
 *
 * 传输层只暴露 runtime 需要的四个动作：probe / verifyApiKey / chat / client。
 * client 保留给「登录 → 签发 OpenAPI Key」这类凭据流程（只有 HTTP 模式需要）。
 */
import { createAstrBotClient } from '../client.mjs';

/**
 * @param {object} options
 * @param {string} options.baseUrl
 * @param {Function} [options.clientFactory] 测试注入
 * @param {(line: string) => void} [options.onLog]
 */
export function createHttpTransport({ baseUrl, clientFactory = createAstrBotClient, onLog = null } = {}) {
  if (!baseUrl) throw new Error('createHttpTransport 需要 baseUrl');
  const client = clientFactory({ baseUrl, onLog });

  return {
    kind: 'http',
    /** HTTP 模式要维护 Dashboard 密码 / OpenAPI Key。 */
    supportsCredentials: true,
    client,
    probe: (options = {}) => client.probe(options),
    verifyApiKey: (options = {}) => client.verifyApiKey(options),
    chat: (payload) => client.chat(payload),
  };
}

export default createHttpTransport;
