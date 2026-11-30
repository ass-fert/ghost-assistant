/**
 * 设置模型（声明式，v3）。
 *
 * 这里只描述「有哪些设置、默认值是什么、取值范围多大」，不碰 DOM，也不产生副作用：
 *   - 每个字段属于一个分区（section），`scope` 区分「常用」与「开发者选项」；
 *   - `group` 决定二级页归属：连接 / 助手 / 外观 / 高级 / 开发者；
 *   - 新增可调参数时只改这一份表，设置面板、默认值与校验会同时生效；
 *   - 参数如何真正作用于运行时，由 app/runtime-presets.js 与组合根统一接线。
 *
 * 约定：字段 key 会被持久化到 localStorage，修改 key 等同于丢弃老用户的值，请保持不变。
 * v3 相对 v2：设置收敛为 21 项常用 + 3 项开发者；删除纯实现细节，新增语音（本地/在线音色）、免打扰、网络预设。
 */

/** 设置结构版本：结构变化时递增，便于将来做迁移。 */
export const SETTINGS_VERSION = 3;

const switchField = (key, label, hint, def) => ({
  key, label, hint, type: 'switch', default: Boolean(def),
});

const rangeField = (key, label, hint, def, min, max, step, unit = '') => ({
  key, label, hint, type: 'range', default: def, min, max, step, unit,
});

const selectField = (key, label, hint, def, options, extra = {}) => ({
  key, label, hint, type: 'select', default: def,
  options: options.map(([value, text]) => ({ value, label: text })),
  ...extra,
});

const textField = (key, label, hint, def, extra = {}) => ({
  key, label, hint, type: 'text', default: def, ...extra,
});

/** 起止时间用一个字段存成 "HH:MM-HH:MM"，空串表示关闭。 */
const timeRangeField = (key, label, hint, def) => ({
  key, label, hint, type: 'timerange', default: def,
});

/**
 * 全部设置分区。
 * scope=basic 的字段出现在日常设置；scope=developer 的字段收进开发者区。
 */
