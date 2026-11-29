/**
 * 自带面板注册表（公共入口）。
 *
 * 自带面板随包发布、可停用 / 启用、不可卸载，不进安装与信任链、不跑 WASM；
 * 下载面板由 `panels/downloaded.js` 从插件管理器适配，两者共用面板栏。
 */
import { createHomePanel } from './home.js';

export { createHomePanel };
export { downloadedPanels } from './downloaded.js';
export { emptyPanelHtml, panelErrorHtml, railHtml, railLabel } from './rail.js';

/** 当前随包发布的 builtin 面板（顺序由 order 决定）。 */
export function builtinPanels() {
  return [createHomePanel()];
}
