/**
 * 控制台 · 市场：列表/安装/自定义地址。
 */
import { h } from '../../shared/dom.js';
import { serviceHost } from '../../shared/host.js';

export async function renderMarket({ db, market, ui }, body) {
  if (!market) {
    body.append(h('div', { class: 'empty', text: '市场模块未就绪' }));
    return null;
  }
  const pane = h('div', { class: 'pane' });
  const list = h('div', { class: 'pane' });
  const savedMarketUrl = (await db?.getConfig?.('marketUrl', '')) || '';
  const urlInput = h('input', { class: 'text-input', value: savedMarketUrl || `http://${serviceHost()}:8091`, style: 'height:36px' });
  const refresh = h('button', { class: 'mini-btn', type: 'button', text: '刷新' });
  const saveUrl = h('button', { class: 'mini-btn', type: 'button', text: '保存地址' });

  async function load() {
    list.innerHTML = '';
    try {
      const items = await market.list();
      if (!items.length) list.append(h('div', { class: 'empty', text: '市场暂无插件' }));
      for (const item of items) {
        list.append(h('div', { class: 'item' },
          h('div', { class: 'item-main' },
            h('div', { class: 'item-title' }, item.name,
              ' ', h('span', { class: 'badge muted', text: `v${item.version ?? item.latestVersion ?? '1.0.0'}` }),
              ' ', h('span', { class: 'badge ok', text: '官方签名' })),
            h('div', { class: 'item-sub', text: `${item.id} · ${item.description ?? ''}` })),
          h('button', {
            class: 'mini-btn', type: 'button', text: '安装', onclick: async (event) => {
              event.target.disabled = true;
              try {
                const record = await market.install(item);
                ui?.toast(`已安装 ${record.name} v${record.version}`);
                event.target.textContent = '已安装';
              } catch (error) {
                ui?.toast(`安装失败：${error.message}`, 'warn', 5200);
                event.target.disabled = false;
              }
            },
          })));
      }
    } catch (error) {
      list.append(h('div', { class: 'empty', text: `市场不可用：${error.message}` }));
    }
  }

  refresh.addEventListener('click', load);
  saveUrl.addEventListener('click', async () => {
    await db?.setConfig({ marketUrl: urlInput.value.trim() });
    market.getBaseUrl = () => urlInput.value.trim();
    ui?.toast('市场地址已保存');
    load();
  });

  pane.append(h('div', { class: 'chart-box' },
    h('div', { class: 'pane-row' }, urlInput, saveUrl, refresh),
    h('p', { class: 'pane-note', text: '市场只分发 ZIP，验签与信任等级判定在本地完成。' })), list);
  body.append(pane);
  await load();
  return null;
}