export const SETTING_SECTIONS = Object.freeze([
  {
    id: 'connection',
    title: '连接',
    scope: 'basic',
    group: 'connection',
    hint: '平板通过 WebSocket 连到服务端；令牌与地址分开保存，界面只显示令牌尾号。',
    fields: [
      selectField('serverMode', '服务来源', '内置服务由本机托管；远程服务连接局域网里的服务端', 'remote', [
        ['builtin', '内置服务'],
        ['remote', '远程服务'],
      ]),
      textField('wsUrl', '服务器地址', '不含令牌，形如 ws://192.168.1.10:8899/ws', ''),
      textField('wsToken', '访问令牌', '保存在本机；留空表示不修改，界面只显示尾号', ''),
    ],
  },
  {
    id: 'dialogue',
    title: '对话',
    scope: 'basic',
    group: 'assistant',
    hint: '影响每一次对话的播报方式，改动立即生效。',
    fields: [
      switchField('autoSpeak', '自动播报', 'TTS 与嘴型同步；免打扰时段内自动静音', true),
      switchField('subtitles', '字幕', '在底部保留对话记录', true),
      selectField('subtitleSize', '字幕字号', '平板离得远时调大', 'medium', [
        ['small', '小'],
        ['medium', '中'],
        ['large', '大'],
      ]),
      timeRangeField('quietHours', '免打扰时段', '只留字幕不播报；留空表示关闭', '22:00-07:00'),
    ],
  },
  {
    id: 'voice',
    title: '语音',
    scope: 'basic',
    group: 'assistant',
    hint: '唤醒、识别与合成；本地音色来自设备语音包，在线音色由服务端合成。',
    fields: [
      switchField('voiceWatch', '持续聆听', '原生 VAD 检测到说话后自动识别', false),
      selectField('asrLang', '识别语言', 'SpeechRecognition.lang', 'zh-CN', [
        ['zh-CN', '中文（普通话）'],
        ['en-US', 'English'],
      ]),
      rangeField('micLevelThreshold', '麦克风灵敏度', '超过该电平点亮「正在说话」', 0.09, 0.02, 0.5, 0.01),
      selectField('ttsSource', '播报音色', '本地离线优先；在线由服务端合成，失败自动回退本地', 'local', [
        ['local', '本地（系统 TTS）'],
        ['online', '在线（OpenAI 兼容）'],
      ]),
      selectField('ttsVoice', '本地音色', '设备系统 TTS 音色；自动时用系统默认中文音色', '', [], {
        optionsFrom: 'ttsVoices',
        autoLabel: '自动（系统默认中文音色）',
      }),
      textField('ttsOnlineVoice', '在线音色', '服务商音色名，如 alloy / nova / longxiaochun', 'alloy', {
        suggestions: [
          'alloy', 'echo', 'fable', 'onyx', 'nova', 'shimmer', 'ash', 'coral', 'sage', 'verse',
          'longxiaochun', 'longxiaoxia', 'alex', 'anna', 'bella',
        ],
      }),
      rangeField('ttsRate', '语速', '1.0 为系统默认', 1, 0.6, 1.6, 0.05, '×'),
      rangeField('ttsVolume', '音量', '只影响本机播报', 1, 0, 1, 0.05, '×'),
    ],
  },
  {
    id: 'appearance',
    title: '外观',
    scope: 'basic',
    group: 'appearance',
    hint: '形象与平板日常；主题将在后续版本加入。',
    fields: [
      selectField('avatarSize', '形象大小', '形象相对屏幕的高度', 'medium', [
        ['small', '小'],
        ['medium', '中'],
        ['large', '大'],
      ]),
      switchField('keepAwake', '屏幕常亮', '浏览者在前台时保持唤醒', false),
      switchField('maintenance', '维护模式', '夜间降低动效与亮度', false),
    ],
  },
  {
    id: 'advanced',
    title: '高级',
    scope: 'basic',
    group: 'advanced',
    hint: '网络与数据策略按预设收敛，避免把实现细节摊给家人。',
    fields: [
      selectField('networkPreset', '网络预设', '重连退避、心跳与超时的组合', 'stable', [
        ['stable', '稳健'],
        ['fast', '快速'],
        ['weak', '弱网'],
      ]),
      selectField('retentionPreset', '数据保留', '原始时序与小时聚合的保留策略', 'balanced', [
        ['balanced', '标准（30 天 / 1 年）'],
        ['long', '长期（90 天 / 3 年）'],
        ['keep', '不自动清理'],
      ]),
      switchField('sensorSimulation', '演示传感器', '关闭后不再产生演示温湿度', true),
    ],
  },
  {
    id: 'avatar-tuning',
    title: '形象微调',
    scope: 'developer',
    group: 'developer',
    hint: '浏览器端 Live2D 的待机幅度、嘴型与眨眼；原生渲染由 Android 外壳负责。',
    fields: [
      rangeField('idleAmplitude', '待机动作幅度', '整体摆头/呼吸的倍数', 1, 0.2, 2, 0.05, '×'),
      rangeField('mouthGain', '嘴型增益', '开口幅度倍数', 0.85, 0, 1.5, 0.05, '×'),
      switchField('blink', '自动眨眼', '模型没有 EyeBlink 时用曲线兜底', true),
    ],
  },
]);

/** 所有字段的扁平列表（顺序即渲染顺序）。 */
export const SETTING_FIELDS = Object.freeze(
  SETTING_SECTIONS.flatMap((section) => section.fields.map((field) => ({ ...field, sectionId: section.id }))),
);

const FIELD_BY_KEY = new Map(SETTING_FIELDS.map((field) => [field.key, field]));

/** 按 scope 取分区（basic = 日常设置，developer = 开发者区）。 */
export function sectionsOf(scope) {
  return SETTING_SECTIONS.filter((section) => section.scope === scope);
}

