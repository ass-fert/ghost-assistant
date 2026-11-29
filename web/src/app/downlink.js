/**
 * WebSocket 下行分发：把协议事件映射到形象、家居、播报、插件与后台 RPC。
 * 不直接持有任何单例，依赖由 main.js 注入。
 */
import { DOWNLINK, EMOTION, UPLINK } from '../core/protocol.js';
import { shouldAutoSpeak } from './runtime-presets.js';

const GREETING_INTERVAL_MS = 10 * 60 * 1000;

export function createDownlinkHandler({
  store,
  avatar,
  home,
  plugins,
  client,
  speech,
  chat,
  toast,
  logs = null,
  onAdminRequest = () => {},
}) {
  return function handle(message) {
    switch (message.type) {
      case DOWNLINK.TTS_SPEAK: {
        if (message.meta?.greeting) {
          const last = Number(localStorage.getItem('ghost.lastGreeting') ?? 0);
          if (Date.now() - last < GREETING_INTERVAL_MS) break;
          localStorage.setItem('ghost.lastGreeting', String(Date.now()));
        }
        chat.push('assistant', message.text, { kind: 'tts' });
        const emotion = message.emotion ?? EMOTION.NEUTRAL;
        avatar.setEmotion(emotion);
        if (emotion === 'happy') avatar.playMotion('nod');
        else if (emotion === 'worried') avatar.playMotion('tilt');
        else if (emotion === 'alert') avatar.playMotion('surprise');
        speech.push(message.text, emotion, shouldAutoSpeak(store.get().settings));
        break;
      }

      case DOWNLINK.LIVE2D_MOTION:
        avatar.playMotion(message.motionId);
        break;

      case DOWNLINK.LIVE2D_PARAM:
        avatar.setParam(message.key, message.value);
        break;

      case DOWNLINK.DEVICE_CONTROL:
        home.applyRemote(message).then((result) => {
          if (!result.ok && result.reason !== '用户取消') toast(`指令未执行：${result.reason}`, 'warn');
        });
        break;

      case DOWNLINK.DIALOG_STATE:
        if (!speech.speaking) store.set({ dialog: message.state });
        break;

      case DOWNLINK.ADMIN_REQUEST:
        onAdminRequest(message);
        break;

      case DOWNLINK.TOOL_CALL:
        plugins.callTool(message.name, message.args ?? {})
          .then((result) => client.send({ type: UPLINK.TOOL_RESULT, toolCallId: message.toolCallId, result }))
          .catch((error) => {
            logs?.error('plugin', '工具调用失败', { tool: message.name, error: error.message });
            client.send({
              type: UPLINK.TOOL_RESULT,
              toolCallId: message.toolCallId,
              error: error.message,
            });
          });
        break;

      default:
        logs?.warn('ws', '未知下行消息', { type: message.type });
    }
  };
}
