/**
 * 控制台 · 后台：局域网管理端入口与在线状态。
 */
import { h } from '../../shared/dom.js';
import { serviceHost } from '../../shared/host.js';

const HEALTH_TIMEOUT_MS = 3000;

/** 探测后台健康接口；超时也当作「未启动」，避免状态永远停在「检查中」。 */
async function checkHealth(base) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HEALTH_TIMEOUT_MS);
  try {
    const response = await fetch(`${base}/api/health`, { signal: controller.signal, cache: 'no-store' });
    return { ok: response.ok, status: response.status };
  } catch {
    return { ok: false, status: 0 };
  } finally {
    clearTimeout(timer);
  }
}

async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* 回退到 execCommand */
  }
  try {
    const area = h('textarea', { readonly: '', style: 'position:fixed;opacity:0' });
    area.value = text;
    document.body.append(area);
    area.select();
    const ok = document.execCommand?.('copy') ?? false;
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

export async function renderAdmin({ ui }, body) {
  const base = `http://${serviceHost()}:8090`;
  const adminUrl = `${base}/admin`;
  const pane = h('div', { class: 'pane' });
  const status = h('span', { class: 'badge muted', text: '检查中…' });

  checkHealth(base).then((result) => {
    status.textContent = result.ok ? '在线' : result.status ? `HTTP ${result.status}` : '未启动';
    status.className = `badge ${result.ok ? 'ok' : 'warn'}`;
  });

  pane.append(
    h('div', { class: 'chart-box' },
      h('div', { class: 'pane-row' }, h('p', { class: 'pane-title', text: '局域网 Web 后台' }), status),
      h('p', { class: 'pane-note', text: '在同一局域网的浏览器打开下面的地址，使用管理员密码登录。' }),
      h('div', { class: 'pane-row' },
        h('code', { class: 'badge muted', text: adminUrl }),
        h('button', {
          class: 'mini-btn', type: 'button', text: '复制', onclick: async () => {
            const ok = await copyText(adminUrl);
            ui?.toast(ok ? '地址已复制' : '复制失败，请手动选中地址', ok ? 'info' : 'warn');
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
