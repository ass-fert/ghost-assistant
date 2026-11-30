/**
 * 远程服务配置面板：「状态 + 接口地址 + 模型 + 密钥 + 保存 / 测试」。
 *
 * 模型服务（LLM）与在线语音合成（TTS）是同一形态，差异只有标题、占位与文案。
 * 两份复制粘贴曾出现「保存后不回填服务端归一化结果」「测试用了旧音色」等偏差，
 * 这里只保留一份绑定逻辑，调用方通过纯函数注入状态与测试结果格式。
 */
import { escapeHtml } from '../../shared/dom.js';

/** 已保存密钥只显示尾号，输入框永远不回显明文。 */
export function keyPlaceholderOf(state) {
  return state?.hasKey
    ? `已保存（尾号 ${state.keyTail}），留空不修改`
    : 'sk-…（只发送到服务端，不回显）';
}

export function isHttpUrl(value) {
  try {
    return ['http:', 'https:'].includes(new URL(String(value ?? '')).protocol);
  } catch {
    return false;
  }
}

/**
 * @param {object} options
 * @param {'llm'|'tts'} options.prefix 控件 id 前缀（llm-base / tts-base…）
 * @param {string} options.panelId section id
 * @param {string} options.title 分组标题
 * @param {string} options.status 初始状态文案（由调用方的纯函数计算）
 * @param {object|null} options.state 掩码后的服务端状态
 * @param {string} options.statusAttribute 例如 data-llm-status
 * @param {string} options.baseHint 接口地址说明
 * @param {string} options.modelHint 模型说明
 * @param {string} options.modelPlaceholder 模型占位
 * @param {string} options.keyHint 密钥说明
 * @param {string} [options.testLabel] 测试按钮文案
 */
export function servicePanelHtml({
  prefix,
  panelId,
  title,
  status,
  state,
  statusAttribute,
  baseHint,
  modelHint,
  modelPlaceholder,
  keyHint,
  testLabel = '测试连接',
}) {
  return `
    <section class="setting-group" id="${panelId}">
      <h3 class="setting-group-title">${escapeHtml(title)}</h3>
      <p class="sheet-note" ${statusAttribute}>${escapeHtml(status)}</p>
      <label class="setting-stack">
        <span class="setting-label"><span>接口地址</span><small>${escapeHtml(baseHint)}</small></span>
        <input class="text-input" id="${prefix}-base" value="${escapeHtml(state?.baseUrl ?? '')}"
          placeholder="https://api.openai.com/v1" spellcheck="false" />
      </label>
      <label class="setting-stack">
        <span class="setting-label"><span>模型</span><small>${escapeHtml(modelHint)}</small></span>
        <input class="text-input" id="${prefix}-model" value="${escapeHtml(state?.model ?? '')}"
          placeholder="${escapeHtml(modelPlaceholder)}" spellcheck="false" />
      </label>
      <label class="setting-stack">
        <span class="setting-label"><span>API Key</span><small>${escapeHtml(keyHint)}</small></span>
        <input class="text-input" id="${prefix}-key" type="password" autocomplete="new-password"
          placeholder="${escapeHtml(keyPlaceholderOf(state))}" spellcheck="false" />
      </label>
      <div class="setting-actions">
        <button class="btn accent" type="button" id="${prefix}-save">保存</button>
        <button class="btn" type="button" id="${prefix}-test">${escapeHtml(testLabel)}</button>
      </div>
      <p class="sheet-note" data-${prefix}-result></p>
    </section>`;
}

/**
 * 绑定一个服务配置面板。
 *
 * @param {HTMLElement} root
 * @param {object} options
 * @param {'llm'|'tts'} options.prefix
 * @param {{getCached?:Function, refresh?:Function, save:Function, test?:Function}} options.service
 * @param {(state:any)=>string} options.formatStatus
 * @param {(result:any)=>string} options.formatTest
 * @param {(root:HTMLElement|Document)=>any} [options.testArgs]
 * @param {string} [options.savedNote] 保存成功后的说明
 * @param {string} [options.saveToast] 保存成功后的 toast
 * @param {string} [options.testPendingText] 测试中的说明
 * @param {string} [options.emptyBaseMessage] 地址为空时的提示
 * @param {string} [options.missingServiceText] 构建未接入时的状态
 */
