/**
 * 确定性技能的定义（纯数据 + 纯函数）。
 *
 * 一条技能 = 触发词 / 槽位 / 步骤 / 风险，和告警 DSL 一样「可解析、可单测」：
 *   - triggers：命中即认为这是确定性意图，不再交给 LLM；
 *   - slots：需要从话里抽取的参数（目前只有 room）；
 *   - steps：按顺序执行的设备命令，全部经过 ctx.control（高风险会走屏幕确认）；
 *   - kind：'scene' 执行步骤；'query' 只读，speech 由函数生成。
 *
 * 这里不 import 任何业务模块：设备 ID 是固定的目录键，展示名由执行器从设备目录取。
 */

const pad = (value) => String(value).padStart(2, '0');

function weekdays(now) {
  return ['日', '一', '二', '三', '四', '五', '六'][now.getDay()];
}

export const SKILLS = Object.freeze([
  Object.freeze({
    id: 'scene.night',
    title: '晚安',
    kind: 'scene',
    triggers: [/晚安/, /睡觉/, /睡眠/],
    emotion: 'happy',
    speech: '晚安。灯都关了，空调调到 27 度，做个好梦。',
    steps: Object.freeze([
      Object.freeze({ deviceId: 'light_living_01', cmd: { state: 'off' } }),
      Object.freeze({ deviceId: 'light_bed_01', cmd: { state: 'off' } }),
      Object.freeze({ deviceId: 'curtain_living_01', cmd: { state: 'closed', value: 0 } }),
      Object.freeze({ deviceId: 'ac_living_01', cmd: { state: 'on', value: 27 } }),
    ]),
  }),
  Object.freeze({
    id: 'scene.home',
    title: '回家',
    kind: 'scene',
    triggers: [/回家/, /我回来了/],
    emotion: 'happy',
    speech: '欢迎回家，客厅已经准备好了。',
    steps: Object.freeze([
      Object.freeze({ deviceId: 'light_living_01', cmd: { state: 'on', value: 70 } }),
      Object.freeze({ deviceId: 'ac_living_01', cmd: { state: 'on', value: 26 } }),
      Object.freeze({ deviceId: 'curtain_living_01', cmd: { state: 'open', value: 80 } }),
    ]),
  }),
  Object.freeze({
    id: 'scene.movie',
    title: '观影',
    kind: 'scene',
    triggers: [/观影/, /看电影/],
    emotion: 'happy',
    speech: '观影模式已开启，灯光调暗了。',
    steps: Object.freeze([
      Object.freeze({ deviceId: 'light_living_01', cmd: { state: 'on', value: 18 } }),
      Object.freeze({ deviceId: 'curtain_living_01', cmd: { state: 'closed', value: 0 } }),
      Object.freeze({ deviceId: 'ac_living_01', cmd: { state: 'on', value: 25 } }),
    ]),
  }),
  Object.freeze({
    id: 'scene.leave',
    title: '离家',
    kind: 'scene',
    triggers: [/离家/, /出门/],
    exclude: [/出门带伞/],
    emotion: 'neutral',
    speech: '已关闭灯光、空调和窗帘。路上小心。',
    steps: Object.freeze([
      Object.freeze({ deviceId: 'light_living_01', cmd: { state: 'off' } }),
      Object.freeze({ deviceId: 'light_bed_01', cmd: { state: 'off' } }),
      Object.freeze({ deviceId: 'ac_living_01', cmd: { state: 'off' } }),
      Object.freeze({ deviceId: 'curtain_living_01', cmd: { state: 'closed', value: 0 } }),
    ]),
  }),
  Object.freeze({
    id: 'query.climate',
    title: '温湿度',
    kind: 'query',
    triggers: [/温度/, /几度/, /室温/, /湿度/, /空气/],
    slots: Object.freeze(['room']),
    emotion: 'neutral',
    speech({ slots, devices }) {
      const sensors = devices.filter((device) => device.deviceType === 'sensor');
      const sensor =
        sensors.find((device) => slots.room && device.room === slots.room) ?? sensors[0] ?? {};
      const temp = Number(sensor.value ?? 24.6).toFixed(1);
      const humidity = sensor.extra?.humidity ?? 52;
      const ac = devices.find((device) => device.deviceType === 'ac');
      const acPart = ac && ac.state === 'on' ? `空调设在 ${Math.round(Number(ac.value))} 度。` : '空调现在是关着的。';
      return `${slots.roomName ?? '客厅'} ${temp} 度，湿度 ${humidity}%。${acPart}`;
    },
  }),
  Object.freeze({
    id: 'query.time',
    title: '现在几点',
    kind: 'query',
    triggers: [/几点/, /现在时间/, /什么时候了/],
    emotion: 'neutral',
    speech({ now }) {
      return `现在是 ${pad(now.getHours())}:${pad(now.getMinutes())}。`;
    },
  }),
  Object.freeze({
    id: 'query.date',
    title: '今天几号',
    kind: 'query',
    triggers: [/几号/, /星期几/, /礼拜几/, /今天日期/],
    emotion: 'neutral',
    speech({ now }) {
      return `今天是 ${now.getFullYear()} 年 ${now.getMonth() + 1} 月 ${now.getDate()} 日，星期${weekdays(now)}。`;
    },
  }),
  Object.freeze({
    id: 'device.list',
    title: '设备清单',
    kind: 'query',
    triggers: [/有什么设备/, /有哪些设备/, /设备列表/, /都有什么/],
    emotion: 'neutral',
    speech({ devices }) {
      if (!devices.length) return '我这里还没有设备。';
      const lines = devices
        .slice(0, 8)
        .map((device) => `${device.name ?? device.deviceId}（${device.state === 'on' ? '开' : device.state === 'off' ? '关' : device.state ?? '未知'}）`);
      return `现在有 ${devices.length} 个设备：${lines.join('、')}。`;
    },
  }),
]);

export default SKILLS;