/** 按二级页取分区（连接 / 助手 / 外观 / 高级 / 开发者）。 */
export function sectionsOfGroup(group) {
  return SETTING_SECTIONS.filter((section) => section.group === group);
}

export function fieldOf(key) {
  return FIELD_BY_KEY.get(key) ?? null;
}

/** 某个 key 的选项中文名（导航摘要、日志用）。 */
export function labelOfOption(key, value) {
  const field = FIELD_BY_KEY.get(key);
  return field?.options?.find((option) => option.value === value)?.label ?? String(value ?? '');
}

/** 默认设置：完全由 schema 推导，避免默认值散落两处。 */
export function defaultSettings() {
  const out = {};
  for (const field of SETTING_FIELDS) out[field.key] = field.default;
  return out;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

const CLOCK_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const TIME_RANGE_RE = /^((?:[01]\d|2[0-3]):[0-5]\d)-((?:[01]\d|2[0-3]):[0-5]\d)$/;

function normalizeField(field, raw) {
  if (raw === undefined || raw === null) return field.default;
  switch (field.type) {
    case 'switch':
      return raw === true || raw === 'true' || raw === 1 || raw === '1';
    case 'range':
    case 'number': {
      const numeric = Number(raw);
      if (!Number.isFinite(numeric)) return field.default;
      const min = Number.isFinite(field.min) ? field.min : -Number.MAX_VALUE;
      const max = Number.isFinite(field.max) ? field.max : Number.MAX_VALUE;
      let value = clamp(numeric, min, max);
      const step = Number(field.step);
      // 对齐步长（以 min 为基准），避免滑杆出现 0.30000000000000004 这类值
      if (Number.isFinite(step) && step > 0) {
        const base = Number.isFinite(field.min) ? field.min : 0;
        value = base + Math.round((value - base) / step) * step;
        value = clamp(Number(value.toFixed(6)), min, max);
      }
      return value;
    }
    case 'select': {
      const value = String(raw);
      // 动态选项（例如系统 TTS 音色）无法在 schema 里穷举，只做长度与空值校验
      if (field.optionsFrom) return value.slice(0, 128);
      return field.options?.some((option) => option.value === value) ? value : field.default;
    }
    case 'timerange': {
      const value = String(raw).trim();
      if (value === '') return '';
      return TIME_RANGE_RE.test(value) ? value : field.default;
    }
    case 'text':
    default:
      return String(raw).slice(0, 2048);
  }
}

/**
 * 归一化任意来源的设置（localStorage / 导入 / 旧版本）：
 * 未知字段丢弃、越界值夹紧、类型不符回退默认值；已知的模型字段原样透传。
 */
export function normalizeSettings(raw = {}) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const out = defaultSettings();
  for (const field of SETTING_FIELDS) out[field.key] = normalizeField(field, source[field.key]);
  for (const key of ['modelId', 'modelUrl']) {
    if (source[key] !== undefined && source[key] !== null) out[key] = String(source[key]);
  }
  return out;
}

/** 判断某个 key 是否属于开发者选项（调试动作会用到）。 */
export function isDeveloperKey(key) {
  const field = FIELD_BY_KEY.get(key);
  if (!field) return false;
  return SETTING_SECTIONS.find((section) => section.id === field.sectionId)?.scope === 'developer';
}

/** 拆解 "HH:MM-HH:MM"；关闭或格式非法返回 null。 */
export function parseTimeRange(value) {
  const match = TIME_RANGE_RE.exec(String(value ?? '').trim());
  if (!match) return null;
  return { start: match[1], end: match[2] };
}

/** 组装时间区间；任一端非法返回 ''（表示关闭）。 */
export function formatTimeRange(start, end) {
  const left = String(start ?? '').trim();
  const right = String(end ?? '').trim();
  if (!CLOCK_RE.test(left) || !CLOCK_RE.test(right) || left === right) return '';
  return `${left}-${right}`;
}
