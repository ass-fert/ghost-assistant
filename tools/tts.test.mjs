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

function fakeAudio({ autoEnd = true } = {}) {
  const instances = [];
  class FakeAudio {
    constructor(src) {
      this.src = src;
      this.listeners = new Map();
      this.volume = 1;
      this.playbackRate = 1;
      this.paused = false;
      this.currentTime = 0;
      instances.push(this);
    }

    addEventListener(event, handler) {
      const list = this.listeners.get(event) ?? [];
      list.push(handler);
      this.listeners.set(event, list);
    }

    emit(event) {
      for (const handler of this.listeners.get(event) ?? []) handler();
    }

    play() {
      this.paused = false;
      if (autoEnd) queueMicrotask(() => this.emit('ended'));
      return Promise.resolve();
    }

    pause() {
      this.paused = true;
    }
  }
  return { FakeAudio, instances };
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

test('本地语音包：refreshVoices 让原生重读列表，并暴露引擎与跳转能力', () => {
  const tts = fakeTts({ voices: [{ value: 'zh-cn-x-ccc-local', label: '中文（中国大陆）· 本地' }] });
  let reloaded = 0;
  tts.reload = () => {
    reloaded += 1;
    return true;
  };
  tts.engine = () => ({ name: 'com.google.android.tts', label: 'Google 语音服务' });
  tts.openVoiceData = () => true;

  const voice = new VoiceIO({ tts });
  assert.equal(voice.nativeEngineLabel, 'Google 语音服务');
  assert.equal(voice.nativeVoiceDataSupported, true);
  assert.deepEqual(voice.refreshVoices(), [
    { value: 'zh-cn-x-ccc-local', label: '中文（中国大陆）· 本地' },
  ]);
  assert.equal(reloaded, 1, '刷新音色应先让原生重新枚举语音包');
  assert.equal(voice.openVoiceData(), true);

  const browser = new VoiceIO({ tts: null });
  assert.equal(browser.nativeVoiceDataSupported, false, '浏览器没有系统语音包入口');
  assert.equal(browser.nativeEngineLabel, '');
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

/* ------------------------------ 在线音色 ------------------------------ */

test('在线音色：合成音频后播放，播完收起状态且不再走本地引擎', async () => {
  const originalAudio = globalThis.Audio;
  const { FakeAudio, instances } = fakeAudio();
  globalThis.Audio = FakeAudio;
  const tts = fakeTts();
  const calls = [];
  const online = {
    available: () => true,
    synthesize: async (text, voice) => {
      calls.push({ text, voice });
      return { audio: 'SUQz', mime: 'audio/mpeg' };
    },
  };
  try {
    const voice = new VoiceIO({
      tts,
      online,
      options: { source: 'online', onlineVoice: 'nova', rate: 1.1, volume: 0.6 },
    });
    await voice.speak('晚上好');
    assert.deepEqual(calls, [{ text: '晚上好', voice: 'nova' }]);
    assert.equal(instances.length, 1);
    assert.equal(instances[0].src, 'data:audio/mpeg;base64,SUQz');
    assert.equal(instances[0].playbackRate, 1.1);
    assert.equal(instances[0].volume, 0.6);
    assert.equal(tts.calls.filter((call) => call.op === 'speak').length, 0, '在线音色优先时不应调用本地引擎');
    assert.equal(voice.speaking, false);
  } finally {
    globalThis.Audio = originalAudio;
  }
});

test('在线音色：合成失败时回退本地系统 TTS，不中断播报', async () => {
  const originalAudio = globalThis.Audio;
  const { FakeAudio } = fakeAudio();
  globalThis.Audio = FakeAudio;
  const tts = fakeTts();
  const online = {
    available: () => true,
    synthesize: async () => {
      throw new Error('在线 TTS HTTP 500');
    },
  };
  try {
    const voice = new VoiceIO({ tts, online, options: { source: 'online' } });
    const pending = voice.speak('你好');
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(tts.calls.at(-1)?.op, 'speak', '应回退本地引擎');
    globalThis.__ghostTtsDone();
    await pending;
    assert.equal(voice.speaking, false);
  } finally {
    globalThis.Audio = originalAudio;
  }
});

test('在线音色：选本地时不触发在线合成', async () => {
  const tts = fakeTts();
  let synthesized = 0;
  const online = {
    available: () => true,
    synthesize: async () => {
      synthesized += 1;
      return { audio: 'SUQz', mime: 'audio/mpeg' };
    },
  };
  const voice = new VoiceIO({ tts, online, options: { source: 'local' } });
  const pending = voice.speak('你好');
  assert.equal(tts.calls.at(-1)?.op, 'speak');
  globalThis.__ghostTtsDone();
  await pending;
  assert.equal(synthesized, 0);
});

test('在线音色：服务端明确未配置时直接走本地，不白跑网络', async () => {
  const tts = fakeTts();
  const online = {
    available: () => false,
    synthesize: async () => {
      throw new Error('不应被调用');
    },
  };
  const voice = new VoiceIO({ tts, online, options: { source: 'online' } });
  const pending = voice.speak('你好');
  assert.equal(tts.calls.at(-1)?.op, 'speak');
  globalThis.__ghostTtsDone();
  await pending;
});

test('在线音色：stopSpeaking 停止音频并结束等待', async () => {
  const originalAudio = globalThis.Audio;
  const { FakeAudio, instances } = fakeAudio({ autoEnd: false });
  globalThis.Audio = FakeAudio;
  const online = {
    available: () => true,
    synthesize: async () => ({ audio: 'AAA', mime: 'audio/mpeg' }),
  };
  try {
    const voice = new VoiceIO({ online, options: { source: 'online' } });
    const pending = voice.speak('这是一句比较长的播报');
    for (let i = 0; i < 20 && instances.length === 0; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.equal(instances.length, 1, '应开始播放音频');
    voice.stopSpeaking();
    await pending;
    assert.equal(instances[0].paused, true, 'stopSpeaking 应暂停音频');
    assert.equal(voice.speaking, false);
  } finally {
    globalThis.Audio = originalAudio;
  }
});
