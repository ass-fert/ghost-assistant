/**
 * AstrBot 内置运行时：把「配置 / 安装 / 进程监管 / OpenAPI 对话」组合成一个门面。
 *
 * 对上层只暴露稳定接口：
 *   status() / start() / stop() / restart() / install() / updateSettings()
 *   chat() / testConnection() / close()
 *
 * 生命周期由 server/app.mjs 负责；本模块不读 process.env，也不创建其它领域。
 */
import { randomBytes } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { join, resolve } from 'node:path';
import { createAstrBotClient, AstrBotError, isProviderMissingReply } from './client.mjs';
import { applyDashboardBinding, readDashboardUsername, syncLlmProvider } from './astrbot-config.mjs';
import { installAstrBot, inspectInstallation } from './installer.mjs';
import { HOST_KINDS, createHost } from './host/index.mjs';
import { TRANSPORT_KINDS, createTransport } from './transport/index.mjs';
import { VENDOR_DIR, inspectVendor } from './vendor.mjs';
import {
  ASTRBOT_DEFAULTS,
  MASK,
  SECRET_FIELDS,
  SETTINGS_KEY,
  connectionFingerprint,
  normalizeSettings,
  publicSettings,
  validateSettings,
} from './settings.mjs';

const MAX_INSTALL_LOGS = 240;

function memoryStore() {
  const data = new Map();
  return {
    getConfig: (key, fallback) => (data.has(key) ? data.get(key) : fallback),
    setConfig: (key, value) => {
      data.set(key, value);
    },
  };
}

function generatePassword() {
  // 满足 AstrBot 复杂度策略：至少 8 位，且包含大写、小写与数字。
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const all = upper + lower + digits;
  const bytes = randomBytes(18);
  const pick = (alphabet, index) => alphabet[bytes[index] % alphabet.length];
  const chars = [pick(upper, 0), pick(lower, 1), pick(digits, 2)];
  for (let index = 3; index < bytes.length; index += 1) chars.push(pick(all, index));
  return `Ghost-${chars.join('')}`;
}

function resolvePaths(settings, dataDir) {
  const rootDir = settings.rootDir ? resolve(settings.rootDir) : join(dataDir, 'astrbot');
  const baseUrl =
    settings.mode === 'local' ? `http://127.0.0.1:${settings.port}` : settings.baseUrl;
  return { ...settings, rootDir, baseUrl };
}

function messageOf(error) {
  return String(error?.message ?? error ?? '未知错误');
}

function firstLanAddress() {
  for (const list of Object.values(networkInterfaces())) {
    for (const item of list ?? []) {
      if (item.family === 'IPv4' && !item.internal && !item.address.startsWith('169.254.')) {
        return item.address;
      }
    }
  }
  return '127.0.0.1';
}

/**
 * @param {object} options
 * @param {object} options.store 需要 getConfig/setConfig
 * @param {object} [options.defaults] server/config.mjs 提供的环境默认值
 * @param {string} [options.dataDir] 默认安装目录的父目录
 * @param {Console|object} [options.logger]
 * @param {object} [options.pythonHost] Android/Chaquopy 注入的进程内宿主；有它就是 inprocess 宿主
 * @param {Function} [options.hostFactory] 宿主工厂（process / inprocess），测试注入
 * @param {Function} [options.transportFactory] 传输工厂（http / direct），测试注入
 * @param {Function} [options.installer] 测试注入
 * @param {Function} [options.clientFactory] 测试注入
 * @param {Function} [options.installationInspector] 平台自带的安装自检；APK 内运行时由平台层注入
 * @param {Function} [options.vendorInspector] 平台自带的源码自检；APK 内运行时由平台层注入
 */
