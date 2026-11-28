/** 规则兜底：没有 LLM 或 LLM 失败时的意图匹配与设备操作。 */
import {
  DEFAULT_CATALOG,
  deviceLabel,
  findDeviceId,
  isHighRisk,
  isOn,
  listDevices,
} from '../devices/index.mjs';

export async function runRules(agent, text, ctx) {
  const utterance = String(text ?? '');
  const devices = listDevices(ctx);
  const byId = new Map(devices.map((device) => [device.deviceId, device]));
  const control = (deviceId, cmd, options) =>
    ruleControl(agent, ctx, byId.get(deviceId), deviceId, cmd, options);

  if (/晚安|睡觉|睡眠/.test(utterance)) {
    await control('light_living_01', { state: 'off' });
    await control('light_bed_01', { state: 'off' });
    await control('curtain_living_01', { state: 'closed', value: 0 });
    await control('ac_living_01', { state: 'on', value: 27 });
    return { speech: '晚安。灯都关了，空调调到 27 度，做个好梦。', emotion: 'happy', source: 'rule' };
  }
  if (/回家/.test(utterance)) {
    await control('light_living_01', { state: 'on', value: 70 });
    await control('ac_living_01', { state: 'on', value: 26 });
    await control('curtain_living_01', { state: 'open', value: 80 });
    return { speech: '欢迎回家，客厅已经准备好了。', emotion: 'happy', source: 'rule' };
  }
  if (/观影|看电影/.test(utterance)) {
    await control('light_living_01', { state: 'on', value: 18 });
    await control('curtain_living_01', { state: 'closed', value: 0 });
    await control('ac_living_01', { state: 'on', value: 25 });
    return { speech: '观影模式已开启，灯光调暗了。', emotion: 'happy', source: 'rule' };
  }
  if (/离家|出门/.test(utterance)) {
    await control('light_living_01', { state: 'off' });
    await control('light_bed_01', { state: 'off' });
    await control('ac_living_01', { state: 'off' });
    await control('curtain_living_01', { state: 'closed', value: 0 });
    return { speech: '已关闭灯光、空调和窗帘。路上小心。', emotion: 'neutral', source: 'rule' };
  }

  if (/温度|几度|室温|湿度|空气/.test(utterance)) {
    const sensor = byId.get('sensor_living_01') ?? devices.find((device) => device.deviceType === 'sensor') ?? {};
    const temp = Number(sensor?.value ?? 24.6).toFixed(1);
    const humidity = sensor?.extra?.humidity ?? 52;
    const ac = byId.get('ac_living_01');
    const acPart = ac && isOn(ac) ? `空调设在 ${Math.round(ac.value)} 度。` : '空调现在是关着的。';
    return { speech: `客厅 ${temp} 度，湿度 ${humidity}%。${acPart}`, emotion: 'neutral', source: 'rule' };
  }

  const deviceId = findDeviceId(utterance);
  if (deviceId) {
    const device = byId.get(deviceId) ?? DEFAULT_CATALOG.find((item) => item.deviceId === deviceId);
    const turningOn = /打开|开启|开一下|亮|启动|开/.test(utterance) && !/关/.test(utterance);
    const turningOff = /关掉|关闭|关上|熄|关/.test(utterance);

    if (isHighRisk(device)) {
      const ok = await control(deviceId, { state: 'unlocked' }, { awaitRisk: true });
      if (ok) {
        return { speech: '门锁已经打开了。注意安全，记得关好。', emotion: 'worried', source: 'rule' };
      }
      return null;
    }

    if (device?.deviceType === 'ac' && /度|温度/.test(utterance)) {
      const degree = Number((utterance.match(/(\d{2})/) ?? [])[1]);
      if (degree >= 16 && degree <= 30) {
        await control(deviceId, { state: 'on', value: degree });
        return { speech: `空调调到 ${degree} 度了。`, emotion: 'happy', source: 'rule' };
      }
    }

    if (turningOn) {
      const value = device?.value || (device?.deviceType === 'curtain' ? 60 : undefined);
      await control(deviceId, { state: 'on', ...(value ? { value } : {}) });
      return { speech: `已打开${deviceLabel(device)}。`, emotion: 'happy', source: 'rule' };
    }
    if (turningOff) {
      await control(deviceId, { state: 'off' });
      return { speech: `已关闭${deviceLabel(device)}。`, emotion: 'neutral', source: 'rule' };
    }
    return {
      speech: `${deviceLabel(device)}现在是${isOn(device) ? '开着的' : '关着的'}。`,
      emotion: 'neutral',
      source: 'rule',
    };
  }

  if (/你好|在吗|你是谁|名字/.test(utterance)) {
    return { speech: '我是幽灵，你的管家。灯、空调、窗帘，都可以交给我。', emotion: 'happy', source: 'rule' };
  }
  if (/笑话|无聊/.test(utterance)) {
    return {
      speech: '从前有个智能音箱，它最怕停电。因为一停电，它就失去了存在感。',
      emotion: 'happy',
      source: 'rule',
    };
  }
  if (/谢谢|辛苦/.test(utterance)) {
    return { speech: '不用谢，这是我该做的。', emotion: 'happy', source: 'rule' };
  }
  return {
    speech: '我在。你可以直接说「打开客厅灯」，或者试试「晚安」。',
    emotion: 'neutral',
    source: 'rule',
  };
}

async function ruleControl(agent, ctx, device, deviceId, cmd, options = {}) {
  const startedAt = Date.now();
  try {
    const accepted = await ctx.control?.(deviceId, cmd, options);
    agent.store.addAudit({
      tool: 'rule.control_device',
      args: { deviceId, cmd, riskLevel: isHighRisk(device) ? 'high' : 'low' },
      result: { accepted: accepted !== false },
      source: 'rule',
      durationMs: Date.now() - startedAt,
    });
    return accepted !== false;
  } catch (error) {
    agent.store.addAudit({
      tool: 'rule.control_device',
      args: { deviceId, cmd },
      result: { ok: false, error: error.message },
      source: 'rule',
      durationMs: Date.now() - startedAt,
    });
    return false;
  }
}
