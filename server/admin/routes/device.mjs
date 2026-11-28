/** 设备控制：校验 ID / 状态 / 数值后转发给平板端。 */
import { fail, readJson } from '../http.mjs';

export async function deviceRoutes(ctx, req, res, _url, path) {
  if (path !== '/api/device/control') return false;
  const body = await readJson(req, 1024 * 1024);
  const deviceId = String(body.deviceId ?? '').trim();
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(deviceId)) {
    fail(res, 400, 'BAD_DEVICE_ID', '设备 ID 不合法');
    return true;
  }
  const cmd = body.cmd && typeof body.cmd === 'object' ? { ...body.cmd } : { state: body.state };
  const allowedStates = ['on', 'off', 'open', 'closed', 'locked', 'unlocked'];
  if (!allowedStates.includes(String(cmd.state))) {
    fail(res, 400, 'BAD_CMD', '目标状态不合法');
    return true;
  }
  if (cmd.value !== undefined && cmd.value !== null && cmd.value !== '') {
    const value = Number(cmd.value);
    if (!Number.isFinite(value) || value < 0 || value > 100) {
      fail(res, 400, 'BAD_VALUE', '数值必须在 0-100 之间');
      return true;
    }
    cmd.value = value;
  } else {
    delete cmd.value;
  }
  await ctx.rpcRoute(res, 'device.control', { deviceId, cmd });
  return true;
}
