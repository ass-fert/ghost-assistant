/**
 * 插件面板动作的权限回归（M2）：
 * ui:panel 只决定能否进栏，device:// 动作仍必须落在插件的 device:control / device:state 范围内。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  canPluginAction,
  createPluginActionHandler,
  deviceIdOf,
} from '../web/src/ui/plugin-actions.js';

test('deviceIdOf 只认 device:// 地址', () => {
  assert.equal(deviceIdOf('device://light_living_01/power'), 'light_living_01');
  assert.equal(deviceIdOf('state://light_living_01/state'), null);
  assert.equal(deviceIdOf('device://'), null);
  assert.equal(deviceIdOf(null), null);
});

test('canPluginAction 按设备范围判定，而不是只看 ui:panel', () => {
  const permissions = ['ui:panel', 'device:control:light_living_01'];
  assert.equal(canPluginAction(permissions, 'device://light_living_01/power'), true);
  assert.equal(canPluginAction(permissions, 'device://light_bed_01/power'), false);
  assert.equal(canPluginAction(['ui:panel'], 'device://light_living_01/power'), false);
  assert.equal(canPluginAction(['device:state:*'], 'device://light_living_01/power'), true);
  assert.equal(canPluginAction(permissions, 'history://light_living_01?field=value'), false);
  assert.equal(canPluginAction(null, 'device://light_living_01/power'), false);
});

test('canPluginAction 覆盖 state:// 绑定（否则开关/滑杆会被整节点跳过）', () => {
  assert.equal(canPluginAction(['device:state:light_bed_01'], 'state://light_bed_01/value'), true);
  assert.equal(canPluginAction(['device:control:*'], 'state://light_bed_01/state'), true, '控制权限隐含读取');
  assert.equal(canPluginAction(['device:state:light_living_01'], 'state://light_bed_01/state'), false, '范围不匹配');
  assert.equal(canPluginAction(['device:state:*'], 'state://light_bed_01/state'), true);
  assert.equal(canPluginAction([], 'state://light_bed_01/state'), false);
});

test('动作处理：有权限才调用 home，缺权限时只提示', async () => {
  const calls = [];
  const home = {
    get: (id) => (id === 'light_living_01' ? { deviceId: id, state: 'off', value: 0, extra: { name: '客厅主灯' } } : null),
    setPower: async (id, on) => calls.push(['power', id, on]),
    setValue: async (id, value) => calls.push(['value', id, value]),
  };
  const toasts = [];
  const toast = (message) => toasts.push(message);

  const allowed = createPluginActionHandler({
    home,
    permissions: ['device:control:light_living_01'],
    toast,
  });
  await allowed('device://light_living_01/power');
  assert.deepEqual(calls, [['power', 'light_living_01', true]], '关 → 开');

  await allowed('device://light_living_01/brightness', { value: 40 });
  assert.deepEqual(calls.at(-1), ['value', 'light_living_01', 40]);

  const denied = createPluginActionHandler({ home, permissions: ['ui:panel'], toast });
  await denied('device://light_living_01/power');
  assert.equal(calls.length, 2, '无权限不得触发控制');
  assert.match(toasts.at(-1), /没有该设备的控制权限/);
});

test('动作处理：设备不存在与未知指令都有反馈', async () => {
  const toasts = [];
  const home = { get: () => null, setPower: async () => {}, setValue: async () => {} };
  const handle = createPluginActionHandler({
    home,
    permissions: ['device:control:*'],
    toast: (message) => toasts.push(message),
  });
  await handle('device://ghost_device/power');
  assert.match(toasts.at(-1), /设备不存在/);

  const home2 = {
    get: () => ({ deviceId: 'light_living_01', state: 'on', value: 10, extra: { name: '客厅主灯' } }),
    setPower: async () => {},
    setValue: async () => {},
  };
  const handle2 = createPluginActionHandler({
    home: home2,
    permissions: ['device:control:*'],
    toast: (message) => toasts.push(message),
  });
  await handle2('device://light_living_01/play');
  assert.match(toasts.at(-1), /已提交插件指令/);
});
