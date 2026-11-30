/**
 * 控制台标签登记表（纯数据）。
 *
 * 新增标签只需在数组里加一行，壳层不需要同步维护 TITLES / VIEWS 两份表；
 * 顺序即左侧导航顺序，第一项是默认标签。
 */
import { renderAdmin } from './admin.js';
import { renderAlerts } from './alerts.js';
import { renderData } from './data.js';
import { renderDevices } from './devices.js';
import { renderHistory } from './history.js';
import { renderMarket } from './market.js';
import { renderPlugins } from './plugins.js';

/**
 * 每个标签的渲染契约：
 *   render(ctx, host, nav) —— host 是尚未挂载的容器，nav = { switchTab, onCleanup, isCurrent }
 * 返回的函数与 nav.onCleanup 注册的函数等价。
 */
export const CONSOLE_TABS = Object.freeze([
  { id: 'history', title: '历史', eyebrow: '时间与历史', render: renderHistory },
  { id: 'alerts', title: '告警', eyebrow: '告警规则', render: renderAlerts },
  { id: 'devices', title: '设备', eyebrow: '设备目录', render: renderDevices },
  { id: 'plugins', title: '插件', eyebrow: '插件运行时', render: renderPlugins },
  { id: 'market', title: '市场', eyebrow: '插件市场', render: renderMarket },
  { id: 'data', title: '数据', eyebrow: '数据与备份', render: renderData },
  { id: 'admin', title: '后台', eyebrow: '局域网后台', render: renderAdmin },
]);

export const DEFAULT_TAB = CONSOLE_TABS[0].id;

export function tabOf(id) {
  return CONSOLE_TABS.find((tab) => tab.id === id) ?? null;
}
