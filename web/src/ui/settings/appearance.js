/** 设置 · 外观：形象选择 / 导入模型 / 平板日常。 */
import { DEFAULT_MODEL_ID, listModels } from '../../core/models.js';
import { sectionsOfGroup } from '../../core/settings-schema.js';
import { escapeHtml } from '../../shared/dom.js';
import { groupHtml } from './fields.js';

function modelOptions(current) {
  return listModels()
    .map((model) => `<option value="${escapeHtml(model.id)}" ${model.id === current ? 'selected' : ''}>${escapeHtml(model.name)}</option>`)
    .join('');
}

export function renderAppearance({ settings }) {
  const section = sectionsOfGroup('appearance')[0];
  const current = settings.modelId ?? DEFAULT_MODEL_ID;
  return `
    <section class="setting-group">
      <h3 class="setting-group-title">形象</h3>
      <div class="setting-field">
        <div class="setting-label"><span>当前形象</span><small>切换后立即生效</small></div>
        <div class="setting-control">
          <select class="text-input setting-select" id="model-select" aria-label="选择 Live2D 模型">
            ${modelOptions(current)}
          </select>
        </div>
      </div>
      <div class="setting-field">
        <div class="setting-label"><span>导入模型</span><small>ZIP，含 .model3.json；导入后自动切换</small></div>
        <div class="setting-control">
          <button class="btn" type="button" id="import-model">选择 ZIP</button>
          <input id="model-file" type="file" accept=".zip,application/zip" hidden />
        </div>
      </div>
    </section>
    ${groupHtml('平板', section?.fields ?? [], settings)}
    <p class="sheet-note">主题（浅色 / 深色）随 v0.6 提供；当前只保留平板日常需要的常亮与维护模式。</p>`;
}

export function bindAppearance(root, { actions, settings, rerender }) {
  const select = root.querySelector?.('#model-select');
  select?.addEventListener('change', async (event) => {
    const accepted = await actions.setModel?.(event.target.value);
    // 切换失败（浏览器不支持原生模型 / 文件缺失）时把下拉框拨回当前形象
    if (accepted === false) {
      select.value = settings?.modelId ?? DEFAULT_MODEL_ID;
      rerender?.();
    }
  });
  const fileInput = root.querySelector?.('#model-file');
  root.querySelector?.('#import-model')?.addEventListener('click', () => fileInput?.click());
  fileInput?.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (fileInput) fileInput.value = '';
    if (file) await actions.importModel?.(file);
  });
}
