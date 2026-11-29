/**
 * 插件页面共用的动作与查询（全屏插件页与 352 面板栏共用）。
 *
 * 安全口径：ui:panel 只决定「能否进栏」，不替代 device:control / device:state；
 * 每个 device:// 动作都要用插件自己的 permissions 再过一次范围校验。
 */
import { parsePermissions, scopeAllowed } from '../core/plugins/index.js';
import { BUCKET_MS, RANGE_MS } from '../shared/time.js';

export function deviceIdOf(address) {
  if (!String(address ?? '').startsWith('device://')) return null;
  const deviceId = String(address).slice('device://'.length).split('/')[0];
  return deviceId || null;
}

/** 插件是否有权读写该地址（device:// 动作 / state:// 绑定）。 */
export function canPluginAction(permissions, address) {
  const value = String(address ?? '');
  const perms = parsePermissions(permissions ?? []);
  const deviceId = value.startsWith('state://')
    ? value.slice('state://'.length).split('/')[0]
    : deviceIdOf(value);
  if (!deviceId) return false;
  return scopeAllowed(perms, 'device:control', deviceId)
    || scopeAllowed(perms, 'device:state', deviceId);
}

async function queryHistory(db, address) {
  const match = /^history:\/\/([^?]+)\?(.*)$/.exec(String(address ?? ''));
  if (!match) throw new Error('history 地址不合法');
  if (!db?.querySensor) throw new Error('历史数据不可用');
  const [, deviceId, query] = match;
  const params = new URLSearchParams(query);
  const field = params.get('field') ?? 'value';
  const range = params.get('range') ?? '24h';
  const agg = params.get('agg') ?? 'raw';
  const to = Date.now();
  const from = to - (RANGE_MS[range] ?? RANGE_MS['24h']);
  return db.querySensor({ deviceId, field, from, to, agg, bucketMs: BUCKET_MS['24h'] });
}

/**
 * 把 uiSchema 的 device:// 动作翻译成家居控制。
 * @returns {(address:string, payload?:object)=>Promise<void>}
 */
export function createPluginActionHandler({ home, permissions, toast } = {}) {
  return async function handle(address, payload) {
    if (!deviceIdOf(address)) return;
    if (!canPluginAction(permissions, address)) {
      toast?.('插件没有该设备的控制权限');
      return;
    }
    const [deviceId, command] = String(address).slice('device://'.length).split('/');
    const device = home?.get?.(deviceId);
    if (!device) {
      toast?.('设备不存在');
      return;
    }
    if (command === 'power') {
      await home.setPower(deviceId, !['on', 'open'].includes(device.state));
      return;
    }
    if (command === 'brightness' || command === 'temperature') {
      await home.setValue(deviceId, Number(payload?.value ?? device.value));
      return;
    }
    toast?.('已提交插件指令');
  };
}

/** ui-engine 需要的 ctx.history：把 history:// 地址转成 db 查询。 */
export function historyReader(db) {
  return (address) => queryHistory(db, address);
}
