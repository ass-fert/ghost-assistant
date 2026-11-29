/**
 * 控制台 · 面板管理：统一列出自带 / 已下载面板。
 *
 * 自带面板只有「使用 / 关闭」，不可卸载；下载面板额外提供卸载。
 * 关闭只从面板栏隐藏，配置与数据保留（下载面板复用插件 record.enabled）。
 */
import { h } from '../../shared/dom.js';

const SOURCE_LABEL = { builtin: '自带', downloaded: '已下载' };

export function createPanelManager({ panels, plugins, ui }, onChanged = () => {}) {
  const box = h('div', { class: 'chart-box' });
  if (!panels) {
    box.append(h('div', { class: 'empty', text: '面板宿主未就绪' }));
    return { el: box, redraw: () => {} };
  }

  function rowOf(def) {
    const enabled = def.enabled !== false;
    const toggle = h('button', {
      class: 'switch',
      type: 'button',
      role: 'switch',
      'aria-checked': String(enabled),
      'aria-label': `${def.title}${enabled ? '关闭' : '使用'}`,
    });
    toggle.addEventListener('click', async () => {
      await panels.setPanelEnabled(def.id, !enabled);
      redraw();
      onChanged();
    });

    const actions = h('div', { class: 'item-actions' });
    if (def.source === 'downloaded') {
      actions.append(h('button', {
        class: 'mini-btn danger',
        type: 'button',
        text: '卸载',
        onclick: async () => {
          try {
            await plugins?.uninstall?.(def.id);
            await panels.refresh();
            redraw();
            onChanged();
          } catch (error) {
            ui?.toast(`卸载失败：${error.message}`, 'warn', 5000);
          }
        },
      }));
    }

    return h('div', { class: 'item' },
      h('div', { class: 'item-main' },
        h('div', { class: 'item-title' },
          `${def.icon ?? '🧩'} ${def.title} `,
          h('span', { class: 'badge muted', text: SOURCE_LABEL[def.source] ?? def.source })),
        h('div', {
          class: 'item-sub',
          text: `${def.id} · ${enabled ? '显示在面板栏' : '已关闭（数据保留）'}${def.source === 'builtin' ? ' · 不可卸载' : ''}`,
        })),
      actions,
      toggle);
  }

  function redraw() {
    box.innerHTML = '';
    const defs = panels.list?.() ?? [];
    box.append(h('div', { class: 'pane-row' },
      h('span', { class: 'pane-note', text: '面板栏：自带在前、下载在后；关闭只从栏隐藏，配置与数据保留。' })));
    if (!defs.length) {
      box.append(h('div', { class: 'empty', text: '当前没有可用面板' }));
      return;
    }
    for (const def of defs) box.append(rowOf(def));
  }

  redraw();
  return { el: box, redraw };
}
