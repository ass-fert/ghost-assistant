/**
 * 控制台 · 后台：局域网管理端入口与在线状态。
 */
import { h } from '../../shared/dom.js';
import { serviceHost } from '../../shared/host.js';

export async function renderAdmin({ ui }, body) {
  const base = `http://${serviceHost()}:8090`;
  const pane = h('div', { class: 'pane' });
  const status = h('span', { class: 'badge muted', text: '检查中…' });
  fetch(`${base}/api/health`).then((r) => {
    status.textContent = r.ok ? '在线' : `HTTP ${r.status}`;
    status.className = `badge ${r.ok ? 'ok' : 'warn'}`;
  }).catch(() => {
    status.textContent = '未启动';
    status.className = 'badge warn';
  });

  pane.append(
    h('div', { class: 'chart-box' },
      h('div', { class: 'pane-row' }, h('p', { class: 'pane-title', text: '局域网 Web 后台' }), status),
      h('p', { class: 'pane-note', text: '在同一局域网的浏览器打开下面的地址，使用管理员密码登录。' }),
      h('div', { class: 'pane-row' },
        h('code', { class: 'badge muted', text: `${base}/admin` }),
        h('button', {
          class: 'mini-btn', type: 'button', text: '复制', onclick: async () => {
            await navigator.clipboard?.writeText(`${base}/admin`);
            ui?.toast('地址已复制');
          },
        }))),
    h('div', { class: 'chart-box' },
      h('p', { class: 'pane-title', text: '能力' }),
      h('p', { class: 'pane-note', text: '设备、插件、告警、日志、配置、记忆、审计、备份；所有 POST 需要 CSRF 令牌与 Origin 校验，登录失败 5 次锁定 5 分钟。' }),
      h('p', { class: 'pane-note', text: '默认账号 admin，密码见 server 启动日志或 ADMIN_PASSWORD 环境变量。' })),
  );
  body.append(pane);
  return null;
}
