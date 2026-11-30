/**
 * 设置 · 助手：模型服务（服务端密钥只显示尾号）、对话、语音与在线语音合成。
 *
 * 模型服务与在线语音共用 service-config 的「状态 + 地址 + 模型 + 密钥」面板，
 * 本文件只保留两者的状态文案、测试结果格式与页面编排。
 */
import { sectionsOfGroup } from '../../core/settings-schema.js';
import { escapeHtml } from '../../shared/dom.js';
import { groupHtml } from './fields.js';
import { bindServicePanel, servicePanelHtml } from './service-config.js';

export function llmStatusText(state) {
  if (!state) return '正在读取服务端配置…';
  if (!state.configured) return '未配置 · 当前走规则兜底';
  const source = state.source === 'env' ? '环境变量' : state.source === 'settings' ? '平板设置' : '服务端';
  const key = state.hasKey ? ` · 密钥尾号 ${state.keyTail}` : ' · 无密钥';
  return `已配置（${source}）· ${state.model}${key}`;
}

export function llmPanelHtml(state) {
  return servicePanelHtml({
    prefix: 'llm',
    panelId: 'llm-panel',
    title: '模型服务',
    status: llmStatusText(state),
    state,
    statusAttribute: 'data-llm-status',
    baseHint: 'OpenAI 兼容，填到 /v1 即可',
    modelHint: '如 gpt-4o-mini、qwen-plus',
    modelPlaceholder: 'gpt-4o-mini',
    keyHint: '只写入服务端；界面与导出都不会带出明文',
    testLabel: '测试连接',
  });
}

export function ttsStatusText(state) {
  if (!state) return '正在读取在线语音配置…';
  if (!state.configured) return '未配置在线语音 · 仍可使用本地音色';
  const source = state.source === 'env' ? '环境变量' : state.source === 'settings' ? '平板设置' : '服务端';
  const key = state.hasKey ? ` · 密钥尾号 ${state.keyTail}` : ' · 无密钥';
  return `已配置（${source}）· ${state.model}${key}`;
}

export function ttsPanelHtml(state) {
  return servicePanelHtml({
    prefix: 'tts',
    panelId: 'tts-panel',
    title: '在线语音合成',
    status: ttsStatusText(state),
    state,
    statusAttribute: 'data-tts-status',
    baseHint: 'OpenAI 兼容，填到 /v1 即可',
    modelHint: '如 tts-1、CosyVoice2-0.5B',
    modelPlaceholder: 'tts-1',
    keyHint: '只写入服务端；音色在上方「语音」分组里填写',
    testLabel: '测试合成',
  });
}

function fieldsOf(sectionId) {
  return sectionsOfGroup('assistant').find((section) => section.id === sectionId)?.fields ?? [];
}

export function voicePackPanelHtml({ label = '', supported = false } = {}) {
  return `
    <section class="setting-group" id="voice-pack-panel">
      <h3 class="setting-group-title">本地语音包</h3>
      <p class="sheet-note">当前引擎：${escapeHtml(label || '系统默认')}</p>
      <p class="sheet-note">语音包由系统语音设置安装；装完回到这里会自动刷新，再在「本地音色」里选择。</p>
      <div class="setting-actions">
        <button class="btn accent" type="button" id="tts-open-voices" ${supported ? '' : 'disabled'}>下载 / 管理语音包</button>
        <button class="btn" type="button" id="tts-refresh-voices">刷新音色</button>
      </div>
      <p class="sheet-note" data-voice-pack-result>${supported ? '' : '当前环境无法打开系统语音设置，请在系统设置里安装语音包。'}</p>
    </section>`;
}

export function renderAssistant({ settings, dynamicOptions, llmState, ttsState, voice = null }) {
  return `
    ${llmPanelHtml(llmState)}
    ${groupHtml('对话', fieldsOf('dialogue'), settings, { dynamicOptions })}
    ${groupHtml('语音', fieldsOf('voice'), settings, { dynamicOptions })}
    ${voicePackPanelHtml({
      label: voice?.nativeEngineLabel ?? '',
      supported: Boolean(voice?.nativeVoiceDataSupported),
    })}
    ${ttsPanelHtml(ttsState)}
  `;
}

function llmTestText(result) {
  if (!result?.ok) return `连接失败：${result?.error ?? '未知原因'}`;
  return `连接正常 · ${result.latencyMs}ms${result.model ? ` · ${result.model}` : ''}${result.reply ? ` · 回复「${result.reply}」` : ''}`;
}

function ttsTestText(result) {
  if (!result?.ok) return `合成失败：${result?.error ?? '未知原因'}`;
  return `合成正常 · ${result.bytes} 字节 · ${result.latencyMs}ms · 音色 ${result.voice}`;
}

/** LLM / 本地语音包 / 在线语音面板的绑定；字段控件由 index.js 统一绑定。 */
export function bindAssistant(root, { llm, tts = null, voice = null, toast, settings = {}, rerender = null }) {
  bindServicePanel(root, {
    prefix: 'llm',
    service: llm,
    toast,
    formatStatus: llmStatusText,
    formatTest: llmTestText,
    testPendingText: '正在测试连接…',
    savedNote: '已保存到服务端，下一次对话生效',
    saveToast: '模型服务已保存',
    emptyBaseMessage: '请填写接口地址',
    missingServiceText: '当前构建未接入模型服务',
  });

  bindVoicePackPanel(root, { voice, toast, rerender });

  bindServicePanel(root, {
    prefix: 'tts',
    service: tts,
    toast,
    formatStatus: ttsStatusText,
    formatTest: ttsTestText,
    testArgs: (scope) => {
      const input = scope?.querySelector?.('[data-setting="ttsOnlineVoice"]');
      return String(input?.value ?? settings.ttsOnlineVoice ?? '').trim();
    },
    testPendingText: '正在合成一句测试语音…',
    savedNote: '已保存到服务端，下一次播报生效',
    saveToast: '在线语音已保存',
    emptyBaseMessage: '请填写在线语音接口地址',
    missingServiceText: '当前构建未接入在线语音',
  });
}

function bindVoicePackPanel(root, { voice, toast, rerender }) {
  const resultNode = root.querySelector?.('[data-voice-pack-result]');

  root.querySelector?.('#tts-open-voices')?.addEventListener('click', () => {
    if (!voice?.openVoiceData?.()) {
      toast('当前环境无法打开系统语音设置', 'warn', 4200);
      return;
    }
    if (resultNode) resultNode.textContent = '已打开系统语音设置；装完语音包回到这里会自动刷新。';
  });

  root.querySelector?.('#tts-refresh-voices')?.addEventListener('click', () => {
    const voices = voice?.refreshVoices?.() ?? [];
    rerender?.();
    if (voices.length) toast(`已刷新：${voices.length} 个本地音色`);
    else toast('没有检测到中文音色，请先安装语音包', 'warn', 4200);
  });
}
