/** 配置层回归：默认值、生产模式硬性要求、端口冲突与 LLM 映射。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { loadConfig } from '../server/config.mjs';

const ROOT = resolve(import.meta.dirname, '..');

const production = {
  GHOST_ENV: 'production',
  TOKEN: 'a'.repeat(32),
  ADMIN_PASSWORD: 'b'.repeat(16),
};

test('开发模式提供可用默认值并给出安全告警', () => {
  const config = loadConfig({});
  assert.equal(config.mode, 'development');
  assert.equal(config.bridgePort, 8899);
  assert.equal(config.adminPort, 8090);
  assert.equal(config.marketPort, 8091);
  assert.equal(config.bridgeToken, 'ghost-demo');
  assert.equal(config.adminPassword, 'ghost-admin');
  assert.equal(config.llm, null);
  assert.equal(config.warnings.length, 2);
});

test('生产模式缺少 TOKEN => 启动失败', () => {
  assert.throws(
    () => loadConfig({ ...production, TOKEN: '' }),
    /生产模式必须设置 TOKEN/,
  );
});

test('生产模式使用演示 TOKEN => 启动失败', () => {
  assert.throws(() => loadConfig({ ...production, TOKEN: 'ghost-demo' }), /生产模式必须设置 TOKEN/);
});

test('生产模式密码过短 => 启动失败', () => {
  assert.throws(
    () => loadConfig({ ...production, ADMIN_PASSWORD: 'short' }),
    /生产模式必须设置 ADMIN_PASSWORD/,
  );
});

test('生产模式使用演示密码 => 启动失败', () => {
  assert.throws(
    () => loadConfig({ ...production, ADMIN_PASSWORD: 'ghost-admin' }),
    /生产模式必须设置 ADMIN_PASSWORD/,
  );
});

test('生产模式合法配置 => 无告警通过', () => {
  const config = loadConfig(production);
  assert.equal(config.mode, 'production');
  assert.equal(config.production, true);
  assert.equal(config.warnings.length, 0);
  assert.equal(config.bridgeToken, production.TOKEN);
});

test('端口重复 => 启动失败', () => {
  assert.throws(() => loadConfig({ BRIDGE_PORT: '9000', ADMIN_PORT: '9000' }), /不能重复/);
});

test('非法端口 => 启动失败', () => {
  assert.throws(() => loadConfig({ ADMIN_PORT: '70000' }), /ADMIN_PORT/);
  assert.throws(() => loadConfig({ ADMIN_PORT: 'abc' }), /ADMIN_PORT/);
});

test('数据目录与市场目录解析为绝对路径', () => {
  const config = loadConfig({ GHOST_DATA_DIR: 'var/data', GHOST_MARKET_DIR: 'var/market', LLM_DISABLED: '1' });
  assert.equal(config.dataDir, resolve(ROOT, 'var/data'));
  assert.equal(config.marketDir, resolve(ROOT, 'var/market'));
});

test('LLM 配置映射与禁用开关', () => {
  const config = loadConfig({
    LLM_BASE_URL: 'https://api.example.com/v1',
    LLM_API_KEY: 'k',
    LLM_MODEL: 'model-x',
  });
  assert.deepEqual(config.llm, {
    baseUrl: 'https://api.example.com/v1',
    apiKey: 'k',
    model: 'model-x',
  });
  assert.equal(loadConfig({ LLM_BASE_URL: 'https://api.example.com', LLM_DISABLED: '1' }).llm, null);
});

test('AstrBot 默认配置与端口校验', () => {
  const config = loadConfig({});
  assert.equal(config.astrbot.enabled, true);
  assert.equal(config.astrbot.mode, 'local');
  assert.equal(config.astrbot.port, 6185);
  assert.equal(config.astrbot.autoStart, true);
  assert.equal(config.astrbot.dashboardHost, '127.0.0.1');
  assert.equal(config.astrbot.baseUrl, 'http://127.0.0.1:6185');
  assert.throws(() => loadConfig({ ASTRBOT_MODE: 'cloud' }), /ASTRBOT_MODE/);
  assert.throws(() => loadConfig({ ASTRBOT_DASHBOARD_HOST: '10.0.0.1' }), /ASTRBOT_DASHBOARD_HOST/);
  assert.throws(() => loadConfig({ ASTRBOT_BASE_URL: 'ftp://x' }), /ASTRBOT_BASE_URL/);
  assert.throws(
    () => loadConfig({ BRIDGE_PORT: '7000', ADMIN_PORT: '7001', MARKET_PORT: '7002', ASTRBOT_PORT: '7000' }),
    /不能重复/,
  );
});

test('AstrBot 环境变量可覆盖端口、模式与密钥', () => {
  const config = loadConfig({
    ASTRBOT_MODE: 'remote',
    ASTRBOT_PORT: '7003',
    ASTRBOT_BASE_URL: 'http://192.168.1.8:6185',
    ASTRBOT_API_KEY: 'abk_env',
    ASTRBOT_ENABLED: '0',
    ASTRBOT_AUTO_START: '0',
    ASTRBOT_AUTO_INSTALL: '1',
  });
  assert.equal(config.astrbot.mode, 'remote');
  assert.equal(config.astrbot.port, 7003);
  assert.equal(config.astrbot.baseUrl, 'http://192.168.1.8:6185');
  assert.equal(config.astrbot.apiKey, 'abk_env');
  assert.equal(config.astrbot.enabled, false);
  assert.equal(config.astrbot.autoStart, false);
  assert.equal(config.astrbot.autoInstall, true);
});
