/**
 * 插件权限模型（对应指南第十八步骤）。
 * 权限形如：
 *   mqtt:publish:home/light/#   主题前缀范围
 *   device:control:light_living_01  单个设备
 *   device:control:light            设备类型范围
 *   storage:read / storage:write
 *   tool:register
 *   network:connect:api.example.com 域名白名单
 *   device:register
 */

export const SCOPES = [
  'mqtt:publish',
  'mqtt:subscribe',
  'device:control',
  'device:register',
  'device:state',
  'tool:register',
  'storage:read',
  'storage:write',
  'network:connect',
  'alert:emit',
  'ui:panel',
];

export function parsePermission(text) {
  const parts = String(text).split(':');
  const scope = `${parts[0]}:${parts[1] ?? ''}`;
  const range = parts.slice(2).join(':') || '*';
  return { scope, range };
}

export function parsePermissions(list = []) {
  return list.map(parsePermission).filter((p) => SCOPES.includes(p.scope));
}

export function scopeAllowed(permissions, scope, target) {
  return permissions.some((p) => p.scope === scope && matchRange(p.range, target));
}

function matchRange(range, target) {
  if (!range || range === '*') return true;
  if (target === undefined || target === null) return false;
  const value = String(target);
  if (range.endsWith('#')) return value.startsWith(range.slice(0, -1));
  if (range.endsWith('*')) return value.startsWith(range.slice(0, -1));
  return value === range;
}

/**
 * 运行时统一入口：每次宿主调用都要过这里。
 * @returns {string|null} 拒绝原因，null 表示允许
 */
export function checkHostCall(plugin, method, args, { isHighRisk } = {}) {
  // 插件记录里存的是原始字符串（"network:connect:api.example.com"），
  // 这里统一归一化一次，调用方不需要记得先 parsePermissions。
  const perms = (plugin.permissions ?? []).map((p) => (typeof p === 'string' ? parsePermission(p) : p));
  const trust = plugin.trust ?? 'unsigned';
  const deny = (reason) => reason;

  switch (method) {
    case 'mqtt_publish':
      return scopeAllowed(perms, 'mqtt:publish', args?.topic) ? null : deny('缺少 mqtt:publish 权限或主题不在范围');
    case 'mqtt_subscribe':
      return scopeAllowed(perms, 'mqtt:subscribe', args?.topic) ? null : deny('缺少 mqtt:subscribe 权限或主题不在范围');
    case 'get_device_state':
      return scopeAllowed(perms, 'device:state', args?.deviceId) ? null : deny('缺少设备状态读取权限');
    case 'emit_state':
      return scopeAllowed(perms, 'device:state', args?.deviceId) ? null : deny('缺少状态上报权限');
    case 'register_device':
      return scopeAllowed(perms, 'device:register') ? null : deny('缺少 device:register 权限');
    case 'register_tool':
      return scopeAllowed(perms, 'tool:register') ? null : deny('缺少 tool:register 权限');
    case 'storage_get':
      return scopeAllowed(perms, 'storage:read') ? null : deny('缺少 storage:read 权限');
    case 'storage_set':
      return scopeAllowed(perms, 'storage:write') ? null : deny('缺少 storage:write 权限');
    case 'emit_alert':
      return scopeAllowed(perms, 'alert:emit') ? null : deny('缺少 alert:emit 权限');
    case 'net_open': {
      if (trust === 'unsigned') return deny('未签名插件不得联网');
      if (!scopeAllowed(perms, 'network:connect', args?.host)) return deny('域名不在插件授权范围');
      if (args?.protocol && !['https', 'wss'].includes(args.protocol)) return deny('只允许 TLS 连接');
      return null;
    }
    case 'device_control': {
      if (!scopeAllowed(perms, 'device:control', args?.deviceId)) return deny('缺少设备控制权限');
      if (trust !== 'official' && isHighRisk) return deny('自签名/未签名插件不得控制高风险设备');
      return null;
    }
    default:
      return deny(`未知宿主能力 ${method}`);
  }
}

export function describePermissions(permissions) {
  return (permissions ?? []).map((p) => {
    const { scope, range } = parsePermission(p);
    return range === '*' ? scope : `${scope}（${range}）`;
  });
}
