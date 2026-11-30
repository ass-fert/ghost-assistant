/**
 * 设置控件渲染器（schema 驱动）。
 *
 * 只做两件事：
 *   1. 按字段类型把 value 渲染成控件（switch / range / number / select / text / timerange）；
 *   2. 把控件事件翻译成 onChange(key, value)，不关心值存到哪里。
 *
 * 所有字段统一使用 `data-setting` 标记，基础设置与开发者设置共用同一套渲染与绑定，
 * 新增一种字段类型时只改这个文件。
 */
import { fieldOf } from '../../core/settings-schema.js';
import { escapeHtml } from '../../shared/dom.js';

export const FIELD_ATTR = 'data-setting';

export function formatValue(value, step) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return '—';
  const stepValue = Number(step);
  const decimals = !Number.isFinite(stepValue) || stepValue >= 1 ? 0 : stepValue >= 0.1 ? 1 : stepValue >= 0.01 ? 2 : 3;
  return numeric.toFixed(decimals);
}

function optionList(field, dynamicOptions) {
  const out = [...(field.options ?? [])];
  if (field.optionsFrom) {
    const dynamic = dynamicOptions?.[field.optionsFrom] ?? [];
    if (field.default === '') out.unshift({ value: '', label: field.autoLabel ?? '自动（跟随识别语言）' });
    out.push(...dynamic);
  }
  return out;
}

function controlHtml(field, value, { dynamicOptions } = {}) {
  switch (field.type) {
    case 'switch':
      return `<button class="switch" type="button" role="switch" ${FIELD_ATTR}="${field.key}" aria-checked="${Boolean(value)}" aria-label="${escapeHtml(field.label)}"></button>`;
    case 'range':
      return `
        <div class="setting-range-row">
          <input class="setting-range" type="range" ${FIELD_ATTR}="${field.key}"
            min="${field.min}" max="${field.max}" step="${field.step}" value="${Number(value)}"
            aria-label="${escapeHtml(field.label)}" />
          <output class="setting-value">${formatValue(value, field.step)}${escapeHtml(field.unit ?? '')}</output>
        </div>`;
    case 'number':
      return `
        <div class="setting-range-row">
          <input class="text-input setting-number" type="number" ${FIELD_ATTR}="${field.key}"
            min="${field.min}" max="${field.max}" step="${field.step}" value="${Number(value)}" />
          <span class="setting-unit">${escapeHtml(field.unit ?? '')}</span>
        </div>`;
    case 'select': {
      const options = optionList(field, dynamicOptions);
      const current = String(value ?? '');
      const hasCurrent = options.some((option) => String(option.value) === current);
      // 动态选项可能消失（语音包被卸载）：保留真实值，不能悄悄显示成默认值
      const unavailable = current !== '' && !hasCurrent;
      const selected = hasCurrent ? current : String(field.default ?? '');
      const placeholder = unavailable
        ? `<option value="${escapeHtml(current)}" selected>${escapeHtml(current)}（当前不可用）</option>`
        : '';
      return `
        <select class="text-input setting-select" ${FIELD_ATTR}="${field.key}" aria-label="${escapeHtml(field.label)}">
          ${placeholder}
          ${options
            .map((option) => {
              const optionValue = String(option.value);
              const isSelected = !unavailable && optionValue === selected;
              return `<option value="${escapeHtml(optionValue)}" ${isSelected ? 'selected' : ''}>${escapeHtml(option.label)}</option>`;
            })
            .join('')}
        </select>`;
    }
    case 'timerange': {
      const [start = '', end = ''] = String(value ?? '').split('-');
      return `
        <div class="setting-time-range" ${FIELD_ATTR}="${field.key}" data-time-range>
          <input type="time" data-time-part="start" value="${escapeHtml(start)}" aria-label="开始时间" />
          <span class="setting-time-sep">–</span>
          <input type="time" data-time-part="end" value="${escapeHtml(end)}" aria-label="结束时间" />
        </div>`;
    }
    case 'text': {
      // suggestions 渲染成 datalist：在线音色名因服务商而异，既要能选也要能自己填
      const suggestions = Array.isArray(field.suggestions) ? field.suggestions.filter(Boolean) : [];
      const listId = suggestions.length ? `setting-suggest-${field.key}` : '';
      const list = listId
        ? `<datalist id="${listId}">${suggestions
          .map((item) => `<option value="${escapeHtml(String(item))}"></option>`)
          .join('')}</datalist>`
        : '';
      return `
        <input class="text-input setting-text" type="text" ${FIELD_ATTR}="${field.key}"
          value="${escapeHtml(String(value ?? ''))}" spellcheck="false"
          aria-label="${escapeHtml(field.label)}"${listId ? ` list="${listId}"` : ''} />${list}`;
    }
    default:
      return `<input class="text-input setting-text" type="text" ${FIELD_ATTR}="${field.key}" value="${escapeHtml(String(value ?? ''))}" spellcheck="false" aria-label="${escapeHtml(field.label)}" />`;
  }
}

