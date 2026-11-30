/**
 * 在线语音合成（OpenAI 兼容）：配置掩码、校验、合成客户端与平板侧 RPC 客户端。
 * 不访问真实网络：fetch 与 WS 客户端都在用例内替换。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  Agent,
  TTS_CONFIG_KEYS,
  TTS_DEFAULT_VOICE,
  maskTtsStatus,
  normalizeSpeechUrl,
  normalizeTtsPatch,
  synthesizeSpeech,
} from '../server/agent/index.mjs';
import { createTtsConfig } from '../web/src/app/tts-config.js';

function createStore(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getConfig(key, fallback) {
      return map.has(key) ? map.get(key) : fallback;
    },
    setConfig(key, value) {
      map.set(key, value);
    },
  };
}

const ENV_TTS = { baseUrl: 'https://env.example.com/v1', apiKey: 'sk-tts-env-9999', model: 'tts-1' };

test('maskTtsStatus 只暴露尾号，未配置时给空状态', () => {
  const status = maskTtsStatus({ baseUrl: 'https://x/v1', apiKey: 'sk-tts-abcdef4321', model: 'tts-1' }, { source: 'settings' });
  assert.equal(status.configured, true);
  assert.equal(status.keyTail, '4321');
  assert.equal(status.maskedKey, '••••4321');
  assert.ok(!JSON.stringify(status).includes('sk-tts-abcdef4321'));

  assert.deepEqual(maskTtsStatus(null, { source: 'env' }), {
    configured: false, source: 'none', baseUrl: '', model: '', hasKey: false, keyTail: '', maskedKey: '',
  });
});

test('normalizeTtsPatch 校验地址、协议与长度', () => {
  assert.deepEqual(normalizeTtsPatch({ baseUrl: 'https://api.example.com/v1/', model: '' }), {
    baseUrl: 'https://api.example.com/v1',
    model: 'tts-1',
    apiKey: '',
  });
  assert.throws(() => normalizeTtsPatch({ baseUrl: '' }), /接口地址不能为空/);
  assert.throws(() => normalizeTtsPatch({ baseUrl: 'not a url' }), /不是合法 URL/);
  assert.throws(() => normalizeTtsPatch({ baseUrl: 'ftp://x' }), /只支持 http\/https/);
  assert.throws(() => normalizeTtsPatch({ baseUrl: 'https://x/v1', apiKey: 'k'.repeat(513) }), /过长/);
});

test('normalizeSpeechUrl 补全 /audio/speech', () => {
  assert.equal(normalizeSpeechUrl('https://x/v1'), 'https://x/v1/audio/speech');
  assert.equal(normalizeSpeechUrl('https://x/v1/audio/speech/'), 'https://x/v1/audio/speech');
  assert.equal(normalizeSpeechUrl(''), '');
});

test('Agent 在线语音：来源标记、保存掩码与 clearKey', () => {
  const agent = new Agent({ store: createStore(), tts: ENV_TTS });
  assert.equal(agent.ttsEnabled, true);
  assert.equal(agent.ttsStatus().source, 'env');
  assert.equal(agent.ttsStatus().keyTail, '9999');

  const saved = agent.configureTts({
    baseUrl: 'https://api.example.com/v1',
    model: 'CosyVoice2-0.5B',
    apiKey: 'sk-tts-tablet-5678',
  });
  assert.equal(saved.source, 'settings');
  assert.equal(saved.keyTail, '5678');
  assert.ok(!JSON.stringify(saved).includes('sk-tts-tablet-5678'));

  const store = createStore();
  const local = new Agent({ store });
  local.configureTts({ baseUrl: 'https://a/v1', model: 'm' });
  local.configureTts({ baseUrl: 'https://b/v1', model: 'm2', clearKey: true });
  assert.equal(store.getConfig(TTS_CONFIG_KEYS.apiKey), '');
  assert.equal(local.ttsStatus().hasKey, false);
  assert.throws(() => local.configureTts({ baseUrl: 'ftp://x' }), /只支持 http\/https/);
});

test('synthesizeSpeech 发 /audio/speech 并返回音频字节', async () => {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body), headers: init.headers });
    return new Response(Buffer.from('ID3-audio'), {
      status: 200,
      headers: { 'content-type': 'audio/mpeg' },
    });
  };
  try {
    const result = await synthesizeSpeech(
      { baseUrl: 'https://api.example.com/v1', apiKey: 'sk-test', model: 'tts-1' },
      { text: '你好', voice: 'nova' },
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://api.example.com/v1/audio/speech');
    assert.equal(calls[0].body.input, '你好');
    assert.equal(calls[0].body.voice, 'nova');
    assert.equal(calls[0].body.response_format, 'mp3');
    assert.equal(calls[0].headers.authorization, 'Bearer sk-test');
    assert.equal(result.mime, 'audio/mpeg');
    assert.equal(result.audio.toString(), 'ID3-audio');
    assert.equal(result.voice, 'nova');
  } finally {
    globalThis.fetch = original;
  }
});

test('synthesizeSpeech：默认音色、上游错误与非音频响应都转成中文错误', async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(Buffer.from('x'), { status: 200, headers: { 'content-type': 'application/json' } });
    await assert.rejects(
      () => synthesizeSpeech({ baseUrl: 'https://x/v1' }, { text: '你好' }),
      /不是音频/,
    );
    assert.equal(TTS_DEFAULT_VOICE, 'alloy');

    globalThis.fetch = async () => new Response('bad key', { status: 401 });
    await assert.rejects(
      () => synthesizeSpeech({ baseUrl: 'https://x/v1' }, { text: '你好', voice: 'nova' }),
      /HTTP 401/,
    );

    await assert.rejects(() => synthesizeSpeech({ baseUrl: 'https://x/v1' }, { text: '   ' }), /文本为空/);
    await assert.rejects(
      () => synthesizeSpeech({ baseUrl: 'https://x/v1' }, { text: '你好', voice: 'v'.repeat(65) }),
      /音色名超过/,
    );
  } finally {
    globalThis.fetch = original;
  }
});

test('Agent.synthesize 未配置时直接报错，testTts 汇总耗时与体积', async () => {
  const empty = new Agent({ store: createStore() });
  await assert.rejects(() => empty.synthesize('你好'), /尚未配置在线语音合成/);
  assert.deepEqual(await empty.testTts(), { ok: false, error: '尚未配置在线语音合成' });

  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response(Buffer.from('ID3-audio'), {
    status: 200,
    headers: { 'content-type': 'audio/mpeg' },
  });
  try {
    const agent = new Agent({ store: createStore() });
    agent.configureTts({ baseUrl: 'https://x/v1', model: 'tts-1', apiKey: 'sk-tts-7777' });
    const result = await agent.testTts('nova');
    assert.equal(result.ok, true);
    assert.equal(result.bytes, 9);
    assert.equal(result.voice, 'nova');
    assert.ok(result.latencyMs >= 0);
  } finally {
    globalThis.fetch = original;
  }
});

test('平板客户端：按 requestId 收敛四条 RPC，且不认领 tts_speak', async () => {
  const sent = [];
  const client = { send: (message) => { sent.push(message); return true; } };
  const tts = createTtsConfig({ client, timeoutMs: 500, synthTimeoutMs: 500 });

  const statusPromise = tts.refresh();
  const statusRequest = sent.at(-1);
  assert.equal(statusRequest.type, 'tts_status');
  assert.equal(tts.handle({ type: 'tts_speak', text: '不该被认领' }), false, '下行播报事件不能被 RPC 认领');
  tts.handle({ type: 'tts_status', requestId: statusRequest.requestId, ok: true, data: { configured: true } });
  assert.deepEqual(await statusPromise, { configured: true });
  assert.equal(tts.available(), true);

  const audioPromise = tts.synthesize('你好', 'nova');
  const synthRequest = sent.at(-1);
  assert.equal(synthRequest.type, 'tts_synth');
  assert.equal(synthRequest.text, '你好');
  assert.equal(synthRequest.voice, 'nova');
  tts.handle({
    type: 'tts_synth',
    requestId: synthRequest.requestId,
    ok: true,
    data: { audio: 'SUQz', mime: 'audio/mpeg' },
  });
  assert.deepEqual(await audioPromise, { audio: 'SUQz', mime: 'audio/mpeg' });

  const failed = tts.refresh();
  const failedRequest = sent.at(-1);
  tts.handle({ type: 'tts_status', requestId: failedRequest.requestId, ok: false, error: { message: '服务端不可用' } });
  await assert.rejects(failed, /服务端不可用/);
});

test('平板客户端：未配置时 available 为 false，避免每句都白跑一次', async () => {
  const sent = [];
  const client = { send: (message) => { sent.push(message); return true; } };
  const tts = createTtsConfig({ client, timeoutMs: 500 });
  assert.equal(tts.available(), true, '状态未知时允许先尝试一次');
  const pending = tts.refresh();
  tts.handle({
    type: 'tts_status',
    requestId: sent.at(-1).requestId,
    ok: true,
    data: { configured: false },
  });
  await pending;
  assert.equal(tts.available(), false);
});
