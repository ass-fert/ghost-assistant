/** 设置 · 助手：模型服务（服务端密钥只显示尾号）、对话、语音。 */
import { sectionsOfGroup } from '../../core/settings-schema.js';
import { escapeHtml } from '../../shared/dom.js';
import { groupHtml } from './fields.js';

export function llmStatusText(state) {
  if (!state) return '正在读取服务端配置…';
  if (!state.configured) return '未配置 · 当前走规则兜底';
  const source = state.source === 'env' ? '环境变量' : state.source === 'settings' ? '平板设置' : '服务端';
  const key = state.hasKey ? ` · 密钥尾号 ${state.keyTail}` : ' · 无密钥';
  return `已配置（${source}）· ${state.model}${key}`;
}

export function llmPanelHtml(state) {
  const keyPlaceholder = state?.hasKey
    ? `已保存（尾号 ${state.keyTail}），留空不修改`
    : 'sk-…（只发送到服务端，不回显）';
  return `
    <section class="setting-group" id="llm-panel">
      <h3 class="setting-group-title">模型服务</h3>
      <p class="sheet-note" data-llm-status>${escapeHtml(llmStatusText(state))}</p>
      <label class="setting-stack">
        <span class="setting-label"><span>接口地址</span><small>OpenAI 兼容，填到 /v1 即可</small></span>
        <input class="text-input" id="llm-base" value="${escapeHtml(state?.baseUrl ?? '')}"
          placeholder="https://api.openai.com/v1" spellcheck="false" />
      </label>
      <label class="setting-stack">
        <span class="setting-label"><span>模型</span><small>如 gpt-4o-mini、qwen-plus</small></span>
        <input class="text-input" id="llm-model" value="${escapeHtml(state?.model ?? '')}"
          placeholder="gpt-4o-mini" spellcheck="false" />
      </label>
      <label class="setting-stack">
        <span class="setting-label"><span>API Key</span><small>只写入服务端；界面与导出都不会带出明文</small></span>
        <input class="text-input" id="llm-key" type="password" autocomplete="new-password"
          placeholder="${escapeHtml(keyPlaceholder)}" spellcheck="false" />
      </label>
      <div class="setting-actions">
        <button class="btn accent" type="button" id="llm-save">保存</button>
        <button class="btn" type="button" id="llm-test">测试连接</button>
      </div>
      <p class="sheet-note" data-llm-result></p>
    </section>`;
}

function fieldsOf(sectionId) {
  return sectionsOfGroup('assistant').find((section) => section.id === sectionId)?.fields ?? [];
}

export function renderAssistant({ settings, dynamicOptions, llmState }) {
  return `
    ${llmPanelHtml(llmState)}
    ${groupHtml('对话', fieldsOf('dialogue'), settings, { dynamicOptions })}
    ${groupHtml('语音', fieldsOf('voice'), settings, { dynamicOptions })}
  `;
}

/** LLM 面板的绑定；字段控件由 index.js 统一绑定。 */
export function bindAssistant(root, { llm, toast }) {
  if (!llm) {
    const statusNode = root.querySelector?.('[data-llm-status]');
    if (statusNode) statusNode.textContent = '当前构建未接入模型服务';
    return;
  }
  const statusNode = root.querySelector?.('[data-llm-status]');
  const resultNode = root.querySelector?.('[data-llm-result]');
  const baseInput = root.querySelector?.('#llm-base');
  const modelInput = root.querySelector?.('#llm-model');
  const keyInput = root.querySelector?.('#llm-key');

  const apply = (state) => {
    if (statusNode) statusNode.textContent = llmStatusText(state);
    if (keyInput) {
      keyInput.placeholder = state?.hasKey
        ? `已保存（尾号 ${state.keyTail}），留空不修改`
        : 'sk-…（只发送到服务端，不回显）';
    }
    if (baseInput && !baseInput.value) baseInput.value = state?.baseUrl ?? '';
    if (modelInput && !modelInput.value) modelInput.value = state?.model ?? '';
  };

  apply(llm.getCached?.() ?? null);
  llm.refresh?.()
    .then(apply)
    .catch((error) => {
      if (statusNode) statusNode.textContent = `读取失败：${error.message}`;
    });

  root.querySelector?.('#llm-save')?.addEventListener('click', async () => {
    const baseUrl = String(baseInput?.value ?? '').trim();
    const model = String(modelInput?.value ?? '').trim();
    const apiKey = String(keyInput?.value ?? '').trim();
    if (!baseUrl) {
      toast('请填写接口地址', 'warn', 4200);
      return;
    }
    const patch = { baseUrl, model };
    if (apiKey) patch.apiKey = apiKey;
    try {
      const state = await llm.save(patch);
      if (keyInput) keyInput.value = '';
      apply(state);
      if (resultNode) resultNode.textContent = '已保存到服务端，下一次对话生效';
      toast('模型服务已保存');
    } catch (error) {
      if (resultNode) resultNode.textContent = `保存失败：${error.message}`;
      toast(`保存失败：${error.message}`, 'warn', 5000);
    }
  });

  root.querySelector?.('#llm-test')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    if (button) button.disabled = true;
    if (resultNode) resultNode.textContent = '正在测试连接…';
    try {
      const result = await llm.test();
      if (resultNode) {
        resultNode.textContent = result?.ok
          ? `连接正常 · ${result.latencyMs}ms${result.model ? ` · ${result.model}` : ''}${result.reply ? ` · 回复「${result.reply}」` : ''}`
          : `连接失败：${result?.error ?? '未知原因'}`;
      }
    } catch (error) {
      if (resultNode) resultNode.textContent = `测试失败：${error.message}`;
    } finally {
      if (button) button.disabled = false;
    }
  });
}
