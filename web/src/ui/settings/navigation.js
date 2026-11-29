/**
 * 设置一级导航（纯数据 + 纯函数）。
 *
 * 一级只有 5 行：连接 / 助手 / 外观 / 高级 / 开发者。
 * 每行右侧的摘要由这里计算，便于单测；渲染在 index.js。
 */
export const CONNECTION_LABELS = Object.freeze({
  online: '已连接',
  connecting: '连接中',
  offline: '未连接',
});

export const PAGES = Object.freeze([
  { id: 'connection', icon: '🔗', title: '连接' },
  { id: 'assistant', icon: '🎙', title: '助手' },
  { id: 'appearance', icon: '🎨', title: '外观' },
  { id: 'advanced', icon: '⚙️', title: '高级' },
  { id: 'developer', icon: '🔒', title: '开发者' },
]);

const NETWORK_SHORT = { stable: '稳健', fast: '快速', weak: '弱网' };
const RETENTION_SHORT = { balanced: '标准', long: '长期', keep: '不清理' };
const LANG_SHORT = { 'zh-CN': '中文', 'en-US': 'English' };

export function pageOf(id) {
  return PAGES.find((page) => page.id === id) ?? null;
}

/** 从 ws 地址里取出 host；解析失败时原样返回，避免摘要空白。 */
export function hostOf(wsUrl) {
  try {
    return new URL(String(wsUrl ?? '')).host || '未配置';
  } catch {
    return String(wsUrl ?? '').trim() || '未配置';
  }
}

export function summaryOf(id, {
  settings = {},
  connection = 'offline',
  modelName = '',
  devLocked = true,
} = {}) {
  switch (id) {
    case 'connection': {
      const state = CONNECTION_LABELS[connection] ?? connection;
      if (settings.serverMode === 'builtin') return `${state} · 内置服务`;
      return `${state} · ${hostOf(settings.wsUrl)}`;
    }
    case 'assistant': {
      const speech = settings.autoSpeak ? '自动播报' : '仅字幕';
      const quiet = settings.quietHours ? ` · 免打扰 ${settings.quietHours}` : '';
      const wake = settings.voiceWatch ? '持续聆听' : '按键说话';
      return `${wake} · ${LANG_SHORT[settings.asrLang] ?? settings.asrLang} · ${speech}${quiet}`;
    }
    case 'appearance':
      return `${modelName || '默认形象'} · ${settings.keepAwake ? '屏幕常亮' : '自动息屏'}${settings.maintenance ? ' · 维护模式' : ''}`;
    case 'advanced':
      return `网络 ${NETWORK_SHORT[settings.networkPreset] ?? '稳健'} · 数据 ${RETENTION_SHORT[settings.retentionPreset] ?? '标准'}`;
    case 'developer':
      return devLocked ? '需要密码 · 参数 / 调试 / 日志' : '已解锁 · 参数 / 调试 / 日志';
    default:
      return '';
  }
}
