/**
 * 在线语音合成（OpenAI 兼容 /v1/audio/speech）。
 *
 * 与本地系统 TTS 不同，在线音色由服务端合成，密钥只留在服务端：
 *   - 平板只提交「文本 + 音色名」，拿回 base64 音频；
 *   - 音色名由各服务商定义（alloy / nova / longxiaochun…），这里不做白名单；
 *   - 未配置、超时、返回非音频都抛中文错误，由调用方回退本地音色。
 */

export const TTS_CONNECT_TIMEOUT_MS = 5000;
export const TTS_TOTAL_TIMEOUT_MS = 30000;
export const TTS_DEFAULT_MODEL = 'tts-1';
export const TTS_DEFAULT_VOICE = 'alloy';
export const TTS_MAX_TEXT = 1000;
export const TTS_MAX_VOICE = 64;
export const TTS_MAX_AUDIO_BYTES = 4 * 1024 * 1024;

/** 持久化 key：与 admin 的通用配置共用 store，但只允许这里的代码写入。 */
export const TTS_CONFIG_KEYS = Object.freeze({
  baseUrl: 'tts.base_url',
  apiKey: 'tts.api_key',
  model: 'tts.model',
});

/** 平板写入的配置（store）；没有接口地址时视为未配置。 */
export function readStoredTts(store) {
  const baseUrl = String(store?.getConfig?.(TTS_CONFIG_KEYS.baseUrl, '') ?? '').trim();
  if (!baseUrl) return null;
  return {
    baseUrl,
    apiKey: String(store?.getConfig?.(TTS_CONFIG_KEYS.apiKey, '') ?? '').trim(),
    model: String(store?.getConfig?.(TTS_CONFIG_KEYS.model, '') ?? '').trim() || TTS_DEFAULT_MODEL,
  };
}

/** 校验并归一化平板提交的配置；非法值抛出中文错误。 */
export function normalizeTtsPatch(patch = {}) {
  const baseUrl = String(patch.baseUrl ?? '').trim().replace(/\/+$/, '');
  if (!baseUrl) throw new Error('接口地址不能为空');
  let parsed;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new Error('接口地址不是合法 URL');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('接口地址只支持 http/https');
  const model = String(patch.model ?? '').trim() || TTS_DEFAULT_MODEL;
  if (model.length > 128) throw new Error('模型名过长');
  const rawKey = patch.apiKey === undefined || patch.apiKey === null ? '' : String(patch.apiKey).trim();
  if (rawKey.length > 512) throw new Error('API Key 过长');
  return { baseUrl, model, apiKey: rawKey };
}

/** 对外只暴露尾号：状态、日志、导出都不能带出明文密钥。 */
export function maskTtsStatus(tts, { source = 'none' } = {}) {
  if (!tts?.baseUrl) {
    return { configured: false, source: 'none', baseUrl: '', model: '', hasKey: false, keyTail: '', maskedKey: '' };
  }
  const apiKey = String(tts.apiKey ?? '');
  return {
    configured: true,
    source,
    baseUrl: tts.baseUrl,
    model: tts.model || TTS_DEFAULT_MODEL,
    hasKey: Boolean(apiKey),
    keyTail: apiKey ? apiKey.slice(-4) : '',
    maskedKey: apiKey ? `••••${apiKey.slice(-4)}` : '',
  };
}

/** 拼出 /audio/speech；允许用户直接粘贴完整地址。 */
export function normalizeSpeechUrl(base) {
  const value = String(base ?? '').trim().replace(/\/+$/, '');
  if (!value) return '';
  return value.endsWith('/audio/speech') ? value : `${value}/audio/speech`;
}

function cleanVoice(voice) {
  const wanted = String(voice ?? '').trim() || TTS_DEFAULT_VOICE;
  // 音色名只用于 JSON body，不做注入校验；仅限制长度与控制字符
  if (wanted.length > TTS_MAX_VOICE) throw new Error(`音色名超过 ${TTS_MAX_VOICE} 个字符`);
  if (/[\u0000-\u001f]/.test(wanted)) throw new Error('音色名包含非法字符');
  return wanted;
}

function looksLikeJson(buffer) {
  const head = buffer.subarray(0, 1).toString('utf8').trim();
  return head === '{' || head === '[';
}

/**
 * 合成一句话，返回 { audio: Buffer, mime, voice }。
 * 连接 5s、总 30s 超时；音频上限 4MB（base64 后仍在 WS 的默认 100MB 之内）。
 */
export async function synthesizeSpeech(tts, { text = '', voice = '' } = {}) {
  const value = String(text ?? '').trim();
  if (!value) throw new Error('待合成文本为空');
  if (value.length > TTS_MAX_TEXT) throw new Error(`单句超过 ${TTS_MAX_TEXT} 字上限`);
  const wanted = cleanVoice(voice);
  const url = normalizeSpeechUrl(tts?.baseUrl);
  if (!url) throw new Error('尚未配置在线语音合成');

  const controller = new AbortController();
  let totalTimer = null;
  let connectTimer = null;
  try {
    totalTimer = setTimeout(() => controller.abort(new Error('在线 TTS 总超时')), TTS_TOTAL_TIMEOUT_MS);
    connectTimer = setTimeout(() => controller.abort(new Error('在线 TTS 连接超时')), TTS_CONNECT_TIMEOUT_MS);
    const headers = { 'content-type': 'application/json' };
    if (tts.apiKey) headers.authorization = `Bearer ${tts.apiKey}`;
    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: tts.model || TTS_DEFAULT_MODEL,
        input: value,
        voice: wanted,
        response_format: 'mp3',
      }),
      signal: controller.signal,
    });
    clearTimeout(connectTimer);
    connectTimer = null;

    if (!response.ok) {
      const raw = await response.text().catch(() => '');
      throw new Error(`在线 TTS HTTP ${response.status}：${raw.slice(0, 200)}`);
    }
    const mime = String(response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (mime && !mime.startsWith('audio/') && mime !== 'application/octet-stream') {
      const raw = await response.text().catch(() => '');
      throw new Error(`在线 TTS 返回的不是音频（${mime}）：${raw.slice(0, 120)}`);
    }
    const audio = Buffer.from(await response.arrayBuffer());
    if (!audio.length) throw new Error('在线 TTS 返回空音频');
    if (audio.length > TTS_MAX_AUDIO_BYTES) throw new Error('在线 TTS 音频超过 4MB 上限');
    // 个别兼容实现会 200 + JSON 报错（还带 audio/* 头），先按内容识别，避免平板播放一段 JSON
    if (looksLikeJson(audio)) {
      throw new Error(`在线 TTS 返回了 JSON 而不是音频：${audio.toString('utf8').slice(0, 120)}`);
    }
    return { audio, mime: mime || 'audio/mpeg', voice: wanted };
  } finally {
    if (totalTimer) clearTimeout(totalTimer);
    if (connectTimer) clearTimeout(connectTimer);
  }
}
