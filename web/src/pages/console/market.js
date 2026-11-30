/**
 * 控制台 · 市场：列表/安装/自定义地址。
 *
 * 地址读写统一走 MarketClient（baseUrl / saveBaseUrl），页面不再直接改 client 的闭包，
 * 否则后台 RPC 会一直读到启动时的旧地址。
 */
import { h } from '../../shared/dom.js';
import { serviceHost } from '../../shared/host.js';

const TRUST_LABELS = {
  official: ['官方签名', 'ok'],
  self_signed: ['自签名', 'warn'],
  unsigned: ['未签名', 'danger'],
};

function trustBadge(item) {
  const [label, tone] = TRUST_LABELS[item?.trust] ?? ['本地验签', 'muted'];
  return h('span', { class: `badge ${tone}`, text: label });
}

export async function renderMarket({ market, ui }, body) {
  if (!market) {
    body.append(h('div', { class: 'empty', text: '市场模块未就绪' }));
    return null;
  }
  const pane = h('div', { class: 'pane' });
  const list = h('div', { class: 'pane' });
  const defaultUrl = `http://${serviceHost()}:8091`;
  const urlInput = h('input', {
    class: 'text-input',
    value: market.baseUrl || defaultUrl,
    style: 'height:36px',
    placeholder: defaultUrl,
    spellcheck: 'false',
  });
  const refresh = h('button', { class: 'mini-btn', type: 'button', text: '刷新' });
  const saveUrl = h('button', { class: 'mini-btn', type: 'button', text: '保存地址' });

  let loadToken = 0;

  async function load() {
    const token = ++loadToken;
    list.innerHTML = '';
    refresh.disabled = true;
    try {
      const items = await market.list();
      if (token !== loadToken) return;
      if (!items.length) list.append(h('div', { class: 'empty', text: '市场暂无插件' }));
      for (const item of items) {
        list.append(h('div', { class: 'item' },
          h('div', { class: 'item-main' },
            h('div', { class: 'item-title' }, item.name,
              ' ', h('span', { class: 'badge muted', text: `v${item.version ?? item.latestVersion ?? '1.0.0'}` }),
              ' ', trustBadge(item)),
            h('div', { class: 'item-sub', text: `${item.id} · ${item.description ?? ''}` })),
          h('button', {
            class: 'mini-btn', type: 'button', text: '安装', onclick: async (event) => {
              const button = event.currentTarget;
              button.disabled = true;
              try {
                const record = await market.install(item);
                ui?.toast(`已安装 ${record.name} v${record.version}`);
                button.textContent = '已安装';
              } catch (error) {
                ui?.toast(`安装失败：${error.message}`, 'warn', 5200);
                button.disabled = false;
              }
            },
          })));
      }
    } catch (error) {
      if (token !== loadToken) return;
      list.append(h('div', { class: 'empty', text: `市场不可用：${error.message}` }));
    } finally {
      if (token === loadToken) refresh.disabled = false;
    }
  }

  refresh.addEventListener('click', load);
  saveUrl.addEventListener('click', async () => {
    saveUrl.disabled = true;
    try {
      const saved = await market.saveBaseUrl(urlInput.value);
      urlInput.value = saved;
      ui?.toast('市场地址已保存');
      await load();
    } catch (error) {
      ui?.toast(`保存失败：${error.message}`, 'warn', 5000);
    } finally {
      saveUrl.disabled = false;
    }
  });

  pane.append(h('div', { class: 'chart-box' },
    h('div', { class: 'pane-row' }, urlInput, saveUrl, refresh),
    h('p', { class: 'pane-note', text: '市场只分发 ZIP，验签与信任等级判定在本地完成。' })), list);
  body.append(pane);
  await load();
  return null;
}
