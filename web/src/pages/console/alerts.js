/**
 * 控制台 · 告警：规则增删/启停 + 最近触发记录。
 *
 * 保存前用 core 的 parseRule 做一次严格校验：非法表达式直接给出中文原因，
 * 而不是先入库、等引擎每 5 秒静默跳过。
 */
import { parseRule } from '../../core/alerts.js';
import { h, fmtTime } from '../../shared/dom.js';

/** 空输入用默认值，0 是合法值（不能被 `||` 吃掉）。 */
function numberOr(value, fallback) {
  const raw = String(value ?? '').trim();
  if (raw === '') return fallback;
  const numeric = Number(raw);
  return Number.isFinite(numeric) ? Math.max(0, numeric) : fallback;
}

function severityBadge(severity) {
  const tone = severity === 'critical' ? 'danger' : severity === 'warn' ? 'warn' : 'muted';
  return h('span', { class: `badge ${tone}`, text: severity ?? 'info' });
}

export async function renderAlerts({ db, alerts, ui }, body) {
  if (!db) {
    body.append(h('div', { class: 'empty', text: '存储模块未就绪' }));
    return null;
  }
  const pane = h('div', { class: 'pane' });
  const nameInput = h('input', { class: 'text-input', placeholder: '如：客厅过热' });
  const exprInput = h('input', { class: 'text-input', placeholder: 'sensor_living_01.value > 28' });
  const forInput = h('input', { class: 'text-input', type: 'number', min: '0', value: '0', placeholder: '秒' });
  const severitySelect = h('select', { class: 'text-input' },
    h('option', { value: 'info', text: '提示' }),
    h('option', { value: 'warn', text: '警告', selected: 'selected' }),
    h('option', { value: 'critical', text: '严重' }));
  const cooldownInput = h('input', { class: 'text-input', type: 'number', min: '0', value: '300' });
  const submit = h('button', { class: 'btn accent', type: 'button', text: '添加规则' });
  const errorNode = h('p', { class: 'pane-note', style: 'color:#b4462f', hidden: true });
  const list = h('div', { class: 'pane' });
  const events = h('div', { class: 'pane' });

  const formBox = h('div', { class: 'chart-box' },
    h('div', { class: 'field-grid' },
      h('div', { class: 'field-block' }, h('label', { text: '名称' }), nameInput),
      h('div', { class: 'field-block' }, h('label', { text: '条件表达式' }), exprInput),
      h('div', { class: 'field-block' }, h('label', { text: '持续（秒）' }), forInput),
      h('div', { class: 'field-block' }, h('label', { text: '级别' }), severitySelect),
      h('div', { class: 'field-block' }, h('label', { text: '冷却（秒）' }), cooldownInput),
      h('div', { class: 'field-block' }, h('label', { text: ' ' }), submit)),
    errorNode,
    h('p', { class: 'pane-note', text: '支持的字段：设备 value / state，传感器 value。表达式示例：sensor_living_01.value > 27 && ac_living_01.state == "off"' }));

  function showError(message) {
    errorNode.textContent = message;
    errorNode.hidden = false;
  }

  async function syncEngine() {
    alerts?.setRules(await db.listAlertRules());
  }

  async function reload() {
    const rules = await db.listAlertRules();
    list.innerHTML = '';
    if (!rules.length) list.append(h('div', { class: 'empty', text: '还没有告警规则' }));
    for (const rule of rules) {
      const enabled = rule.enabled !== false;
      const toggle = h('button', {
        class: 'switch',
        type: 'button',
        role: 'switch',
        'aria-checked': String(enabled),
        'aria-label': `${rule.name}${enabled ? '停用' : '启用'}`,
      });
      toggle.addEventListener('click', async () => {
        const next = !(rule.enabled !== false);
        toggle.disabled = true;
        try {
          const updated = { ...rule, enabled: next };
          await db.saveAlertRule(updated);
          rule.enabled = next;
          toggle.setAttribute('aria-checked', String(next));
          await syncEngine();
        } catch (error) {
          ui?.toast(`保存失败：${error.message}`, 'warn', 5000);
        } finally {
          toggle.disabled = false;
        }
      });

      list.append(h('div', { class: 'item' },
        h('div', { class: 'item-main' },
          h('div', { class: 'item-title' }, rule.name, ' ', severityBadge(rule.severity)),
          h('div', { class: 'item-sub', text: `${rule.expr} · 持续 ${rule.forSeconds ?? 0}s · 冷却 ${rule.cooldownSeconds ?? 0}s` })),
        h('div', { class: 'item-actions' },
          h('button', {
            class: 'mini-btn danger',
            type: 'button',
            text: '删除',
            onclick: async () => {
              const accepted = ui?.requestConfirm
                ? await ui.requestConfirm({
                  title: '删除告警规则？',
                  text: `「${rule.name}」删除后不会影响历史触发记录。`,
                  okLabel: '删除',
                })
                : true;
              if (!accepted) return;
              await db.deleteAlertRule(rule.id);
              await syncEngine();
              reload();
            },
          }),
          toggle)));
    }

    const recent = await db.listAlertEvents(12);
    events.innerHTML = '';
    events.append(h('p', { class: 'pane-title', text: '最近触发' }));
    if (!recent.length) events.append(h('div', { class: 'empty', text: '暂无告警记录' }));
    for (const event of recent) {
      events.append(h('div', { class: 'item' },
        h('div', { class: 'item-main' },
          h('div', { class: 'item-title', text: event.msg ?? event.ruleId }),
          h('div', { class: 'item-sub', text: `${fmtTime(event.ts)} · ${event.deviceId ?? ''}` })),
        severityBadge(event.severity)));
    }
  }

  submit.addEventListener('click', async () => {
    errorNode.hidden = true;
    const name = nameInput.value.trim();
    const expr = exprInput.value.trim();
    if (!name || !expr) {
      showError('名称和表达式不能为空');
      return;
    }

    const draft = {
      id: `rule_${Date.now().toString(36)}`,
      name,
      expr,
      severity: severitySelect.value,
      cooldownSeconds: numberOr(cooldownInput.value, 300),
      enabled: true,
    };
    const forSeconds = numberOr(forInput.value, 0);
    // 留空 / 0 表示不等待；只有明确大于 0 才写入，避免吃掉表达式里的 “for 5s” 后缀
    if (forSeconds > 0) draft.forSeconds = forSeconds;

    let parsed;
    try {
      parsed = parseRule(draft);
    } catch (error) {
      showError(error.message);
      return;
    }

    // 只保存可序列化的字段：parseRule 结果里还带 test / comparisons 函数与引用
    const record = {
      id: parsed.id,
      name: parsed.name,
      expr: parsed.expr,
      forSeconds: parsed.forSeconds,
      cooldownSeconds: parsed.cooldownSeconds,
      severity: parsed.severity,
      enabled: true,
    };

    submit.disabled = true;
    try {
      await db.saveAlertRule(record);
      await syncEngine();
      nameInput.value = '';
      exprInput.value = '';
      ui?.toast('告警规则已保存');
      await reload();
    } catch (error) {
      showError(`保存失败：${error.message}`);
    } finally {
      submit.disabled = false;
    }
  });

  pane.append(formBox, list, events);
  body.append(pane);
  await reload();
  return null;
}
