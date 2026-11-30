/**
 * 控制台 · 数据：容量概览、保留策略、导出/恢复/清空。
 *
 * 恢复备份会整体替换本地数据，因此先校验快照形状、再二次确认，最后才调用 db.importAll。
 */
import { h } from '../../shared/dom.js';
import { summarizePrune } from './format.js';

const SNAPSHOT_DATA_KEYS = ['config', 'devices', 'chat', 'sensor', 'alert_rules', 'plugins'];

/** 只接受 ghost-db 形状的对象，避免用户随手选一个 JSON 就把本地数据清空。 */
export function isBackupSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return false;
  if (snapshot.format === 'ghost-db') return true;
  if (snapshot.format !== undefined) return false;
  // 旧版备份没有 format：必须至少带一个真正的数据仓库，光有 version 不算
  return SNAPSHOT_DATA_KEYS.some((key) => key in snapshot);
}

function snapshotCount(snapshot) {
  let total = 0;
  for (const value of Object.values(snapshot ?? {})) {
    if (Array.isArray(value)) total += value.length;
    else if (value && typeof value === 'object') total += Object.keys(value).length;
  }
  return total;
}

async function readCounts(db) {
  const [devices, chat, audit, plugins] = await Promise.all([
    db.listDevices().catch(() => []),
    db.listChat({ limit: 10000 }).catch(() => []),
    db.listAudit({ limit: 10000 }).catch(() => []),
    db.listPlugins().catch(() => []),
  ]);
  return {
    devices: devices.length,
    chat: chat.length,
    audit: audit.length,
    plugins: plugins.length,
  };
}

async function storageUsageMb() {
  try {
    const usage = (await navigator.storage?.estimate?.())?.usage ?? 0;
    return Math.round(usage / 1024 / 1024);
  } catch {
    return 0;
  }
}

export async function renderData({ db, ui }, body) {
  if (!db) {
    body.append(h('div', { class: 'empty', text: '存储模块未就绪' }));
    return null;
  }

  const savedRetention = (await db.getConfig('retention', null)) ?? {};
  const initialRawDays = Number(savedRetention.rawDays) > 0 ? Number(savedRetention.rawDays) : 30;
  const initialAggDays = Number(savedRetention.aggregateDays) > 0 ? Number(savedRetention.aggregateDays) : 365;
  const rawInput = h('input', { class: 'text-input', type: 'number', min: '1', value: String(initialRawDays) });
  const aggInput = h('input', { class: 'text-input', type: 'number', min: '7', value: String(initialAggDays) });
  const counts = h('div', { class: 'pane-row' });
  const storageBadge = h('span', { class: 'badge muted', text: '存储 …' });
  const engineBadge = h('span', { class: 'badge muted', text: `引擎 ${db.backend ?? '…'}` });

  async function refreshCounts() {
    const data = await readCounts(db);
    counts.innerHTML = '';
    counts.append(
      h('span', { class: 'badge muted', text: `设备快照 ${data.devices}` }),
      h('span', { class: 'badge muted', text: `对话 ${data.chat}` }),
      h('span', { class: 'badge muted', text: `审计 ${data.audit}` }),
      h('span', { class: 'badge muted', text: `插件 ${data.plugins}` }),
      engineBadge,
      storageBadge,
    );
    storageBadge.textContent = `存储 ${await storageUsageMb()}MB`;
  }
  await refreshCounts();

  const exportBtn = h('button', {
    class: 'mini-btn', type: 'button', text: '导出备份', onclick: async () => {
      try {
        const snapshot = await db.exportAll();
        const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = h('a', { href: url, download: `ghost-backup-${new Date().toISOString().slice(0, 10)}.json` });
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
      } catch (error) {
        ui?.toast(`导出失败：${error.message}`, 'warn', 5000);
      }
    },
  });

  const importInput = h('input', { type: 'file', accept: '.json', style: 'display:none' });
  importInput.addEventListener('change', async () => {
    const file = importInput.files?.[0];
    importInput.value = '';
    if (!file) return;
    let snapshot;
    try {
      snapshot = JSON.parse(await file.text());
    } catch (error) {
      ui?.toast(`恢复失败：不是合法 JSON（${error.message}）`, 'warn', 5200);
      return;
    }
    if (!isBackupSnapshot(snapshot)) {
      ui?.toast('恢复失败：这不是幽灵的备份文件', 'warn', 5200);
      return;
    }

    const accepted = ui?.requestConfirm
      ? await ui.requestConfirm({
        title: '恢复备份？',
        text: `将用备份里的 ${snapshotCount(snapshot)} 条记录替换本机全部数据，当前数据无法找回。`,
        okLabel: '覆盖并恢复',
      })
      : true;
    if (!accepted) return;

    try {
      const imported = await db.importAll(snapshot);
      const total = Object.values(imported ?? {}).reduce((sum, count) => sum + (Number(count) || 0), 0);
      ui?.toast(`恢复完成，共导入 ${total} 条记录，即将刷新`);
      setTimeout(() => location.reload(), 900);
    } catch (error) {
      ui?.toast(`恢复失败：${error.message}`, 'warn', 5200);
    }
  });

  const pruneBtn = h('button', {
    class: 'mini-btn', type: 'button', text: '立即清理', onclick: async () => {
      const rawDays = Math.max(1, Number(rawInput.value) || 30);
      // 聚合数据的保留期不能短于原始数据，否则刚归档就被删掉
      const aggregateDays = Math.max(rawDays, Number(aggInput.value) || 365);
      rawInput.value = String(rawDays);
      aggInput.value = String(aggregateDays);
      pruneBtn.disabled = true;
      try {
        await db.setConfig({ retention: { rawDays, aggregateDays } });
        const result = await db.prune({ rawDays, aggregateDays });
        ui?.toast(summarizePrune(result).text);
        await refreshCounts();
      } catch (error) {
        ui?.toast(`清理失败：${error.message}`, 'warn', 5200);
      } finally {
        pruneBtn.disabled = false;
      }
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
      try {
        await db.clearAll();
        location.reload();
      } catch (error) {
        ui?.toast(`清空失败：${error.message}`, 'warn', 5200);
      }
    },
  });

  body.append(h('div', { class: 'pane' },
    h('div', { class: 'chart-box' },
      h('p', { class: 'pane-title', text: '数据概况' }), counts,
      h('p', { class: 'pane-note', text: '原始数据默认保留 30 天，超过后保留小时聚合 1 年。' })),
    h('div', { class: 'chart-box' },
      h('p', { class: 'pane-title', text: '保留策略' }),
      h('div', { class: 'field-grid' },
        h('div', { class: 'field-block' }, h('label', { text: '原始数据（天）' }), rawInput),
        h('div', { class: 'field-block' }, h('label', { text: '聚合数据（天）' }), aggInput)),
      h('div', { class: 'pane-row', style: 'margin-top:12px' }, pruneBtn),
      h('p', { class: 'pane-note', text: '这里保存的是自定义保留天数，启动清理时优先使用；在设置里改「数据保留」预设会重置它。' })),
    h('div', { class: 'chart-box' },
      h('p', { class: 'pane-title', text: '备份' }),
      h('div', { class: 'pane-row' }, exportBtn,
        h('button', { class: 'mini-btn', type: 'button', text: '恢复备份', onclick: () => importInput.click() }),
        importInput,
        h('span', { style: 'flex:1' }),
        clearBtn))));
  return null;
}