export function createAstrBotRuntime({
  store = memoryStore(),
  defaults = {},
  dataDir = process.cwd(),
  vendorDir = VENDOR_DIR,
  provider = null,
  pythonHost = null,
  logger = console,
  hostFactory = createHost,
  transportFactory = createTransport,
  installer = installAstrBot,
  clientFactory = createAstrBotClient,
  installationInspector = inspectInstallation,
  vendorInspector = inspectVendor,
} = {}) {
  const baseDefaults = normalizeSettings({}, { ...ASTRBOT_DEFAULTS, ...defaults });
  const stored = store.getConfig?.(SETTINGS_KEY, null);
  let settings = resolvePaths(normalizeSettings(stored ?? {}, baseDefaults), dataDir);
  const hostKind = pythonHost ? HOST_KINDS.inprocess : HOST_KINDS.process;
  let host = null;
  let hostKey = '';
  let state = settings.enabled ? 'stopped' : 'disabled';
  let lastError = '';
  let remoteCheckedAt = 0;
  let remoteOk = false;
  let closed = false;

  const installLogs = [];
  const installState = {
    status: 'idle',
    phase: '',
    message: '',
    percent: 0,
    startedAt: null,
    finishedAt: null,
    error: '',
  };
  let installPromise = null;
  let installAbort = null;
  let startPromise = null;

  const log = (message, level = 'info') => {
    const text = `[astrbot] ${message}`;
    if (level === 'error') logger?.error?.(text);
    else if (level === 'warn') logger?.warn?.(text);
    else logger?.log?.(text);
  };

  const installLog = (line) => {
    installLogs.push({ ts: Date.now(), message: String(line).slice(0, 2000) });
    if (installLogs.length > MAX_INSTALL_LOGS) installLogs.splice(0, installLogs.length - MAX_INSTALL_LOGS);
  };

  function persist() {
    store.setConfig?.(SETTINGS_KEY, { ...settings });
  }

  function installation() {
    return installationInspector(settings.rootDir, { vendorDir });
  }

  function getHost() {
    const key = `${hostKind}|${settings.rootDir}|${settings.port}|${settings.baseUrl}`;
    if (host && hostKey === key) return host;
    host?.close?.();
    host = hostFactory(hostKind, {
      rootDir: settings.rootDir,
      port: settings.port,
      baseUrl: settings.baseUrl,
      dataDir: dataDir,
      pythonHost,
      vendorDir,
      logger,
    });
    hostKey = key;
    return host;
  }

  function runtimeState() {
    if (closed) return 'stopped';
    if (!settings.enabled) return 'disabled';
    if (installState.status === 'running') return 'installing';
    if (settings.mode === 'remote') {
      return remoteOk ? 'running' : remoteCheckedAt ? 'error' : 'stopped';
    }
    const install = installation();
    if (!install.installed) return 'not-installed';
    return host?.status().status ?? 'stopped';
  }

  function client() {
    return clientFactory({ baseUrl: settings.baseUrl, onLog: (line) => log(line) });
  }

  /**
   * 传输层：进程内宿主且提供 chat() 时走直连，否则走 AstrBot OpenAPI。
   * 每次按需构造，避免端口/宿主变化后仍沿用旧连接对象（构造本身很轻）。
   */
  function getTransport() {
    if (hostKind === HOST_KINDS.inprocess && host?.hasDirectChat) {
      return transportFactory(TRANSPORT_KINDS.direct, { host, onLog: (line) => log(line) });
    }
    return transportFactory(TRANSPORT_KINDS.http, {
      baseUrl: settings.baseUrl,
      clientFactory,
      onLog: (line) => log(line),
    });
  }

  /** 面板链接：本地 Dashboard 若监听 0.0.0.0，用局域网地址方便从别的设备打开。 */
  function dashboardUrl() {
    if (settings.mode === 'remote') return settings.baseUrl;
    if (settings.dashboardHost === '0.0.0.0') return `http://${firstLanAddress()}:${settings.port}`;
    return settings.baseUrl;
  }

  async function probeRemote() {
    if (settings.mode !== 'remote') return true;
    try {
      await client().probe({ timeoutMs: Math.min(8000, settings.requestTimeoutMs) });
      remoteOk = true;
      lastError = '';
    } catch (error) {
      remoteOk = false;
      lastError = messageOf(error);
    } finally {
      remoteCheckedAt = Date.now();
    }
    return remoteOk;
  }

  async function ensureCredentials({ force = false } = {}) {
    if (!force && settings.apiKey) return settings.apiKey;
    if (settings.mode !== 'local') {
      throw new AstrBotError('远程模式需要填写 AstrBot OpenAPI Key（abk_...）', { code: 'ASTRBOT_NO_KEY' });
    }
    if (!settings.dashboardPassword) {
      throw new AstrBotError(
        '缺少 AstrBot Dashboard 密码，无法自动创建 API Key。请在后台填写密码后重试。',
        { code: 'ASTRBOT_NO_PASSWORD' },
      );
    }
    const api = client();
    log('登录 AstrBot Dashboard 并创建 OpenAPI Key…');
    const session = await api.login({
      username: readDashboardUsername(settings.rootDir),
      password: settings.dashboardPassword,
      timeoutMs: Math.min(20000, settings.requestTimeoutMs),
    });
    const key = await api.createApiKey({ jwt: session.token });
    settings = { ...settings, apiKey: key };
    persist();
    log('已生成并保存 AstrBot OpenAPI Key');
    return key;
  }

  async function startLocal() {
    const install = installation();
    if (!install.installed) {
      if (settings.autoInstall) {
        void ensureInstalled().catch((error) => log(`安装失败：${messageOf(error)}`, 'error'));
        return { state: 'installing' };
      }
      throw new AstrBotError('AstrBot 依赖尚未安装。请在后台点击「安装依赖」或设置 ASTRBOT_AUTO_INSTALL=1。', {
        code: 'ASTRBOT_NOT_INSTALLED',
      });
    }
    try {
      applyDashboardBinding({
        rootDir: settings.rootDir,
        host: settings.dashboardHost,
        port: settings.port,
      });
    } catch (error) {
      log(`写入 AstrBot Dashboard 监听配置失败：${messageOf(error)}`, 'warn');
    }
    try {
      const synced = syncLlmProvider({
        rootDir: settings.rootDir,
        provider,
        timeoutSeconds: settings.chatTimeoutMs / 1000,
      });
      if (synced) log(`已同步幽灵 LLM 配置到 AstrBot（${provider.model || 'gpt-4o-mini'}）`);
    } catch (error) {
      log(`同步 LLM 配置到 AstrBot 失败：${messageOf(error)}`, 'warn');
    }
    const active = getHost();
    state = 'starting';
    await active.start();
    if (closed) {
      await active.stop();
      throw new Error('AstrBot 运行时已关闭');
    }
    // 直连（进程内）没有 OpenAPI Key 的概念，跳过凭据托管。
    if (!settings.apiKey && getTransport().supportsCredentials) {
      try {
        await ensureCredentials();
      } catch (error) {
        // 进程已起来但缺少 Key：保持 running，让后台展示原因；对话会自动回退本地 Agent。
        lastError = messageOf(error);
        log(`AstrBot 已启动，但自动创建 API Key 失败：${lastError}`, 'warn');
      }
    }
    state = 'running';
    return { state: 'running', pid: active.status().pid };
  }

  async function startOnce() {
    if (closed) throw new Error('AstrBot 运行时已关闭');
    if (!settings.enabled) {
      state = 'disabled';
      return { state: 'disabled' };
    }
    try {
      lastError = '';
      if (settings.mode === 'remote') {
        const ok = await probeRemote();
        if (!ok) throw new AstrBotError(lastError || '无法连接远程 AstrBot', { code: 'ASTRBOT_UNREACHABLE' });
        state = 'running';
        return { state: 'running', baseUrl: settings.baseUrl };
      }
      const result = await startLocal();
      state = result.state;
      return result;
    } catch (error) {
      lastError = messageOf(error);
      state = 'error';
      log(lastError, 'error');
      throw error;
    }
  }

  function start() {
    if (startPromise) return startPromise;
    startPromise = startOnce().finally(() => {
      startPromise = null;
    });
    return startPromise;
  }

  async function stop() {
    state = settings.enabled ? 'stopped' : 'disabled';
    if (host) await host.stop();
    remoteOk = false;
    remoteCheckedAt = 0;
    return { state };
  }

  async function restart() {
    await stop();
    return start();
  }

  function ensureInstalled() {
    // 进程内运行时没有 venv、也不能 spawn pip：依赖随 APK 分发，「安装」这个动作不存在。
    if (hostKind === HOST_KINDS.inprocess) {
      return Promise.reject(
        new AstrBotError('进程内运行时不需要安装依赖（Python 依赖随 APK 分发）', {
          code: 'ASTRBOT_INPROCESS_NO_INSTALL',
        }),
      );
    }
    if (installPromise) return installPromise;
    installPromise = (async () => {
      installState.status = 'running';
      installState.phase = 'python';
      installState.message = '准备安装…';
      installState.percent = 0;
      installState.startedAt = Date.now();
      installState.finishedAt = null;
      installState.error = '';
      if (!settings.dashboardPassword) {
        settings = { ...settings, dashboardPassword: generatePassword() };
        persist();
      }
      const controller = new AbortController();
      installAbort = controller;
      log(`开始安装 AstrBot 到 ${settings.rootDir}`);
      try {
        const info = await installer({
          rootDir: settings.rootDir,
          vendorDir,
          pythonPath: settings.pythonPath,
          mirror: settings.installMirror,
          dashboardPassword: settings.dashboardPassword,
          signal: controller.signal,
          onProgress: (progress) => {
            installState.phase = progress.phase;
            installState.message = progress.message;
            installState.percent = progress.percent;
            log(`[安装 ${progress.percent}%] ${progress.message}`);
          },
          onLine: (line) => {
            installLog(line);
            log(line);
          },
        });
        installState.status = 'done';
        installState.percent = 100;
        installState.message = `AstrBot ${info.version ?? ''} 安装完成`;
        installState.finishedAt = Date.now();
        log(installState.message);
        if (settings.enabled && settings.autoStart && !closed) {
          void start().catch((error) => log(`安装后自动启动失败：${messageOf(error)}`, 'warn'));
        }
        return info;
      } catch (error) {
        installState.status = 'error';
        installState.finishedAt = Date.now();
        installState.error = messageOf(error);
        installState.message = installState.error;
        log(`安装失败：${installState.error}`, 'error');
        throw error;
      } finally {
        installPromise = null;
        installAbort = null;
      }
    })();
    return installPromise;
  }

  function status() {
    const install = installation();
    const hostStatus = host?.status() ?? { status: 'stopped', pid: null, startedAt: null, readyAt: null, lastError: '' };
    const currentState = runtimeState();
    return {
      state: currentState,
      enabled: settings.enabled,
      mode: settings.mode,
      running: currentState === 'running',
      installed: install.installed,
      installation: install,
      vendor: vendorInspector(vendorDir),
      host: { kind: hostKind, direct: Boolean(host?.hasDirectChat) },
      // 兼容旧后台字段：process 仍是宿主进程/运行时的状态快照。
      process: hostStatus,
      baseUrl: settings.baseUrl,
      dashboardUrl: dashboardUrl(),
      port: settings.port,
      lastError: lastError || hostStatus.lastError || '',
      install: { ...installState, logs: installLogs.slice(-80) },
      config: publicSettings(settings),
      updatedAt: Date.now(),
    };
  }

  function logs(limit = 160) {
    const combined = [...(host?.getLogs?.(limit) ?? [])];
    for (const item of installLogs.slice(-limit)) combined.push({ ts: item.ts, level: 'info', message: item.message });
    return combined
      .sort((a, b) => a.ts - b.ts)
      .slice(-Math.max(1, limit));
  }

  function isReady() {
    return runtimeState() === 'running';
  }

  async function chat(text, { username = settings.username, sessionId = settings.sessionId, signal = null } = {}) {
    if (!settings.enabled) throw new AstrBotError('AstrBot 已禁用', { code: 'ASTRBOT_DISABLED' });
    if (!isReady()) {
      throw new AstrBotError(lastError || 'AstrBot 尚未就绪', { code: 'ASTRBOT_UNAVAILABLE' });
    }
    const transport = getTransport();
    if (transport.supportsCredentials && !settings.apiKey) await ensureCredentials();
    const api = transport;
    const payload = {
      text: String(text ?? ''),
      apiKey: settings.apiKey,
      username,
      sessionId,
      timeoutMs: settings.chatTimeoutMs,
      signal,
    };
    try {
      const reply = await api.chat(payload);
      // AstrBot 没有可用模型时会把错误当普通消息返回：识别后交给上层回退本地 Agent。
      if (isProviderMissingReply(reply.text)) {
        lastError = reply.text;
        throw new AstrBotError(reply.text, { code: 'ASTRBOT_NO_PROVIDER' });
      }
      lastError = '';
      return reply;
    } catch (error) {
      // 本地托管的 Key 可能因 AstrBot 重装/撤销失效：刷新一次再重试（仅 HTTP 模式有 Key）。
      if (transport.supportsCredentials && settings.mode === 'local' && error instanceof AstrBotError && error.status === 401) {
        log('AstrBot API Key 失效，重新创建后重试', 'warn');
        await ensureCredentials({ force: true });
        return api.chat({ ...payload, apiKey: settings.apiKey });
      }
      throw error;
    }
  }

  async function resetDashboardPassword(nextPassword) {
    if (settings.mode !== 'local') {
      throw new AstrBotError('远程模式请直接在 AstrBot 面板修改密码', { code: 'ASTRBOT_REMOTE' });
    }
    if (!isReady()) throw new AstrBotError('请先启动 AstrBot 再修改密码', { code: 'ASTRBOT_UNAVAILABLE' });
    const password = String(nextPassword ?? '');
    if (password.length < 8 || !/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/\d/.test(password)) {
      throw new AstrBotError('Dashboard 密码至少 8 位，且需包含大写、小写与数字', {
        code: 'ASTRBOT_WEAK_PASSWORD',
      });
    }
    const api = client();
    const session = await api.login({
      username: readDashboardUsername(settings.rootDir),
      password: settings.dashboardPassword,
    });
    await api.changePassword({ jwt: session.token, password });
    settings = { ...settings, dashboardPassword: password };
    persist();
    log('AstrBot Dashboard 密码已更新');
    return true;
  }

  async function testConnection() {
    const transport = getTransport();
    try {
      if (settings.mode === 'remote' || !host) {
        await transport.probe({ timeoutMs: 8000 });
        if (transport.supportsCredentials && settings.apiKey) {
          await transport.verifyApiKey({ apiKey: settings.apiKey, username: settings.username });
        }
        remoteOk = true;
        remoteCheckedAt = Date.now();
        return {
          ok: true,
          message: transport.supportsCredentials ? 'AstrBot 可访问' : 'AstrBot 进程内可访问',
          dashboardUrl: dashboardUrl(),
        };
      }
      await transport.probe({ timeoutMs: 8000 });
      if (transport.supportsCredentials && settings.apiKey) {
        await transport.verifyApiKey({ apiKey: settings.apiKey, username: settings.username });
      }
      return {
        ok: true,
        message: transport.supportsCredentials ? 'AstrBot 可访问，API Key 有效' : 'AstrBot 进程内可访问（直连，无需 API Key）',
        dashboardUrl: dashboardUrl(),
      };
    } catch (error) {
      return { ok: false, message: messageOf(error), dashboardUrl: dashboardUrl() };
    }
  }

  async function updateSettings(patch = {}) {
    const incoming = patch && typeof patch === 'object' ? patch : {};
    const nextRaw = { ...settings, ...incoming };
    for (const key of SECRET_FIELDS) {
      if (incoming[key] === undefined || incoming[key] === MASK || incoming[key] === '') {
        nextRaw[key] = settings[key];
      }
    }
    const next = resolvePaths(validateSettings(normalizeSettings(nextRaw, baseDefaults)), dataDir);
    const restartRequired =
      next.enabled &&
      settings.enabled &&
      (connectionFingerprint(next) !== connectionFingerprint(settings) ||
        (next.port !== settings.port && next.mode === 'local'));
    settings = next;
    persist();
    lastError = '';

    if (!settings.enabled) {
      await stop();
      state = 'disabled';
      return { ...status(), pending: false };
    }

    if (settings.autoInstall && !installation().installed && installState.status !== 'running') {
      void ensureInstalled().catch((error) => log(messageOf(error), 'warn'));
      return { ...status(), pending: true };
    }

    if (restartRequired) {
      log('连接配置已变更，正在重启 AstrBot…');
      state = 'starting';
      void restart().catch((error) => {
        lastError = messageOf(error);
        state = 'error';
        log(`重启失败：${lastError}`, 'error');
      });
      return { ...status(), pending: true };
    }

    if (settings.enabled && settings.autoStart && runtimeState() === 'stopped') {
      void start().catch((error) => log(messageOf(error), 'warn'));
      return { ...status(), pending: true };
    }
    return { ...status(), pending: false };
  }

  async function close() {
    if (closed) return;
    closed = true;
    try {
      installAbort?.abort();
    } catch {
      /* 已结束 */
    }
    if (host) await host.close();
  }

  return {
    start,
    stop,
    restart,
    install: () => ensureInstalled(),
    updateSettings,
    status,
    chat,
    testConnection,
    ensureCredentials,
    resetDashboardPassword,
    logs,
    isReady,
    shouldAutoStart: () => Boolean(settings.enabled && settings.autoStart),
    close,
    get settings() {
      return { ...settings };
    },
  };
}

export default createAstrBotRuntime;
