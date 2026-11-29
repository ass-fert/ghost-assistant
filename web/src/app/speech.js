/**
 * 播报队列：把服务端逐句下发的 tts_speak 串行播放，维护 DIALOG.SPEAKING 状态，
 * 并在播报期间暂停原生 VAD、结束后恢复。
 *
 * 节奏收敛为固定策略：不再暴露「逐句间隔 / 模拟时长」等实现细节，
 * 无 TTS 时按字数 × 80ms 估算（下限 900ms、上限 6s）。
 */
import { DIALOG } from '../core/protocol.js';

const noop = () => {};
const SIMULATE_CHAR_MS = 80;
const SIMULATE_MIN_MS = 900;
const SIMULATE_MAX_MS = 6000;

export function createSpeechQueue({ store, avatar, voice, platform, onIdle = noop }) {
  const queue = [];
  let speaking = false;

  async function drain() {
    if (speaking) return;
    const next = queue.shift();
    if (!next) {
      store.set({ dialog: DIALOG.IDLE });
      return;
    }
    speaking = true;
    store.set({ dialog: DIALOG.SPEAKING });
    if (store.get().settings.voiceWatch) platform.stopVoiceWatch();
    avatar.setEmotion(next.emotion);

    if (next.autoSpeak) {
      avatar.setSpeaking(true);
      await voice.speak(next.text);
      avatar.setSpeaking(false);
    } else {
      // 免打扰 / 关闭自动播报：仍按句长推进状态机，让字幕有节奏
      const delay = Math.min(SIMULATE_MAX_MS, Math.max(SIMULATE_MIN_MS, next.text.length * SIMULATE_CHAR_MS));
      await new Promise((resolve) => setTimeout(resolve, delay));
    }

    speaking = false;
    if (queue.length) drain();
    else {
      if (store.get().dialog === DIALOG.SPEAKING) store.set({ dialog: DIALOG.IDLE });
      onIdle();
    }
  }

  function push(text, emotion, autoSpeak = store.get().settings.autoSpeak) {
    queue.push({ text, emotion, autoSpeak });
    drain();
  }

  return {
    push,
    get speaking() {
      return speaking;
    },
    get pending() {
      return queue.length;
    },
  };
}