export function bindServicePanel(root, {
  prefix,
  service,
  toast,
  formatStatus,
  formatTest,
  testArgs = () => undefined,
  savedNote = '已保存到服务端，下一次生效',
  saveToast = '已保存',
  testPendingText = '正在测试…',
  emptyBaseMessage = '请填写接口地址',
  missingServiceText = '当前构建未接入该服务',
}) {
  const statusNode = root.querySelector?.(`[data-${prefix}-status]`);
  const resultNode = root.querySelector?.(`[data-${prefix}-result]`);
  const baseInput = root.querySelector?.(`#${prefix}-base`);
  const modelInput = root.querySelector?.(`#${prefix}-model`);
  const keyInput = root.querySelector?.(`#${prefix}-key`);
  const saveButton = root.querySelector?.(`#${prefix}-save`);
  const testButton = root.querySelector?.(`#${prefix}-test`);

  if (!service) {
    if (statusNode) statusNode.textContent = missingServiceText;
    return;
  }

  // 用户正在输入时不要被 refresh 的迟到结果覆盖；保存成功后强制回填服务端归一化值
  const edited = new Set();
  for (const [name, input] of [['base', baseInput], ['model', modelInput]]) {
    input?.addEventListener('input', () => edited.add(name));
  }

  // 每次保存递增；刷新结果只有在保存前发出时才允许回填，避免旧状态覆盖新配置
  let stateVersion = 0;
  const apply = (state, { force = false, version = null } = {}) => {
    if (version !== null && version !== stateVersion) return;
    if (statusNode) statusNode.textContent = formatStatus(state);
    if (keyInput) keyInput.placeholder = keyPlaceholderOf(state);
    if (baseInput && (force || !edited.has('base'))) baseInput.value = state?.baseUrl ?? '';
    if (modelInput && (force || !edited.has('model'))) modelInput.value = state?.model ?? '';
  };

  apply(service.getCached?.() ?? null);
  const refreshing = service.refresh?.();
  if (refreshing && typeof refreshing.then === 'function') {
    const issuedAt = stateVersion;
    refreshing.then((state) => apply(state, { version: issuedAt })).catch((error) => {
      if (issuedAt === stateVersion && statusNode) statusNode.textContent = `读取失败：${error.message}`;
    });
  }

  saveButton?.addEventListener('click', async () => {
    const baseUrl = String(baseInput?.value ?? '').trim();
    const model = String(modelInput?.value ?? '').trim();
    const apiKey = String(keyInput?.value ?? '').trim();
    if (!baseUrl) {
      toast(emptyBaseMessage, 'warn', 4200);
      return;
    }
    if (!isHttpUrl(baseUrl)) {
      toast('接口地址需以 http:// 或 https:// 开头', 'warn', 4200);
      return;
    }

    const patch = { baseUrl, model };
    if (apiKey) patch.apiKey = apiKey;
    if (saveButton) saveButton.disabled = true;
    try {
      const state = await service.save(patch);
      stateVersion += 1;
      edited.clear();
      if (keyInput) keyInput.value = '';
      apply(state, { force: true });
      if (resultNode) resultNode.textContent = savedNote;
      toast(saveToast);
    } catch (error) {
      if (resultNode) resultNode.textContent = `保存失败：${error.message}`;
      toast(`保存失败：${error.message}`, 'warn', 5000);
    } finally {
      if (saveButton) saveButton.disabled = false;
    }
  });

  testButton?.addEventListener('click', async () => {
    if (testButton) testButton.disabled = true;
    if (resultNode) resultNode.textContent = testPendingText;
    try {
      const result = await service.test?.(testArgs(root));
      if (resultNode) resultNode.textContent = formatTest(result);
    } catch (error) {
      if (resultNode) resultNode.textContent = `测试失败：${error.message}`;
    } finally {
      if (testButton) testButton.disabled = false;
    }
  });
}
