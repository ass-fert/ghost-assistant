/**
 * 技能层：确定性意图 → 槽位 → 步骤 → 执行，以及「命中即不调模型」的可验证性。
 *
 * 覆盖 v0.5 M2 的两条验收：
 *   - 技能命中时无 LLM / AstrBot 调用，指标（命中数、跳过率）可在状态里看到；
 *   - 高风险的步骤必须经过屏幕确认（awaitRisk），技能层不能绕开。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { Agent } from '../server/agent/index.mjs';
import { SKILLS, matchSkill } from '../server/agent/skills/index.mjs';
import { executeSkill } from '../server/agent/skills/executor.mjs';
import { createSkillMetrics, SKILL_METRICS_KEY, summarizeMetrics } from '../server/agent/skills/metrics.mjs';

function fakeStore() {
  const config = new Map();
  const store = {
    config,
    chats: [],
    audits: [],
    getConfig: (key, fallback) => (config.has(key) ? config.get(key) : fallback),
    setConfig: (key, value) => config.set(key, value),
    addChat: (row) => {
      store.chats.push(row);
    },
    listChat: () => ({ items: [], total: 0 }),
    searchMemory: () => [],
    addAudit: (row) => {
      store.audits.push(row);
    },
  };
  return store;
}

function recordingContext(overrides = {}) {
  const controls = [];
  const spoken = [];
  return {
    controls,
    spoken,
    send() {},
    speak: (text, emotion) => spoken.push({ text, emotion }),
    control: async (deviceId, cmd, options) => {
      controls.push({ deviceId, cmd, options });
      return true;
    },
    ...overrides,
  };
}

test('技能匹配：场景 / 查询 / 槽位，不抢设备控制', () => {
  assert.equal(matchSkill('晚安')?.skill.id, 'scene.night');
  assert.equal(matchSkill('我回来了')?.skill.id, 'scene.home');
  assert.equal(matchSkill('看电影吧')?.skill.id, 'scene.movie');
  assert.equal(matchSkill('现在几点')?.skill.id, 'query.time');
  assert.equal(matchSkill('今天星期几')?.skill.id, 'query.date');
  assert.equal(matchSkill('有什么设备')?.skill.id, 'device.list');

  const climate = matchSkill('卧室湿度多少');
  assert.equal(climate?.skill.id, 'query.climate');
  assert.equal(climate.slots.room, 'bedroom');
  assert.equal(climate.slots.roomName, '卧室');

  // 设备控制必须留给 rules / 工具，不能被技能截胡
  assert.equal(matchSkill('打开客厅灯'), null);
  assert.equal(matchSkill('把空调调到 24 度'), null);
  assert.equal(matchSkill('我出门带伞吗'), null, '排除词应生效');
  assert.equal(matchSkill(''), null);
});

test('技能执行：按序下发步骤，低风险不需要确认', async () => {
  const skill = SKILLS.find((item) => item.id === 'scene.night');
  const ctx = recordingContext();
  const store = fakeStore();
  const result = await executeSkill(skill, {}, ctx, { now: new Date(2026, 10, 29), store });

  assert.equal(result.source, 'skill');
  assert.equal(result.skillId, 'scene.night');
  assert.equal(result.actions, skill.steps.length);
  assert.deepEqual(
    ctx.controls.map((item) => item.deviceId),
    skill.steps.map((step) => step.deviceId),
    '步骤顺序应与定义一致',
  );
  assert.ok(ctx.controls.every((item) => item.options.awaitRisk === false), '低风险设备不应要求确认');
  assert.equal(store.audits.length, skill.steps.length, '每个步骤都应写审计');
});

test('技能执行：高风险步骤强制 awaitRisk，被拒绝时整体回退', async () => {
  const risky = {
    id: 'test.lock',
    kind: 'scene',
    speech: '门锁已打开。',
    steps: [{ deviceId: 'lock_entry_01', cmd: { state: 'unlocked' } }],
  };
  const seen = [];
  const ctx = recordingContext({
    control: async (deviceId, cmd, options) => {
      seen.push({ deviceId, cmd, options });
      return false; // 用户拒绝
    },
  });
  const result = await executeSkill(risky, {}, ctx, { devices: [{ deviceId: 'lock_entry_01', deviceType: 'lock' }] });
  assert.equal(result, null, '拒绝后应回退，而不是假装成功');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].options.awaitRisk, true, '高风险步骤必须走屏幕确认');
});

test('技能指标：命中、LLM 调用与跳过率，且持久化到 store', () => {
  const store = fakeStore();
  const metrics = createSkillMetrics({ store, logger: { log() {} } });
  metrics.hit('scene.home');
  metrics.hit('scene.home');
  metrics.reply('llm');
  metrics.reply('rule');

  const summary = metrics.snapshot();
  assert.equal(summary.totalHits, 2);
  assert.equal(summary.hits['scene.home'], 2);
  assert.equal(summary.llmCalls, 1);
  assert.equal(summary.skipRate, Number((2 / 3).toFixed(3)));
  assert.ok(store.config.has(SKILL_METRICS_KEY), '指标应落 store');

  // 脏数据归一化：负数、未知来源都不应污染统计
  const dirty = summarizeMetrics({ hits: { a: -1, b: 2 }, totalHits: -5, replies: { llm: -1, nope: 9 } });
  assert.equal(dirty.totalHits, 0);
  assert.deepEqual(dirty.hits, { b: 2 });
  assert.equal(dirty.replies.llm, 0);
  assert.equal(dirty.replies.nope, undefined);
});

test('Agent：技能命中时不调用 AstrBot / LLM，并记录指标', async () => {
  const store = fakeStore();
  let astrbotCalls = 0;
  const astrbot = {
    isReady: () => true,
    chat: async () => {
      astrbotCalls += 1;
      throw new Error('技能命中时不应调用 AstrBot');
    },
  };
  const agent = new Agent({ store, llm: null, astrbot, logger: { log() {}, warn() {}, error() {} } });
  const ctx = recordingContext();

  const result = await agent.handleUtterance('晚安', ctx);
  assert.equal(result.ok, true);
  assert.equal(result.source, 'skill');
  assert.equal(result.skillId, 'scene.night');
  assert.equal(astrbotCalls, 0, '技能命中必须跳过 AstrBot');
  assert.equal(ctx.controls.length, 4, '场景步骤应全部执行');
  assert.ok(ctx.spoken.at(-1).text.includes('晚安'));

  const metrics = agent.skillMetrics();
  assert.equal(metrics.totalHits, 1);
  assert.equal(metrics.replies.skill, 1);
  assert.equal(metrics.replies.llm, 0);
  assert.equal(metrics.replies.astrbot, 0);
  assert.equal(metrics.skipRate, 1);

  // 非技能话语仍走原链路（这里没有配置模型，最终落规则兜底）
  const chat = await agent.handleUtterance('打开客厅灯', ctx);
  assert.equal(chat.source, 'rule');
  assert.equal(agent.skillMetrics().totalHits, 1, '未命中不应记命中');
  assert.equal(agent.skillMetrics().replies.rule, 1);
});
