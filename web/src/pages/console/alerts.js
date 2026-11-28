/**
 * 控制台 · 告警：规则增删/启停 + 最近触发记录。
 */
import { h, fmtTime } from '../../shared/dom.js';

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
    h('p', { class: 'pane-note', text: '支持的字段：设备 value / state，传感器 value。表达式示例：sensor_living_01.value > 27 && ac_living_01.state == "off"' }));

  async function reload() {
    const rules = await db.listAlertRules();
    list.innerHTML = '';
    if (!rules.length) list.append(h('div', { class: 'empty', text: '还没有告警规则' }));
    for (const rule of rules) {
      const toggle = h('button', { class: 'switch', type: 'button', role: 'switch', 'aria-checked': String(rule.enabled !== false) });
      toggle.addEventListener('click', async () => {
        rule.enabled = !(rule.enabled !== false);
        await db.saveAlertRule(rule);
        toggle.setAttribute('aria-checked', String(rule.enabled));
        alerts?.setRules(await db.listAlertRules());
      });
      list.append(h('div', { class: 'item' },
        h('div', { class: 'item-main' },
          h('div', { class: 'item-title' }, rule.name, ' ', h('span', { class: `badge ${rule.severity === 'critical' ? 'danger' : rule.severity === 'warn' ? 'warn' : 'muted'}`, text: rule.severity })),
          h('div', { class: 'item-sub', text: `${rule.expr} · 持续 ${rule.forSeconds ?? 0}s · 冷却 ${rule.cooldownSeconds ?? 0}s` })),
        h('div', { class: 'item-actions' },
          h('button', {
            class: 'mini-btn danger', type: 'button', text: '删除', onclick: async () => {
              await db.deleteAlertRule(rule.id);
              alerts?.setRules(await db.listAlertRules());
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
        h('span', { class: `badge ${event.severity === 'critical' ? 'danger' : event.severity === 'warn' ? 'warn' : 'muted'}`, text: event.severity ?? 'info' })));
    }
  }

  submit.addEventListener('click', async () => {
    const name = nameInput.value.trim();
    const expr = exprInput.value.trim();
    if (!name || !expr) {
      ui?.toast('名称和表达式不能为空');
      return;
    }
    const rule = {
      id: `rule_${Date.now().toString(36)}`,
      name,
      expr,
      forSeconds: Number(forInput.value) || 0,
      severity: severitySelect.value,
      cooldownSeconds: Number(cooldownInput.value) || 300,
      enabled: true,
    };
    await db.saveAlertRule(rule);
    alerts?.setRules(await db.listAlertRules());
    nameInput.value = '';
    exprInput.value = '';
    ui?.toast('告警规则已保存');
    reload();
  });

  pane.append(formBox, list, events);
  body.append(pane);
  await reload();
  return null;
}
