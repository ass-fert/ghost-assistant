/** 设置 · 高级：网络/数据预设、插件沙盒说明、系统权限与危险操作。 */
import { sectionsOfGroup } from '../../core/settings-schema.js';
import { escapeHtml } from '../../shared/dom.js';
import { groupHtml } from './fields.js';

const PERMISSION_KEYS = [
  ['mic', '麦克风'],
  ['notifications', '通知'],
  ['overlay', '悬浮窗'],
];

function requestConfirm(dialog, { title, text, okLabel }) {
  if (dialog?.request) return dialog.request({ title, text, okLabel });
  return Promise.resolve(Boolean(window.confirm?.(text)));
}

/** 权限只展示三个日常关心的项；其余交给系统设置，避免再出现 7 个按钮的墙。 */
function permissionsCard(platform) {
  const permissions = platform?.permissions;
  if (!permissions?.supported) {
    return `
      <section class="setting-group">
        <h3 class="setting-group-title">系统权限</h3>
        <p class="sheet-note">网页预览模式，无系统权限；Android 应用内可在此管理。</p>
      </section>`;
  }
  let status = null;
  try {
    status = permissions.status();
  } catch {
    status = null;
  }
  const items = PERMISSION_KEYS.map(([key, label]) => (
    `<span class="status-pill ${status?.[key] ? 'ok' : ''}">${status?.[key] ? '✓' : '✖'} ${escapeHtml(label)}</span>`
  )).join('');
  return `
    <section class="setting-group">
      <h3 class="setting-group-title">系统权限</h3>
      <div class="perm-row">${items}</div>
      <button class="btn block" type="button" data-advanced-action="permissions">管理全部权限</button>
      ${status ? '' : '<p class="sheet-note">权限状态读取失败，可到系统设置中检查。</p>'}
    </section>`;
}

export function renderAdvanced({ settings, platform }) {
  const section = sectionsOfGroup('advanced')[0];
  return `
    ${groupHtml('网络与数据', section?.fields ?? [], settings)}
    <p class="sheet-note">网络预设立即生效；数据保留策略在下次启动清理时生效。</p>
    <section class="setting-group">
      <h3 class="setting-group-title">插件沙盒</h3>
      <p class="sheet-note">
        WASM 工具调用超时固定 800ms；连续崩溃 3 次会自动停用插件并提示。
        插件与市场的安装入口在控制台。
      </p>
    </section>
    ${permissionsCard(platform)}
    <section class="setting-group danger-zone">
      <h3 class="setting-group-title">数据操作</h3>
      <div class="setting-actions">
        <button class="btn" type="button" data-advanced-action="export">导出设置</button>
        <button class="btn" type="button" data-advanced-action="reset">恢复默认参数</button>
        <button class="btn danger" type="button" data-advanced-action="clear">清空本地数据</button>
      </div>
      <p class="sheet-note">以上操作只影响本机数据，清空不可撤销。</p>
    </section>`;
}

export function bindAdvanced(root, { actions, toast, dialog, platform, rerender }) {
  const buttons = root.querySelectorAll?.('[data-advanced-action]') ?? [];
  for (const button of buttons) {
    button.addEventListener('click', async () => {
      const action = button.dataset.advancedAction;
      if (action === 'export') {
        actions.exportSettings?.();
        return;
      }
      if (action === 'permissions') {
        if (platform?.permissions?.openAppSettings?.()) return;
        platform?.permissions?.requestAll?.();
        return;
      }
      if (action === 'reset') {
        actions.resetTunables?.();
        rerender?.();
        return;
      }
      if (action === 'clear') {
        const accepted = await requestConfirm(dialog, {
          title: '清空本地数据',
          text: '将删除本机的设备快照、历史时序、对话记录与告警规则，且无法撤销。',
          okLabel: '清空',
        });
        if (accepted) await actions.clearLocalData?.();
        else toast?.('已取消', 'info', 1600);
      }
    });
  }
}
