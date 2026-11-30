/**
 * 协议常量与规范化工具。
 * 对应《API 规范》第四章 WebSocket 事件、第二章设备实体。
 */

export const UPLINK = Object.freeze({
  WAKE_UP: 'wake_up',
  ASR_RESULT: 'asr_result',
  DEVICE_STATE: 'device_state',
  RISK_CONFIRM: 'risk_confirm',
  LIVE2D_TAP: 'live2d_tap',
  ALERT: 'alert',
  TOOL_RESULT: 'tool_result',
  ADMIN_RESPONSE: 'admin_response',
  TTS_STATUS: 'tts_status',
  TTS_CONFIG: 'tts_config',
  TTS_TEST: 'tts_test',
  TTS_SYNTH: 'tts_synth',
});

export const DOWNLINK = Object.freeze({
  TTS_SPEAK: 'tts_speak',
  LIVE2D_MOTION: 'live2d_motion',
  LIVE2D_PARAM: 'live2d_param',
  DEVICE_CONTROL: 'device_control',
  DIALOG_STATE: 'dialog_state',
  ADMIN_REQUEST: 'admin_request',
  TOOL_CALL: 'tool_call',
});

export const DIALOG = Object.freeze({
  IDLE: 'IDLE',
  LISTENING: 'LISTENING',
  THINKING: 'THINKING',
  SPEAKING: 'SPEAKING',
});

export const EMOTION = Object.freeze({
  NEUTRAL: 'neutral',
  HAPPY: 'happy',
  WORRIED: 'worried',
  ALERT: 'alert',
});

export const EMOTION_MOTION = Object.freeze({
  neutral: 'idle',
  happy: 'nod',
  worried: 'tilt',
  alert: 'surprise',
});

/** 设备实体按规范字段序序列化，附带本地展示元数据。 */
export function toEntity(device) {
  return {
    type: 'device_state',
    deviceId: device.deviceId,
    deviceType: device.deviceType,
    adapter: device.adapter,
    room: device.room,
    online: device.online,
    state: device.state,
    value: device.value,
    unit: device.unit,
    capabilities: device.capabilities,
    timestamp: Date.now(),
    extra: {
      name: device.extra?.name ?? device.deviceId,
      riskLevel: device.extra?.riskLevel ?? 'low',
    },
  };
}

export function parseMessage(raw) {
  try {
    const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!data || typeof data.type !== 'string') return null;
    return data;
  } catch {
    return null;
  }
}
