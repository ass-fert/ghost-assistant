import { DIALOG } from './protocol.js';

const DEFAULT_OPTIONS = Object.freeze({
  lang: 'zh-CN',
  voiceName: '',
  rate: 1,
  volume: 1,
  simulateCharMs: 80,
  simulateMinMs: 900,
  simulateMaxMs: 6000,
});

function sanitizeOptions(input = {}) {
  const source = input && typeof input === 'object' ? input : {};
  const num = (value, fallback, min, max) => {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? Math.min(max, Math.max(min, numeric)) : fallback;
  };
  return {
    lang: typeof source.lang === 'string' && source.lang ? source.lang.slice(0, 16) : DEFAULT_OPTIONS.lang,
    voiceName: typeof source.voiceName === 'string' ? source.voiceName.slice(0, 128) : '',
    rate: num(source.rate, DEFAULT_OPTIONS.rate, 0.5, 2),
    volume: num(source.volume, DEFAULT_OPTIONS.volume, 0, 1),
    simulateCharMs: num(source.simulateCharMs, DEFAULT_OPTIONS.simulateCharMs, 20, 1000),
    simulateMinMs: num(source.simulateMinMs, DEFAULT_OPTIONS.simulateMinMs, 100, 20000),
    simulateMaxMs: num(source.simulateMaxMs, DEFAULT_OPTIONS.simulateMaxMs, 500, 60000),
  };
}

/**
 * 语音链路（对应 :voice 原型简化版）：
 * - TTS：Web Speech Synthesis，失败时按文本长度模拟播报时长，保证演示闭环
 * - ASR：Web Speech Recognition，不支持时退回文字输入
 * 状态变化通过 onState 抛给上层（对话框状态机）。
 */
export class VoiceIO {
  #nativeDone = null;

  constructor({ onState, onPartial, onFinal, onLevel, options = {}, tts = null }) {
    this.onState = onState ?? (() => {});
    this.onPartial = onPartial ?? (() => {});
    this.onFinal = onFinal ?? (() => {});
    this.onLevel = onLevel ?? (() => {});
    this.options = sanitizeOptions(options);
    this.nativeTts = tts;
    this.recognition = null;
    this.speaking = false;
    this.listening = false;
    this.voice = null;
    this.stream = null;
    this.audioContext = null;
    this.meterTimer = null;
    this.#pickVoice();
    if (window.speechSynthesis) {
      window.speechSynthesis.addEventListener?.('voiceschanged', () => this.#pickVoice());
    }
    // 原生 TTS 播完 / 失败：由 Android 侧 evaluateJavascript 回调到这里
    globalThis.__ghostTtsDone = () => this.#finishNative();
  }

  /** 运行时调整识别语言、音色与播报节奏（设置面板）。 */
  configure(options = {}) {
    const next = sanitizeOptions({ ...this.options, ...options });
    const pickChanged = next.lang !== this.options.lang || next.voiceName !== this.options.voiceName;
    this.options = next;
    if (pickChanged) this.#pickVoice();
    return this.options;
  }

  /**
   * 可选音色（按 value 去重，供设置面板渲染）。
   * 平板上的 WebView 通常没有 SpeechSynthesis 语音，所以原生 TTS 有列表时优先用它；
   * 原生不可用（浏览器 / 旧 APK）再退回 Web Speech。
   */
  listVoices() {
    const native = this.#nativeVoices();
    if (native.length) return native;
    const voices = window.speechSynthesis?.getVoices?.() ?? [];
    const seen = new Set();
    const out = [];
    for (const voice of voices) {
      const value = String(voice.name ?? '');
      if (!value || seen.has(value)) continue;
      seen.add(value);
      out.push({ value, label: voice.lang ? `${value}（${voice.lang}）` : value });
    }
    return out;
  }

  /** 原生系统 TTS 的音色列表：value 是引擎内的音色名，label 由原生拼好可直接显示。 */
  #nativeVoices() {
    try {
      const list = this.nativeTts?.voices?.();
      if (!Array.isArray(list)) return [];
      const seen = new Set();
      const out = [];
      for (const item of list) {
        const value = String(item?.value ?? '');
        if (!value || seen.has(value)) continue;
        seen.add(value);
        out.push({ value, label: String(item?.label ?? '') || value });
      }
      return out.slice(0, 50);
    } catch {
      return [];
    }
  }

  get asrSupported() {
    return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
  }

  get ttsSupported() {
    return Boolean(window.speechSynthesis);
  }

  /** 原生系统 TTS 是否可用（Android 外壳）。 */
  get nativeTtsAvailable() {
    try {
      return Boolean(this.nativeTts?.available?.());
    } catch {
      return false;
    }
  }

