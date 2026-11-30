/**
 * 控制台 · 插件：面板管理、安装/启停/卸载/权限、WASM 工具试跑、ui_page 全屏页。
 */
import { renderUiPage } from '../../core/ui-engine.js';
import { h } from '../../shared/dom.js';
import {
  canPluginAction,
  createPluginActionHandler,
  historyReader,
} from '../../ui/plugin-actions.js';
import { createPanelManager } from './panels.js';

const TRUST_LABEL = {
  official: ['官方签名', 'ok'],
  self_signed: ['自签名', 'warn'],
  unsigned: ['未签名', 'danger'],
};

export async function renderPlugins({ db, home, plugins, ui, panels }, body, nav) {
  if (!plugins) {
    body.append(h('div', { class: 'empty', text: '插件运行时未就绪' }));
    return null;
  }
  const pane = h('div', { class: 'pane' });
  const list = h('div', { class: 'pane' });
  let manager = null;

  /** 插件增删会改变面板栏；控制台自己的面板列表也要同步重画。 */
  async function syncPanels() {
    await panels?.refresh?.();
    manager?.redraw();
  }

  const devmode = Boolean(await db?.getConfig('devmode', false));
  const devToggle = h('button', { class: 'switch', type: 'button', role: 'switch', 'aria-checked': String(devmode) });
  devToggle.addEventListener('click', async () => {
    const next = devToggle.getAttribute('aria-checked') !== 'true';
    devToggle.disabled = true;
    try {
      await db?.setConfig({ devmode: next });
      devToggle.setAttribute('aria-checked', String(next));
      ui?.toast(next ? '开发者模式已开启，可安装未签名插件' : '开发者模式已关闭');
    } catch (error) {
      ui?.toast(`保存失败：${error.message}`, 'warn', 5000);
    } finally {
      devToggle.disabled = false;
    }
  });

  const fileInput = h('input', { type: 'file', accept: '.zip', style: 'display:none' });
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    try {
      ui?.toast('正在校验并安装…');
      const record = await plugins.installFile(file);
      ui?.toast(`已安装 ${record.name} v${record.version}`);
      await syncPanels();
      renderList();
    } catch (error) {
      ui?.toast(`安装失败：${error.message}`, 'warn', 5200);
    } finally {
      fileInput.value = '';
    }
  });

  const installDemo = h('button', {
    class: 'mini-btn', type: 'button', text: '安装示例插件', onclick: async () => {
      try {
        const response = await fetch('./plugins/demo-night.zip');
        const buffer = await response.arrayBuffer();
        const record = await plugins.installBuffer(buffer, { source: 'demo-night.zip' });
        ui?.toast(`已安装 ${record.name} v${record.version}`);
        await syncPanels();
        renderList();
      } catch (error) {
        ui?.toast(`安装失败：${error.message}`, 'warn', 5200);
      }
    },
  });

  function trustBadge(record) {
    const [label, tone] = TRUST_LABEL[record.trust] ?? ['未知', 'muted'];
    return h('span', { class: `badge ${tone}`, text: label });
  }

  async function openPluginPage(record) {
    try {
      const schema = await plugins.getUiSchema(record.id);
      const page = renderUiPage(schema, {
        getDevice: (id) => home.get(id),
        listDevices: () => home.list(),
        // ui:panel 只决定能否进栏；数据能力仍按插件自己的权限范围判定
        can: (address) => canPluginAction(record.permissions, address),
        onAction: createPluginActionHandler({
          home,
          permissions: record.permissions,
          toast: (message) => ui?.toast(message),
        }),
        history: historyReader(db),
        toast: (message) => ui?.toast(message),
      });
      body.innerHTML = '';
      body.append(
        h('div', { class: 'pane-row' },
          h('button', { class: 'mini-btn', type: 'button', text: '← 返回', onclick: () => nav.switchTab('plugins') }),
          h('span', { class: 'badge ok', text: 'ui_page' }),
          h('span', { class: 'pane-note', text: record.name })),
        page.el,
      );
      nav.onCleanup(page.destroy);
    } catch (error) {
      ui?.toast(`打开失败：${error.message}`, 'warn', 5000);
    }
  }

  function renderList() {
    list.innerHTML = '';
    const records = plugins.list();
    if (!records.length) list.append(h('div', { class: 'empty', text: '还没有插件，试试安装示例插件' }));
    for (const record of records) {
      const toggle = h('button', { class: 'switch', type: 'button', role: 'switch', 'aria-checked': String(record.enabled) });
      toggle.addEventListener('click', async () => {
        toggle.disabled = true;
        try {
          await plugins.setEnabled(record.id, !record.enabled);
          await syncPanels();
          renderList();
        } catch (error) {
          ui?.toast(`切换失败：${error.message}`, 'warn', 5000);
          toggle.disabled = false;
        }
      });
      const actions = h('div', { class: 'item-actions' });
      if (record.type === 'ui_page') {
        actions.append(h('button', { class: 'mini-btn', type: 'button', text: '打开', onclick: () => openPluginPage(record) }));
      }
      if (record.manifest?.entry?.wasm) {
        actions.append(h('button', {
          class: 'mini-btn', type: 'button', text: '测试工具', onclick: async () => {
            try {
              const tool = record.manifest.tools?.[0];
              if (!tool) throw new Error('该插件没有注册工具');
              const result = await plugins.callTool(`${record.id}.${tool.name}`, {});
              ui?.toast(`工具返回：${JSON.stringify(result)}`);
            } catch (error) {
              ui?.toast(`调用失败：${error.message}`, 'warn', 5000);
            }
          },
        }));
      }
      actions.append(h('button', {
        class: 'mini-btn danger', type: 'button', text: '卸载', onclick: async () => {
          try {
            await plugins.uninstall(record.id);
            await syncPanels();
            renderList();
          } catch (error) {
            ui?.toast(`卸载失败：${error.message}`, 'warn', 5000);
          }
        },
      }));
      list.append(h('div', { class: 'item' },
        h('div', { class: 'item-main' },
          h('div', { class: 'item-title' }, `${record.name} `, h('span', { class: 'badge muted', text: `v${record.version}` }), ' ', trustBadge(record)),
          h('div', { class: 'item-sub', text: `${record.id} · ${record.type} · ${(record.permissions ?? []).join(', ') || '无权限'} · ${record.source ?? ''}` })),
        actions,
        toggle));
    }
  }

  manager = createPanelManager({ panels, plugins, ui }, () => renderList());
  pane.append(
    manager.el,
    h('div', { class: 'chart-box' },
      h('div', { class: 'pane-row' },
        h('span', { class: 'pane-note', text: '插件在独立 Worker 沙盒中运行，权限与信任等级受限。' }),
      ),
      h('div', { class: 'pane-row' },
        h('button', { class: 'mini-btn', type: 'button', text: '导入 ZIP', onclick: () => fileInput.click() }),
        installDemo,
        h('span', { style: 'flex:1' }),
        h('span', { class: 'pane-note', text: '开发者模式' }),
        devToggle,
        fileInput)),
    list,
  );
  body.append(pane);
  renderList();
  return null;
}
