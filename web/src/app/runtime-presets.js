/**
 * 设置 → 运行时参数的映射（纯函数，唯一出口）。
 *
 * 组合根只调用这里的函数，不再自行解释设置的数值含义；
 * 这样「网络预设」「数据保留」「形象大小」等收敛项只有一处真相，
 * 单测也不必启动浏览器。
 */
import { inQuietHours } from '../shared/time.js';

/** 网络预设：重连退避、心跳与超时的组合。 */
export const NETWORK_PRESETS = Object.freeze({
  stable: Object.freeze({
    connectTimeoutMs: 8000,
    heartbeatMs: 20000,
    watchdogMs: 45000,
    reconnectBaseMs: 1000,
    reconnectMaxMs: 10000,
  }),
  fast: Object.freeze({
    connectTimeoutMs: 5000,
    heartbeatMs: 10000,
    watchdogMs: 25000,
    reconnectBaseMs: 500,
    reconnectMaxMs: 5000,
  }),
  weak: Object.freeze({
    connectTimeoutMs: 15000,
    heartbeatMs: 30000,
    watchdogMs: 75000,
    reconnectBaseMs: 2000,
    reconnectMaxMs: 30000,
  }),
});

/** 数据保留预设：原始天数是聚合天数的一部分，关闭清理时只保留上限。 */
export const RETENTION_PRESETS = Object.freeze({
  balanced: Object.freeze({ rawDays: 30, aggregateDays: 365, pruneOnStart: true }),
  long: Object.freeze({ rawDays: 90, aggregateDays: 1095, pruneOnStart: true }),
  keep: Object.freeze({ rawDays: 90, aggregateDays: 1095, pruneOnStart: false }),
});

/** 形象大小三档 → 渲染高度占比。 */
export const AVATAR_SCALES = Object.freeze({ small: 0.8, medium: 0.945, large: 1.06 });

/** 已收敛为固定值的实现细节（不再暴露给用户）。 */
export const SANDBOX_TIMEOUT_MS = 800;
export const ALERTS_TICK_MS = 5000;
export const ALERT_TOAST_MS = 5200;
export const SENSOR_INTERVAL_MS = 15000;
export const SIMULATE_CHAR_MS = 80;

export function timingOf(settings = {}) {
  return { ...(NETWORK_PRESETS[settings.networkPreset] ?? NETWORK_PRESETS.stable) };
}

export function retentionOf(settings = {}) {
  const preset = RETENTION_PRESETS[settings.retentionPreset] ?? RETENTION_PRESETS.balanced;
  return {
    rawDays: preset.rawDays,
    aggregateDays: preset.aggregateDays,
    pruneOnStart: preset.pruneOnStart,
  };
}

export function avatarTuningOf(settings = {}) {
  return {
    idleAmplitude: settings.idleAmplitude,
    mouthGain: settings.mouthGain,
    blink: settings.blink,
    // 维护模式不再单独暴露衰减系数：固定 0.35，由 maintenance 开关整体控制
    maintenanceDamping: 0.35,
    avatarScale: AVATAR_SCALES[settings.avatarSize] ?? AVATAR_SCALES.medium,
  };
}

export function voiceOptionsOf(settings = {}) {
  return {
    source: settings.ttsSource === 'online' ? 'online' : 'local',
    lang: settings.asrLang,
    voiceName: settings.ttsVoice ?? '',
    onlineVoice: settings.ttsOnlineVoice ?? '',
    rate: settings.ttsRate,
    volume: settings.ttsVolume,
    simulateCharMs: SIMULATE_CHAR_MS,
    simulateMinMs: 900,
    simulateMaxMs: 6000,
  };
}

export function sensorOptionsOf(settings = {}) {
  return {
    sensorIntervalMs: SENSOR_INTERVAL_MS,
    sensorSimulation: settings.sensorSimulation !== false,
  };
}

export function alertOptionsOf() {
  return { alertsTickMs: ALERTS_TICK_MS, alertToastMs: ALERT_TOAST_MS };
}

/** 免打扰时段内只留字幕：autoSpeak 关闭，但对话照常。 */
export function shouldAutoSpeak(settings = {}, now = new Date()) {
  return Boolean(settings.autoSpeak) && !inQuietHours(now, settings.quietHours);
}

/** 字幕字号 → body class（CSS 只认 class，不认设置 key）。 */
export function subtitleClass(size) {
  return size === 'small' ? 'subtitle-small' : size === 'large' ? 'subtitle-large' : '';
}

/** 设置项是否需要在客户端触发重连（仅地址与令牌）。 */
export function isConnectionSetting(key) {
  return key === 'wsUrl' || key === 'wsToken';
}