  /**
   * 音频路由器：同一时刻只允许一路占用麦克风（对应 :voice 的 AudioRouter）。
   * 开启回声消除 / 噪声抑制，并把音量电平抛给 UI 做收音反馈。
   */
  async startMeter() {
    if (this.stream) return;
    if (!navigator.mediaDevices?.getUserMedia) return;
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      this.audioContext = new (window.AudioContext || window.webkitAudioContext)();
      const source = this.audioContext.createMediaStreamSource(this.stream);
      const analyser = this.audioContext.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
      const buffer = new Uint8Array(analyser.frequencyBinCount);
      const tick = () => {
        analyser.getByteTimeDomainData(buffer);
        let sum = 0;
        for (const value of buffer) {
          const normalized = (value - 128) / 128;
          sum += normalized * normalized;
        }
        const rms = Math.sqrt(sum / buffer.length);
        this.onLevel(Math.min(1, rms * 6));
        this.meterTimer = requestAnimationFrame(tick);
      };
      tick();
    } catch (error) {
      console.info('[voice] 麦克风不可用', error.message);
      this.stream = null;
    }
  }

  stopMeter() {
    cancelAnimationFrame(this.meterTimer);
    this.meterTimer = null;
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
    this.audioContext?.close?.().catch(() => {});
    this.audioContext = null;
    this.onLevel(0);
  }

  #pickVoice() {
    const voices = window.speechSynthesis?.getVoices?.() ?? [];
    const wanted = String(this.options.voiceName ?? '').trim();
    if (wanted) {
      const exact = voices.find((voice) => voice.name === wanted || voice.voiceURI === wanted);
      if (exact) {
        this.voice = exact;
        return;
      }
    }
    const lang = String(this.options.lang).toLowerCase().replace('_', '-');
    const sameLang = (voice) => String(voice.lang ?? '').toLowerCase().replace('_', '-') === lang;
    const sameFamily = (voice) => String(voice.lang ?? '').toLowerCase().startsWith(lang.slice(0, 2));
    this.voice = voices.find((v) => sameLang(v) && /female|女|Xiaoxiao|Huihui|Yaoyao/i.test(v.name))
      ?? voices.find(sameLang)
      ?? voices.find(sameFamily)
      ?? null;
  }

  /** 播报一句话，resolve 于播报结束（或模拟结束）。 */
  speak(text) {
    this.stopSpeaking();
    this.stopMeter();
    this.speaking = true;
    this.onState(DIALOG.SPEAKING);

    const simulated = () => new Promise((resolve) => {
      const { simulateCharMs, simulateMinMs, simulateMaxMs } = this.options;
      const duration = Math.min(simulateMaxMs, Math.max(simulateMinMs, text.length * simulateCharMs));
      this.simulateTimer = window.setTimeout(() => {
        this.speaking = false;
        resolve();
      }, duration);
    });

    // 优先系统 TTS：WebView 里的 SpeechSynthesis 多数没有音色，实际不出声。
    // 音色名原样交给原生引擎解析；空字符串表示跟随系统默认中文音色。
    if (this.nativeTtsAvailable) {
      if (!this.nativeTts.speak(text, this.options.rate, this.options.voiceName)) return simulated();
      return new Promise((resolve) => {
        let settled = false;
        let timer = null;
        const finish = () => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          this.#nativeDone = null;
          this.speaking = false;
          resolve();
        };
        this.#nativeDone = finish;
        // 个别 ROM 不回调 onDone：给一个按字数的上限，保证状态机能恢复
        timer = window.setTimeout(finish, Math.min(60000, Math.max(2500, text.length * 260)) + 4000);
      });
    }

    if (!this.ttsSupported) return simulated();

    return new Promise((resolve) => {
      let settled = false;
      let started = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        this.speaking = false;
        clearTimeout(this.startGuard);
        clearTimeout(this.simulateTimer);
        resolve();
      };

      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = this.options.lang;
      utterance.rate = this.options.rate;
      utterance.pitch = 1.04;
      utterance.volume = this.options.volume;
      if (this.voice) utterance.voice = this.voice;

      utterance.onstart = () => {
        started = true;
        clearTimeout(this.startGuard);
      };
      utterance.onend = finish;
      utterance.onerror = finish;

      this.simulateTimer = window.setTimeout(finish, Math.min(20000, Math.max(2500, text.length * 260)) + 4000);
      this.startGuard = window.setTimeout(() => {
        // 浏览器没有可用语音时不会触发 onstart，按句长模拟，保持嘴型与状态机运行
        if (!started) finish();
      }, 900);

      try {
        window.speechSynthesis.speak(utterance);
      } catch {
        finish();
      }
    });
  }

  /** 原生 TTS 的完成回调（成功或失败都走这里）。 */
  #finishNative() {
    const finish = this.#nativeDone;
    this.#nativeDone = null;
    if (typeof finish === 'function') finish();
  }

  stopSpeaking() {
    this.speaking = false;
    clearTimeout(this.simulateTimer);
    if (this.#nativeDone) this.#finishNative();
    try {
      this.nativeTts?.stop?.();
    } catch {
      /* 原生桥不可用时忽略 */
    }
    if (this.ttsSupported) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        /* noop */
      }
    }
  }

  /** 开始一次收音，返回最终文本；不支持或失败返回 null。 */
  listen() {
    if (this.listening) return Promise.resolve(null);
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) return Promise.resolve(null);

    return new Promise((resolve) => {
      const recognition = new Recognition();
      this.recognition = recognition;
      recognition.lang = this.options.lang;
      recognition.interimResults = true;
      recognition.continuous = false;
      recognition.maxAlternatives = 1;

      let finalText = '';
      let done = false;
      const finish = (value) => {
        if (done) return;
        done = true;
        this.listening = false;
        this.recognition = null;
        this.stopMeter();
        clearTimeout(timeout);
        resolve(value);
      };

      recognition.onstart = () => {
        this.listening = true;
        this.onState(DIALOG.LISTENING);
      };
      recognition.onresult = (event) => {
        let interim = '';
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const result = event.results[i];
          if (result.isFinal) finalText += result[0].transcript;
          else interim += result[0].transcript;
        }
        if (interim) this.onPartial(interim);
      };
      recognition.onerror = () => finish(null);
      recognition.onend = () => {
        this.listening = false;
        finish(finalText.trim() || null);
      };

      const timeout = window.setTimeout(() => {
        try {
          recognition.stop();
        } catch {
          /* noop */
        }
        finish(finalText.trim() || null);
      }, 9000);

      try {
        this.startMeter();
        recognition.start();
      } catch {
        finish(null);
      }
    });
  }

  stopListening() {
    try {
      this.recognition?.stop();
    } catch {
      /* noop */
    }
  }
}
