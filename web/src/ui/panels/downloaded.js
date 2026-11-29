/**
 * 下载面板适配器：把 ui_page 插件转换成 panel-host 认识的 Panel。
 *
 * 渲染走 ui-engine（JSON schema），schema 按 352 宽设计；全屏只是展开态。
 * 只通过 onAction(address) / can(address) 暴露设备能力，不把 store/home 交给 schema。
 */
import { renderUiPage } from '../../core/ui-engine.js';
import { canPluginAction, createPluginActionHandler, historyReader } from '../plugin-actions.js';

/**
 * @param {{ plugins: object, db: object }} deps
 * @returns {Array<object>} Panel 定义（source='downloaded'）
 */
export function downloadedPanels({ plugins, db } = {}) {
  const metas = plugins?.listPanels?.({ enabledOnly: false }) ?? [];
  return metas.map((meta) => ({
    id: meta.id,
    title: meta.title,
    icon: meta.icon,
    order: meta.order,
    source: 'downloaded',
    installedAt: meta.installedAt,
    enabled: meta.enabled !== false,
    async mount(ctx) {
      const schema = await plugins.getUiSchema(meta.id);
      const view = renderUiPage(schema, {
        getDevice: (id) => ctx.home?.get?.(id) ?? null,
        listDevices: () => ctx.home?.list?.() ?? [],
        can: (address) => canPluginAction(meta.permissions, address),
        onAction: createPluginActionHandler({
          home: ctx.home,
          permissions: meta.permissions,
          toast: ctx.toast,
        }),
        history: historyReader(db),
        toast: (message) => ctx.toast?.(message),
      });
      return {
        el: view.el,
        update: () => view.update(),
        destroy: () => view.destroy?.(),
      };
    },
  }));
}
