/**
 * 持续聆听（原生 VAD）控制：开启后原生侧检测到说话会回调 __ghostVoice。
 * 这里只管理「什么时候该恢复监听」，具体识别由 main 交给 voice/actions。
 */
import { DIALOG } from '../core/protocol.js';

export function createVoiceWatch({ store, platform }) {
  function resume() {
    if (!store.get().settings.voiceWatch) return;
    if (store.get().dialog !== DIALOG.IDLE) return;
    setTimeout(() => platform.startVoiceWatch(), 700);
  }

  function start() {
    return platform.startVoiceWatch();
  }

  function stop() {
    platform.stopVoiceWatch();
  }

  return { resume, start, stop };
}
