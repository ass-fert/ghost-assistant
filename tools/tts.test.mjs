/**
 * 播报出声链路：原生 TTS 优先、音色选择、完成回调、停止，以及不可用时的降级。
 *
 * 设备上的 WebView 通常没有可用的 SpeechSynthesis 音色，所以 Android 外壳提供
 * 系统 TTS 桥（含设备已装的中文音色列表）；这里用假桥验证 VoiceIO 的选择顺序、
 * 音色透传与状态机，不依赖浏览器。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

// voice.js 只依赖 window 上的 setTimeout 与可选 speechSynthesis；Node 里补一个最小 window。
globalThis.window = {
  setTimeout: (...args) => setTimeout(...args),
  clearTimeout: (...args) => clearTimeout(...args),
  speechSynthesis: undefined,
};
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = () => {};

const { VoiceIO } = await import('../web/src/core/voice.js');

function fakeTts({ available = true, accept = true, voices = null } = {}) {
  const calls = [];
  const bridge = {
    calls,
    available: () => available,
    speak: (text, rate, voice) => {
      calls.push({ op: 'speak', text, rate, voice });
      return accept;
    },
    stop: () => calls.push({ op: 'stop' }),
  };
  // voices = null 模拟旧桥：没有音色枚举能力，只能退回 Web Speech
  if (voices) bridge.voices = () => voices;
  return bridge;
}

test('播报：原生 TTS 可用时优先走系统引擎，并在完成回调后收起状态', async () => {
  const tts = fakeTts();
  const voice = new VoiceIO({ tts, options: { rate: 1.1 } });
  assert.equal(voice.nativeTtsAvailable, true);
  assert.equal(voice.ttsSupported, false);

  const pending = voice.speak('晚上好');
  assert.equal(voice.speaking, true);
  assert.deepEqual(tts.calls.at(-1), { op: 'speak', text: '晚上好', rate: 1.1, voice: '' });

  globalThis.__ghostTtsDone();
  await pending;
  assert.equal(voice.speaking, false);
});

test('音色：优先用原生系统 TTS 列表（去重、丢弃空值、保留原生标签）', () => {
  const tts = fakeTts({
    voices: [
      { value: 'zh-cn-x-ccc-local', label: '中文（中国大陆）· 本地 · 高音质' },
      { value: 'zh-cn-x-ccc-local', label: '重复项应被去掉' },
      { value: '', label: '空值应被忽略' },
      { value: 'zh-cn-x-ccd-network', label: '中文（中国大陆）· 在线' },
    ],
  });
  const voice = new VoiceIO({ tts });
  assert.deepEqual(voice.listVoices(), [
    { value: 'zh-cn-x-ccc-local', label: '中文（中国大陆）· 本地 · 高音质' },
    { value: 'zh-cn-x-ccd-network', label: '中文（中国大陆）· 在线' },
  ]);
});

test('音色：原生桥没有音色枚举时回退 Web Speech 列表', () => {
  globalThis.window.speechSynthesis = {
    getVoices: () => [
      { name: 'Xiaoxiao', lang: 'zh-CN' },
      { name: 'Xiaoxiao', lang: 'zh-CN' },
      { name: '', lang: '' },
    ],
  };
  try {
    const voice = new VoiceIO({ tts: null });
    assert.deepEqual(voice.listVoices(), [{ value: 'Xiaoxiao', label: 'Xiaoxiao（zh-CN）' }]);
  } finally {
    globalThis.window.speechSynthesis = undefined;
  }
});

test('音色：设置里的音色名随播报传给原生引擎，切换后下一次立即生效', async () => {
  const tts = fakeTts();
  const voice = new VoiceIO({ tts, options: { voiceName: 'zh-cn-x-ccc-local' } });

  const first = voice.speak('你好');
  assert.equal(tts.calls.at(-1).voice, 'zh-cn-x-ccc-local', '应按设置选择音色');
  globalThis.__ghostTtsDone();
  await first;

  voice.configure({ voiceName: 'zh-cn-x-ccd-network' });
  const second = voice.speak('早上好');
  assert.equal(tts.calls.at(-1).voice, 'zh-cn-x-ccd-network', '切换音色后应立即生效');
  globalThis.__ghostTtsDone();
  await second;
});

test('播报：引擎拒绝时降级为按句长模拟，不卡住状态机', async () => {
  const tts = fakeTts({ accept: false });
  const voice = new VoiceIO({ tts, options: { simulateMinMs: 100, simulateMaxMs: 150 } });
  const started = Date.now();
  await voice.speak('你好');
  assert.ok(Date.now() - started >= 90, '应等待模拟时长');
  assert.equal(voice.speaking, false);
});

test('播报：stopSpeaking 会停掉原生引擎并结束等待', async () => {
  const tts = fakeTts();
  const voice = new VoiceIO({ tts });
  const pending = voice.speak('这是一句比较长的播报');
  voice.stopSpeaking();
  await pending;
  assert.ok(tts.calls.some((call) => call.op === 'stop'), '应调用原生 stop');
  assert.equal(voice.speaking, false);
});

test('播报：没有原生桥也没有 SpeechSynthesis 时仍能闭环', async () => {
  const voice = new VoiceIO({ tts: null, options: { simulateMinMs: 100, simulateMaxMs: 120 } });
  assert.equal(voice.nativeTtsAvailable, false);
  await voice.speak('嗯');
  assert.equal(voice.speaking, false);
});
