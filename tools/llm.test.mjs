/**
 * 模型服务配置（M1）：掩码、校验、持久化与连通性测试。
 * 不访问真实网络：fetch 在用例内替换，结束时恢复。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  Agent,
  LLM_CONFIG_KEYS,
  maskLlmStatus,
  normalizeBaseUrl,
  normalizeLlmPatch,
} from '../server/agent/index.mjs';

function createStore(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getConfig(key, fallback) {
      return map.has(key) ? map.get(key) : fallback;
    },
    setConfig(key, value) {
      map.set(key, value);
    },
  };
}

const ENV_LLM = { baseUrl: 'https://env.example.com/v1', apiKey: 'sk-env-secret-9999', model: 'env-model' };

test('maskLlmStatus 只暴露尾号，不返回明文', () => {
  const status = maskLlmStatus({ baseUrl: 'https://x/v1', apiKey: 'sk-abcdef1234', model: 'm' }, { source: 'settings' });
  assert.equal(status.configured, true);
  assert.equal(status.keyTail, '1234');
  assert.equal(status.maskedKey, '••••1234');
  assert.ok(!JSON.stringify(status).includes('sk-abcdef1234'));
});

test('maskLlmStatus 对未配置给出空状态', () => {
  assert.deepEqual(maskLlmStatus(null, { source: 'env' }), {
    configured: false, source: 'none', baseUrl: '', model: '', hasKey: false, keyTail: '', maskedKey: '',
  });
});

test('normalizeLlmPatch 校验地址、协议与模型', () => {
  assert.deepEqual(normalizeLlmPatch({ baseUrl: 'https://api.example.com/v1/', model: '' }), {
    baseUrl: 'https://api.example.com/v1',
    model: 'gpt-4o-mini',
    apiKey: '',
  });
  assert.throws(() => normalizeLlmPatch({ baseUrl: '' }), /接口地址不能为空/);
  assert.throws(() => normalizeLlmPatch({ baseUrl: 'not a url' }), /不是合法 URL/);
  assert.throws(() => normalizeLlmPatch({ baseUrl: 'file:///etc/passwd' }), /只支持 http\/https/);
  assert.throws(() => normalizeLlmPatch({ baseUrl: 'https://x/v1', apiKey: 'k'.repeat(513) }), /过长/);
});

test('normalizeBaseUrl 补全 /chat/completions', () => {
  assert.equal(normalizeBaseUrl('https://x/v1'), 'https://x/v1/chat/completions');
  assert.equal(normalizeBaseUrl('https://x/v1/chat/completions'), 'https://x/v1/chat/completions');
  assert.equal(normalizeBaseUrl(''), '');
});

test('未配置时 Agent 走规则兜底，状态来源为 none', () => {
  const agent = new Agent({ store: createStore() });
  assert.equal(agent.llmEnabled, false);
  assert.deepEqual(agent.llmStatus(), {
    configured: false, source: 'none', baseUrl: '', model: '', hasKey: false, keyTail: '', maskedKey: '',
  });
});

test('环境变量配置作为默认值，来源标记 env', () => {
  const agent = new Agent({ store: createStore(), llm: ENV_LLM });
  assert.equal(agent.llmEnabled, true);
  const status = agent.llmStatus();
  assert.equal(status.source, 'env');
  assert.equal(status.keyTail, '9999');
  assert.ok(!JSON.stringify(status).includes('sk-env-secret-9999'));
});

test('平板保存配置后立即生效，并覆盖环境变量', () => {
  const store = createStore();
  const agent = new Agent({ store, llm: ENV_LLM });
  const status = agent.configureLlm({
    baseUrl: 'https://api.example.com/v1',
    model: 'qwen-plus',
    apiKey: 'sk-tablet-5678',
  });
  assert.equal(status.source, 'settings');
  assert.equal(status.model, 'qwen-plus');
  assert.equal(status.keyTail, '5678');
  assert.equal(store.getConfig(LLM_CONFIG_KEYS.baseUrl), 'https://api.example.com/v1');
  assert.equal(store.getConfig(LLM_CONFIG_KEYS.apiKey), 'sk-tablet-5678');
  assert.equal(agent.llmEnabled, true);
  assert.ok(!JSON.stringify(status).includes('sk-tablet-5678'));
});

test('再次保存只改地址/模型时保留原密钥；clearKey 才清空', () => {
  const store = createStore();
  const agent = new Agent({ store });
  agent.configureLlm({ baseUrl: 'https://a/v1', model: 'm1', apiKey: 'sk-keep-1111' });
  agent.configureLlm({ baseUrl: 'https://b/v1', model: 'm2' });
  assert.equal(store.getConfig(LLM_CONFIG_KEYS.apiKey), 'sk-keep-1111');
  agent.configureLlm({ baseUrl: 'https://b/v1', model: 'm2', clearKey: true });
  assert.equal(store.getConfig(LLM_CONFIG_KEYS.apiKey), '');
  assert.equal(agent.llmStatus().hasKey, false);
});

test('非法配置被拒绝且不写 store', () => {
  const store = createStore();
  const agent = new Agent({ store });
  assert.throws(() => agent.configureLlm({ baseUrl: 'ftp://x' }), /只支持 http\/https/);
  assert.equal(store.getConfig(LLM_CONFIG_KEYS.baseUrl, null), null);
  assert.equal(agent.llmEnabled, false);
});

test('testLlm 未配置时直接返回失败', async () => {
  const agent = new Agent({ store: createStore() });
  assert.deepEqual(await agent.testLlm(), { ok: false, error: '尚未配置模型服务' });
});

test('testLlm 发最小请求且不带工具定义', async () => {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body), headers: init.headers });
    return new Response(JSON.stringify({
      model: 'gpt-4o-mini',
      choices: [{ message: { content: '可用' } }],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const agent = new Agent({ store: createStore() });
    agent.configureLlm({ baseUrl: 'https://api.example.com/v1', model: 'gpt-4o-mini', apiKey: 'sk-test-4242' });
    const result = await agent.testLlm();
    assert.equal(result.ok, true);
    assert.equal(result.reply, '可用');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://api.example.com/v1/chat/completions');
    assert.equal(calls[0].body.tools, undefined, '测试连接不应带 tools');
    assert.equal(calls[0].headers.authorization, 'Bearer sk-test-4242');
  } finally {
    globalThis.fetch = original;
  }
});

test('testLlm 把上游错误转成可读结果', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response('bad key', { status: 401 });
  try {
    const agent = new Agent({ store: createStore() });
    agent.configureLlm({ baseUrl: 'https://api.example.com/v1', apiKey: 'sk-bad-0000' });
    const result = await agent.testLlm();
    assert.equal(result.ok, false);
    assert.match(result.error, /HTTP 401/);
  } finally {
    globalThis.fetch = original;
  }
});