/** 单个字段：标题 + 说明 + 控件。时间区间控件太宽，独占一行。 */
export function fieldHtml(field, value, options = {}) {
  const wide = field.type === 'timerange' ? ' setting-field-wide' : '';
  return `
    <div class="setting-field${wide}" data-field="${field.key}">
      <div class="setting-label">
        <span>${escapeHtml(field.label)}</span>
        ${field.hint ? `<small>${escapeHtml(field.hint)}</small>` : ''}
      </div>
      <div class="setting-control">${controlHtml(field, value, options)}</div>
    </div>`;
}

/** 一组字段（带可选小标题）。 */
export function groupHtml(title, fields, settings, options = {}) {
  const rows = fields
    .map((field) => (typeof field === 'string' ? fieldOf(field) : field))
    .filter(Boolean)
    .map((field) => fieldHtml(field, settings[field.key], options))
    .join('');
  return `
    <section class="setting-group">
      ${title ? `<h3 class="setting-group-title">${escapeHtml(title)}</h3>` : ''}
      ${rows}
    </section>`;
}

/**
 * 绑定所有设置控件。
 * - switch：点击立即生效；
 * - range：拖动时只更新数值显示，松手（change）才提交，避免每帧写 localStorage；
 * - timerange：两个时间输入合成一个 "HH:MM-HH:MM"，两端相同视为关闭；
 * - 其它控件：change 提交。
 */
export function bindFields(root, { onChange, dynamicOptions } = {}) {
  if (!root || typeof onChange !== 'function') return;

  for (const element of root.querySelectorAll(`[${FIELD_ATTR}]`)) {
    const key = element.getAttribute(FIELD_ATTR);
    const field = fieldOf(key);
    if (!field) continue;

    if (field.type === 'switch') {
      element.addEventListener('click', () => {
        const next = element.getAttribute('aria-checked') !== 'true';
        element.setAttribute('aria-checked', String(next));
        onChange(key, next);
      });
      continue;
    }

    if (field.type === 'range') {
      const output = element.parentElement?.querySelector('.setting-value');
      element.addEventListener('input', () => {
        if (output) output.textContent = `${formatValue(element.value, field.step)}${field.unit ?? ''}`;
      });
      element.addEventListener('change', () => onChange(key, Number(element.value)));
      continue;
    }

    if (field.type === 'timerange') {
      const start = element.querySelector('[data-time-part="start"]');
      const end = element.querySelector('[data-time-part="end"]');
      if (!start || !end) continue;
      const commit = () => {
        const value = start.value && end.value && start.value !== end.value ? `${start.value}-${end.value}` : '';
        onChange(key, value);
      };
      start.addEventListener('change', commit);
      end.addEventListener('change', commit);
      continue;
    }

    if (field.type === 'select') {
      element.addEventListener('change', () => onChange(key, element.value));
      continue;
    }

    if (field.type === 'number') {
      // 清空/乱填不回写 NaN 或 0，恢复到最近一次有效值；越界按 min/max 夹紧
      let lastValid = element.value;
      element.addEventListener('change', () => {
        const raw = String(element.value ?? '').trim();
        const numeric = Number(raw);
        if (raw === '' || !Number.isFinite(numeric)) {
          element.value = lastValid;
          return;
        }
        const min = Number.isFinite(field.min) ? field.min : -Infinity;
        const max = Number.isFinite(field.max) ? field.max : Infinity;
        const clamped = Math.min(max, Math.max(min, numeric));
        element.value = String(clamped);
        lastValid = element.value;
        onChange(key, clamped);
      });
      continue;
    }

    if (field.type === 'text' || field.type === undefined) {
      element.addEventListener('change', () => {
        const value = String(element.value ?? '').trim();
        element.value = value;
        onChange(key, value);
      });
      continue;
    }

    element.addEventListener('change', () => onChange(key, element.value));
  }

  // 动态选项变化后重渲染由调用方负责；这里只暴露给需要读取当前值的地方
  return dynamicOptions;
}
