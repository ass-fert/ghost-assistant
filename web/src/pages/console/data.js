/**
 * 控制台 · 数据：容量概览、保留策略、导出/恢复/清空。
 */
import { h } from '../../shared/dom.js';

export async function renderData({ db, ui }, body) {
  if (!db) {
    body.append(h('div', { class: 'empty', text: '存储模块未就绪' }));
    return null;
  }
  const pane = h('div', { class: 'pane' });
  const config = (await db.getConfig('retention', null)) ?? { rawDays: 30, aggregateDays: 365 };
  const rawInput = h('input', { class: 'text-input', type: 'number', min: '1', value: String(config.rawDays) });
  const aggInput = h('input', { class: 'text-input', type: 'number', min: '7', value: String(config.aggregateDays) });
  const counts = h('div', { class: 'pane-row' });
  const devices = await db.listDevices();
  const chat = await db.listChat({ limit: 10000 });
  const audit = await db.listAudit({ limit: 10000 });
  const pluginsCount = (await db.listPlugins()).length;
  counts.append(
    h('span', { class: 'badge muted', text: `设备 ${devices.length}` }),
    h('span', { class: 'badge muted', text: `对话 ${chat.length}` }),
    h('span', { class: 'badge muted', text: `审计 ${audit.length}` }),
    h('span', { class: 'badge muted', text: `插件 ${pluginsCount}` }),
    h('span', { class: 'badge muted', text: `存储 ${Math.round(((await navigator.storage?.estimate?.())?.usage ?? 0) / 1024 / 1024)}MB` }),
  );

  const exportBtn = h('button', {
    class: 'mini-btn', type: 'button', text: '导出备份', onclick: async () => {
      const snapshot = await db.exportAll();
      const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = h('a', { href: url, download: `ghost-backup-${new Date().toISOString().slice(0, 10)}.json` });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    },
  });

  const importInput = h('input', { type: 'file', accept: '.json', style: 'display:none' });
  importInput.addEventListener('change', async () => {
    const file = importInput.files?.[0];
    if (!file) return;
    try {
      const snapshot = JSON.parse(await file.text());
      await db.importAll(snapshot);
      ui?.toast('恢复完成，即将刷新');
      setTimeout(() => location.reload(), 900);
    } catch (error) {
      ui?.toast(`恢复失败：${error.message}`, 'warn', 5000);
    }
  });

  const pruneBtn = h('button', {
    class: 'mini-btn', type: 'button', text: '立即清理', onclick: async () => {
      const rawDays = Number(rawInput.value) || 30;
      const aggregateDays = Number(aggInput.value) || 365;
      await db.setConfig({ retention: { rawDays, aggregateDays } });
      const removed = await db.prune({ rawDays, aggregateDays });
      ui?.toast(`已清理 ${removed ?? 0} 条历史数据`);
    },
  });

  const clearBtn = h('button', {
    class: 'mini-btn danger', type: 'button', text: '清空全部数据', onclick: async () => {
      const ok = await ui?.requestConfirm?.({
        title: '清空全部数据？',
        text: '设备、对话、历史、插件与审计都会被删除，且无法恢复。',
        okLabel: '确认清空',
      });
      if (!ok) return;
      await db.clearAll();
      location.reload();
    },
  });

  pane.append(
    h('div', { class: 'chart-box' },
      h('p', { class: 'pane-title', text: '数据概况' }), counts,
      h('p', { class: 'pane-note', text: '原始数据默认保留 30 天，超过后保留小时聚合 1 年。' })),
    h('div', { class: 'chart-box' },
      h('p', { class: 'pane-title', text: '保留策略' }),
      h('div', { class: 'field-grid' },
        h('div', { class: 'field-block' }, h('label', { text: '原始数据（天）' }), rawInput),
        h('div', { class: 'field-block' }, h('label', { text: '聚合数据（天）' }), aggInput)),
      h('div', { class: 'pane-row', style: 'margin-top:12px' }, pruneBtn)),
    h('div', { class: 'chart-box' },
      h('p', { class: 'pane-title', text: '备份' }),
      h('div', { class: 'pane-row' }, exportBtn,
        h('button', { class: 'mini-btn', type: 'button', text: '恢复备份', onclick: () => importInput.click() }),
        importInput,
        h('span', { style: 'flex:1' }),
        clearBtn)),
  );
  body.append(pane);
  return null;
}
