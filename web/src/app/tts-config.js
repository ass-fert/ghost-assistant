/**
 * 在线语音合成客户端（平板侧）。
 *
 * 四条消息经桥到服务端 Agent：
 *   tts_status 查询（密钥只回尾号）、tts_config 写入、tts_test 试合成、
 *   tts_synth 合成一句并回 base64 音频。
 *
 * 密钥明文既不落 localStorage，也不进 UI 状态；音频只在内存里转成 data URL 播放。
 * 注意：tts_speak 是服务端下行的播报事件，不是这里处理的 RPC，不能按前缀认领。
 */
const DEFAULT_TIMEOUT_MS = 8000;
const TEST_TIMEOUT_MS = 30000;
const SYNTH_TIMEOUT_MS = 35000;
const TTS_RPC_TYPES = new Set(['tts_status', 'tts_config', 'tts_test', 'tts_synth']);

export function createTtsConfig({
  client,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  testTimeoutMs = TEST_TIMEOUT_MS,
  synthTimeoutMs = SYNTH_TIMEOUT_MS,
} = {}) {
  let cached = null;
  const pending = new Map();
  let seq = 0;

  function request(type, payload, timeout) {
    return new Promise((resolve, reject) => {
      const requestId = `tts_${++seq}_${Date.now().toString(36)}`;
      const timer = setTimeout(() => {
        pending.delete(requestId);
        reject(new Error('服务端响应超时'));
      }, timeout);
      pending.set(requestId, { resolve, reject, timer });
      const sent = client?.send?.({ type, requestId, ...payload });
      if (sent === false) {
        clearTimeout(timer);
        pending.delete(requestId);
        reject(new Error('尚未连接服务端'));
      }
    });
  }

  function settle(requestId, message) {
    const item = pending.get(requestId);
    if (!item) return false;
    pending.delete(requestId);
    clearTimeout(item.timer);
    if (message.ok === false) item.reject(new Error(message.error?.message ?? '服务端处理失败'));
    else item.resolve(message.data ?? null);
    return true;
  }

  function setCached(state) {
    cached = state;
    return state;
  }

  return {
    getCached() {
      return cached;
    },
    /** 状态未知时返回 true，让首次播报先试一次；明确未配置才会跳过在线。 */
    available() {
      return cached ? cached.configured === true : true;
    },
    /** 下行分发入口：只认四条 RPC，tts_speak 留给下行播报。 */
    handle(message) {
      if (!TTS_RPC_TYPES.has(String(message?.type ?? ''))) return false;
      return settle(String(message.requestId ?? ''), message);
    },
    async refresh() {
      return setCached(await request('tts_status', {}, timeoutMs));
    },
    async save(patch) {
      return setCached(await request('tts_config', patch, timeoutMs));
    },
    async test(voice) {
      return request('tts_test', { voice: String(voice ?? '') }, testTimeoutMs);
    },
    async synthesize(text, voice) {
      const data = await request(
        'tts_synth',
        { text: String(text ?? ''), voice: String(voice ?? '') },
        synthTimeoutMs,
      );
      const audio = String(data?.audio ?? '');
      if (!audio) throw new Error('服务端未返回音频');
      return { audio, mime: String(data?.mime ?? 'audio/mpeg') };
    },
  };
}
