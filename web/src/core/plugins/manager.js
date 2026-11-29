import { readZip } from './zip.js';
import { assertManifestCoverage, evaluateTrust, sha256Hex, verifyFileDigests, verifyRawSignature } from './verify.js';
import { checkHostCall, parsePermissions } from './permissions.js';
import { WasmSandbox } from './runtime.js';

const MAX_ZIP_BYTES = 50 * 1024 * 1024;
const MAX_FILES = 2000;
const MAX_UNCOMPRESSED = 50 * 1024 * 1024;
const NET_TIMEOUT_MS = 8000;
const NET_MAX_BYTES = 256 * 1024;
const API_VERSION = 1;
const PLUGIN_TYPES = ['driver', 'ui_page', 'data_processor', 'live2d_model', 'service'];
const ID_RE = /^[a-z0-9][a-z0-9._-]{2,63}$/;

const semver = (v) => String(v).split('.').map((n) => Number.parseInt(n, 10) || 0);

/** 沙盒超时：100ms ~ 10s，非法值回退 500ms。 */
function sanitizeTimeout(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.min(10000, Math.max(100, numeric)) : 500;
}
const compareVersion = (a, b) => {
  const av = semver(a);
  const bv = semver(b);
  for (let i = 0; i < 3; i += 1) {
    if ((av[i] ?? 0) !== (bv[i] ?? 0)) return (av[i] ?? 0) - (bv[i] ?? 0);
  }
  return 0;
};

function safePath(name) {
  return typeof name === 'string'
    && !name.startsWith('/')
    && !name.startsWith('\\')
    && !name.includes('..')
    && !name.includes('\\');
}

/**
 * net_open 的参数归一化：调用方传的是 url，权限检查要的是 host / protocol。
 * 只接受 TLS；其余协议在解析阶段就拒绝，避免把畸形字符串带进权限判断。
 */
export function normalizeNetArgs(args) {
  let url;
  try {
    url = new URL(String(args?.url ?? ''));
  } catch {
    throw new Error('网络地址不合法');
  }
  if (!['https:', 'wss:'].includes(url.protocol)) throw new Error('只允许 TLS 连接');
  return { url, host: url.hostname, protocol: url.protocol.replace(':', '') };
}

/** 带超时与响应上限的文本下载；超过上限直接中止，避免插件拖垮界面。 */
export async function fetchTextLimited(fetchImpl, url, { timeoutMs = NET_TIMEOUT_MS, maxBytes = NET_MAX_BYTES } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('网络请求超时')), timeoutMs);
  try {
    const response = await fetchImpl(url, { credentials: 'omit', signal: controller.signal });
    const chunks = [];
    let size = 0;
    if (response.body?.getReader) {
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error(`响应超过 ${Math.round(maxBytes / 1024)}KB 上限`);
        }
        chunks.push(value);
      }
    } else {
      const text = await response.text();
      size = new TextEncoder().encode(text).byteLength;
      if (size > maxBytes) throw new Error(`响应超过 ${Math.round(maxBytes / 1024)}KB 上限`);
      return { status: response.status, body: text };
    }
    const merged = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { status: response.status, body: new TextDecoder().decode(merged) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 插件管理器：安装 / 校验 / 生命周期 / 权限 / WASM 工具调用。
 * 对应指南第十七、十八步骤，以及市场客户端（第二十步骤）的落盘部分。
 */
export class PluginManager {
  constructor({
    db,
    getDevice,
    listDevices,
    applyDeviceCommand,
    publishDevice,
    onAlert,
    onEvent,
    toast,
    sandboxTimeoutMs = 500,
    sandboxFactory = (options) => new WasmSandbox(options),
    fetchImpl = (...args) => fetch(...args),
  }) {
    this.db = db;
    this.getDevice = getDevice ?? (() => null);
    this.listDevices = listDevices ?? (() => []);
    this.applyDeviceCommand = applyDeviceCommand ?? (async () => ({ ok: false, reason: '宿主未提供设备控制' }));
    this.publishDevice = publishDevice ?? (() => {});
    this.onAlert = onAlert ?? (() => {});
    this.onEvent = onEvent ?? (() => {});
    this.toast = toast ?? (() => {});
    this.sandboxTimeoutMs = sanitizeTimeout(sandboxTimeoutMs);
    // 沙盒与网络都经构造参数注入：单测可以替换成假实现，业务代码不感知。
    this.sandboxFactory = sandboxFactory;
    this.fetchImpl = fetchImpl;
    this.records = new Map();
    this.sandboxes = new Map();
  }

  /**
   * 运行时调整沙盒超时（开发者选项）。
   * 已创建的沙盒保留旧值，重建后生效；这里直接清掉，下次调用按新值重建。
   */
  configure({ sandboxTimeoutMs } = {}) {
    const next = sanitizeTimeout(sandboxTimeoutMs ?? this.sandboxTimeoutMs);
    if (next !== this.sandboxTimeoutMs) {
      this.sandboxTimeoutMs = next;
      for (const id of [...this.sandboxes.keys()]) this.#disposeSandbox(id);
    }
    return this.sandboxTimeoutMs;
  }

  async init() {
    const records = (await this.db.listPlugins?.()) ?? [];
    for (const record of records) {
      this.records.set(record.id, record);
    }
    this.onEvent({ type: 'ready', count: this.records.size });
  }

  list() {
    return [...this.records.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
  }

  get(id) {
    return this.records.get(id) ?? null;
  }

  getTools() {
    const tools = [];
    for (const record of this.records.values()) {
      if (!record.enabled) continue;
      for (const tool of record.manifest?.tools ?? []) {
        tools.push({
          name: `${record.id}.${tool.name}`,
          description: tool.description ?? '',
          parameters: tool.parameters ?? { type: 'object', properties: {} },
          riskLevel: tool.riskLevel ?? 'low',
        });
      }
    }
    return tools;
  }

  /**
   * 声明了 ui.panel 的下载面板。
   * 默认只回启用中的（面板栏口径）；`enabledOnly:false` 用于控制台管理页，
   * 否则停用后的面板会从列表里消失、无法恢复。
   */
  listPanels({ enabledOnly = true } = {}) {
    return this.list()
      .filter((record) => (!enabledOnly || record.enabled)
        && record.type === 'ui_page'
        && record.manifest?.ui?.panel
        && (record.permissions ?? []).includes('ui:panel'))
      .map((record) => ({
        id: record.id,
        title: record.manifest.ui.panel.title ?? record.name,
        icon: record.manifest.ui.panel.icon ?? '🧩',
        order: Number(record.manifest.ui.panel.order ?? 100),
        installedAt: record.installedAt ?? 0,
        permissions: record.permissions ?? [],
        enabled: record.enabled !== false,
      }))
      .sort((a, b) => a.order - b.order || a.installedAt - b.installedAt || a.id.localeCompare(b.id));
  }

  async installFile(file, options = {}) {
    const buffer = await file.arrayBuffer();
    return this.installBuffer(buffer, { source: options.source ?? `file:${file.name}` });
  }

  async installFromUrl(url, options = {}) {
    const response = await fetch(url, { cache: 'no-cache', credentials: 'omit' });
    if (!response.ok) throw new Error(`下载失败：HTTP ${response.status}`);
    const buffer = await response.arrayBuffer();
    return this.installBuffer(buffer, { source: options.source ?? url });
  }

  async installBuffer(buffer, { source = 'local' } = {}) {
    if (buffer.byteLength > MAX_ZIP_BYTES) throw new Error('插件包超过 50MB');
    const entries = await readZip(buffer);
    if (entries.size > MAX_FILES) throw new Error('插件文件数超过 2000');
    let total = 0;
    for (const [name, data] of entries) {
      if (!safePath(name)) throw new Error(`非法的文件路径：${name}`);
      total += data.length;
    }
    if (total > MAX_UNCOMPRESSED) throw new Error('解压后超过 50MB');

    const manifestBytes = entries.get('manifest.json') ?? entries.get('plugin.json');
    if (!manifestBytes) throw new Error('缺少 manifest.json');
    let manifest;
    try {
      manifest = JSON.parse(new TextDecoder().decode(manifestBytes));
    } catch {
      throw new Error('manifest.json 不是合法 JSON');
    }
    this.#validateManifest(manifest);

    const trustKeys = (await this.db.getKv?.('trustKeys', {})) ?? {};
    const devmode = Boolean(await this.db.getConfig?.('devmode', false));
    const trust = await evaluateTrust(manifest, trustKeys, { devmode });
    if (trust.trust === 'unsigned' && !devmode) throw new Error(trust.reason || '未签名插件被拒绝');
    if (trust.trust === 'unsigned' && (manifest.permissions ?? []).some((p) => p.startsWith('network:connect'))) {
      throw new Error('未签名插件不得申请 network:connect');
    }
    if (trust.trust !== 'unsigned') assertManifestCoverage(manifest, entries);
    const digest = await verifyFileDigests(manifest, entries);
    if (!digest.ok) throw new Error(digest.reason);

    const existing = this.records.get(manifest.id);
    if (existing) {
      if (existing.keyId && manifest.keyId && existing.keyId !== manifest.keyId) {
        throw new Error('更新必须使用与已安装版本相同的签名密钥');
      }
      if (compareVersion(manifest.version, existing.version) <= 0) {
        throw new Error(`已安装 ${existing.version}，新包版本 ${manifest.version} 不大于当前版本`);
      }
    }

    const record = {
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      apiVersion: manifest.apiVersion,
      type: manifest.type,
      permissions: manifest.permissions ?? [],
      manifest,
      trust: trust.trust,
      verified: trust.verified,
      keyId: manifest.keyId ?? null,
      source,
      installedAt: existing?.installedAt ?? Date.now(),
      updatedAt: Date.now(),
      enabled: existing?.enabled ?? true,
      crashCount: existing?.crashCount ?? 0,
      storage: existing?.storage ?? {},
      zip: new Uint8Array(buffer),
      sha256: await sha256Hex(new Uint8Array(buffer)),
    };

    this.#disposeSandbox(record.id);
    this.records.set(record.id, record);
    await this.db.savePlugin?.(record);
    this.onEvent({ type: 'installed', id: record.id, name: record.name, trust: record.trust });
    return record;
  }

  /**
   * 安装市场包：市场清单签名覆盖 manifest 原始字节，签名由 /market/plugin/{id} 返回。
   * 市场包的字段风格（permissions / entry / uiSchema）在这里归一化为宿主格式。
   */
  async installMarket(buffer, detail, { source = 'market' } = {}) {
    if (!buffer || buffer.byteLength > MAX_ZIP_BYTES) throw new Error('插件包超过 50MB');
    const entries = await readZip(buffer);
    if (entries.size > MAX_FILES) throw new Error('插件文件数超过 2000');
    const manifestBytes = entries.get('manifest.json') ?? entries.get('plugin.json');
    if (!manifestBytes) throw new Error('缺少 manifest.json');
    let manifest;
    try {
      manifest = JSON.parse(new TextDecoder().decode(manifestBytes));
    } catch {
      throw new Error('manifest.json 不是合法 JSON');
    }
    const keyId = detail?.keyId ?? manifest.keyId;
    const keys = (await this.db.getKv?.('trustKeys', {})) ?? {};
    const key = keyId ? keys[keyId] : null;
    if (!key) throw new Error(`市场公钥未导入：${keyId ?? '未知'}`);
    if (!detail?.signature) throw new Error('市场未返回签名');
    const verified = await verifyRawSignature(manifestBytes, detail.signature, key.pem);
    if (!verified) throw new Error('市场签名校验失败');

    const normalized = normalizeMarketManifest(manifest, keyId);
    this.#validateManifest(normalized);
    if (normalized.type !== 'ui_page' || normalized.tools.length) {
      throw new Error('市场包仅允许纯 UI 插件（type=ui_page 且不携带 tools）');
    }

    const existing = this.records.get(normalized.id);
    if (existing && compareVersion(normalized.version, existing.version) <= 0) {
      throw new Error(`已安装 ${existing.version}，市场版本 ${normalized.version} 不大于当前版本`);
    }

    const record = {
      id: normalized.id,
      name: normalized.name,
      version: normalized.version,
      apiVersion: normalized.apiVersion,
      type: normalized.type,
      permissions: normalized.permissions,
      manifest: normalized,
      trust: key.official ? 'official' : 'self_signed',
      verified: true,
      keyId,
      source,
      installedAt: existing?.installedAt ?? Date.now(),
      updatedAt: Date.now(),
      enabled: existing?.enabled ?? true,
      crashCount: existing?.crashCount ?? 0,
      storage: existing?.storage ?? {},
      zip: new Uint8Array(buffer),
      sha256: detail.packageSha256 ?? (await sha256Hex(new Uint8Array(buffer))),
      uiSchema: normalizeMarketSchema(manifest.uiSchema),
    };

    this.#disposeSandbox(record.id);
    this.records.set(record.id, record);
    await this.db.savePlugin?.(record);
    this.onEvent({ type: 'installed', id: record.id, name: record.name, trust: record.trust });
    return record;
  }

  #validateManifest(manifest) {
    if (!manifest || typeof manifest !== 'object') throw new Error('清单为空');
    if (!ID_RE.test(manifest.id ?? '')) throw new Error('插件 id 不合法（小写字母/数字/._-）');
    if (!manifest.name) throw new Error('缺少 name');
    if (!/^\d+\.\d+\.\d+$/.test(manifest.version ?? '')) throw new Error('version 需为 x.y.z');
    if (manifest.apiVersion !== API_VERSION) throw new Error(`不兼容的 apiVersion：${manifest.apiVersion}`);
    if (!PLUGIN_TYPES.includes(manifest.type)) throw new Error(`未知插件类型：${manifest.type}`);
    if (manifest.permissions && !Array.isArray(manifest.permissions)) throw new Error('permissions 必须是数组');
    for (const p of manifest.permissions ?? []) {
      if (typeof p !== 'string' || !parsePermissions([p]).length) throw new Error(`未知权限：${p}`);
    }
    const entry = manifest.entry ?? {};
    if (manifest.type === 'ui_page' && !entry.ui) throw new Error('ui_page 插件缺少 entry.ui');
    if ((manifest.type === 'service' || manifest.type === 'data_processor') && !entry.wasm) {
      throw new Error(`${manifest.type} 插件缺少 entry.wasm`);
    }
    this.#validatePanelMeta(manifest);
  }

  /**
   * 面板元数据（ui.panel）只对 ui_page 开放，且必须显式申请 ui:panel 权限：
   * 否则任何插件都能往面板栏里塞入口。字段保持窄口径，便于 UI 直接消费。
   */
  #validatePanelMeta(manifest) {
    if (manifest.ui === undefined) return;
    if (!manifest.ui || typeof manifest.ui !== 'object' || Array.isArray(manifest.ui)) {
      throw new Error('ui 必须是对象');
    }
    if (manifest.ui.panel === undefined) return;
    if (manifest.type !== 'ui_page') throw new Error('只有 ui_page 插件可以声明 ui.panel');
    if (!(manifest.permissions ?? []).includes('ui:panel')) {
      throw new Error('声明 ui.panel 必须同时申请 ui:panel 权限');
    }
    const panel = manifest.ui.panel;
    if (!panel || typeof panel !== 'object' || Array.isArray(panel)) throw new Error('ui.panel 必须是对象');
    if (panel.icon !== undefined && (typeof panel.icon !== 'string' || !panel.icon || panel.icon.length > 8)) {
      throw new Error('ui.panel.icon 必须是不超过 8 字符的字符串');
    }
    if (panel.title !== undefined && (typeof panel.title !== 'string' || !panel.title || panel.title.length > 8)) {
      throw new Error('ui.panel.title 必须是不超过 8 字符的字符串');
    }
    if (panel.order !== undefined && !Number.isFinite(Number(panel.order))) {
      throw new Error('ui.panel.order 必须是数字');
    }
  }

  async setEnabled(id, enabled) {
    const record = this.records.get(id);
    if (!record) throw new Error('插件未安装');
    record.enabled = Boolean(enabled);
    record.updatedAt = Date.now();
    if (!enabled) this.#disposeSandbox(id);
    await this.db.savePlugin?.(record);
    this.onEvent({ type: 'updated', id });
    return record;
  }

  async uninstall(id) {
    const record = this.records.get(id);
    if (!record) throw new Error('插件未安装');
    this.#disposeSandbox(id);
    this.records.delete(id);
    await this.db.deletePlugin?.(id);
    this.onEvent({ type: 'uninstalled', id });
  }

  async revokePermission(id, permission) {
    const record = this.records.get(id);
    if (!record) throw new Error('插件未安装');
    record.permissions = record.permissions.filter((p) => p !== permission);
    await this.db.savePlugin?.(record);
    this.onEvent({ type: 'updated', id });
    return record;
  }

  /** 读取 ui_page 插件的 schema；调用方用 ui-engine 渲染。 */
  async getUiSchema(id) {
    const record = this.records.get(id);
    if (!record) throw new Error('插件未安装');
    if (!record.enabled) throw new Error('插件已禁用');
    if (record.type !== 'ui_page') throw new Error('该插件不是 ui_page 类型');
    if (record.uiSchema) return record.uiSchema;
    const entries = await readZip(record.zip.buffer ?? record.zip);
    const path = record.manifest?.entry?.ui;
    const bytes = entries.get(path);
    if (!bytes) throw new Error(`缺少界面描述文件：${path}`);
    const schema = JSON.parse(new TextDecoder().decode(bytes));
    if (schema.type !== 'page') throw new Error('uiSchema 顶层必须是 page');
    return schema;
  }

  /** 调用插件注册的 Function Calling 工具（name 形如 pluginId.tool）。 */
  async callTool(fullName, args = {}) {
    let record = null;
    let toolName = '';
    for (const candidate of this.records.values()) {
      const prefix = `${candidate.id}.`;
      if (!fullName.startsWith(prefix)) continue;
      const rest = fullName.slice(prefix.length);
      if ((candidate.manifest?.tools ?? []).some((t) => t.name === rest)) {
        record = candidate;
        toolName = rest;
        break;
      }
    }
    if (!record) throw new Error('插件未安装');
    if (!record.enabled) throw new Error('插件已禁用');
    const tool = (record.manifest?.tools ?? []).find((t) => t.name === toolName);
    if (!tool) throw new Error('插件未注册该工具');

    const deviceId = args?.deviceId;
    const isHighRisk = deviceId ? this.getDevice(deviceId)?.extra?.riskLevel === 'high' : false;
    if ((record.trust === 'self_signed' || record.trust === 'unsigned') && (isHighRisk || tool.riskLevel === 'high')) {
      throw new Error('自签名/未签名插件不得调用高风险工具');
    }
    if (record.trust === 'unsigned') throw new Error('未签名插件不可执行');

    const wasmPath = record.manifest?.entry?.wasm;
    if (!wasmPath) throw new Error('插件没有可执行模块');
    const entries = await readZip(record.zip.buffer ?? record.zip);
    const wasm = entries.get(wasmPath);
    if (!wasm) throw new Error('插件包缺少 wasm');

    const started = performance.now();
    let result;
    let error = null;
    try {
      const sandbox = await this.#sandboxFor(record, wasm);
      result = await sandbox.callTool(toolName, args);
    } catch (err) {
      error = err;
      record.crashCount = (record.crashCount ?? 0) + 1;
      if (record.crashCount >= 3) {
        record.enabled = false;
        this.toast(`插件「${record.name}」连续崩溃 3 次，已自动禁用`);
      }
      await this.db.savePlugin?.(record).catch(() => {});
      this.onEvent({ type: 'error', id: record.id, message: err.message });
      throw err;
    } finally {
      await this.db.appendAudit?.({
        ts: Date.now(),
        tool: fullName,
        args,
        result: error ? { error: error.message } : result,
        source: 'plugin',
        duration_ms: Math.round(performance.now() - started),
      }).catch(() => {});
    }
    return result;
  }

  async #sandboxFor(record, wasm) {
    const key = record.id;
    if (this.sandboxes.has(key)) return this.sandboxes.get(key);
    const sandbox = this.sandboxFactory({
      pluginId: record.id,
      timeoutMs: this.sandboxTimeoutMs,
      onLog: (text) => console.info(`[plugin:${record.id}]`, text),
    });
    await sandbox.init(wasm);
    this.sandboxes.set(key, sandbox);
    return sandbox;
  }

  #disposeSandbox(id) {
    const sandbox = this.sandboxes.get(id);
    if (sandbox) {
      sandbox.dispose();
      this.sandboxes.delete(id);
    }
  }

  /** 宿主能力统一入口（供后续 WASM 同步回调、service 插件与调试使用）。 */
  async hostCall(record, method, args = {}) {
    const isHighRisk = args?.deviceId ? this.getDevice(args.deviceId)?.extra?.riskLevel === 'high' : false;
    // net_open 的授权对象是 URL 里的 host：先归一化再鉴权，保证「检查的地址」与「请求的地址」一致。
    const callArgs = method === 'net_open' ? normalizeNetArgs(args) : args;
    const denied = checkHostCall(record, method, callArgs, { isHighRisk });
    if (denied) throw new Error(denied);

    switch (method) {
      case 'get_device_state':
        return this.getDevice(args.deviceId);
      case 'device_control':
        return this.applyDeviceCommand(args.deviceId, args.cmd ?? {}, { toolCallId: args.toolCallId, source: 'plugin' });
      case 'storage_get':
        return record.storage?.[args.key] ?? null;
      case 'storage_set':
        record.storage = { ...record.storage, [args.key]: args.value };
        await this.db.savePlugin?.(record);
        return true;
      case 'log_info':
      case 'log_warn':
      case 'log_error':
        console.log(`[plugin:${record.id}]`, args.text);
        return true;
      case 'emit_alert':
        this.onAlert({
          deviceId: args.deviceId,
          msg: args.msg,
          threshold: args.threshold,
          severity: args.severity ?? 'info',
        });
        return true;
      case 'net_open':
        return fetchTextLimited(this.fetchImpl, callArgs.url);
      default:
        throw new Error(`不支持的宿主能力：${method}`);
    }
  }

  dispose() {
    for (const id of [...this.sandboxes.keys()]) this.#disposeSandbox(id);
  }
}

/* ------------------------ 市场包字段归一化 ------------------------ */

function normalizeMarketManifest(manifest, keyId) {
  const permissions = [];
  const add = (permission) => { if (!permissions.includes(permission)) permissions.push(permission); };
  for (const permission of manifest.permissions ?? []) {
    switch (permission) {
      case 'device.control': add('device:control:*'); break;
      case 'device.read':
      case 'sensor.read': add('device:state:*'); break;
      case 'storage.read': add('storage:read'); break;
      case 'storage.write': add('storage:write'); break;
      case 'network.connect': add('network:connect'); break;
      case 'ui.panel': add('ui:panel'); break;
      default:
        if (String(permission).includes(':')) add(permission);
    }
  }
  const entry = manifest.entry && typeof manifest.entry === 'object' ? manifest.entry : { ui: 'ui/page.json' };
  return {
    ...manifest,
    apiVersion: manifest.apiVersion ?? 1,
    type: manifest.type ?? 'ui_page',
    permissions,
    entry,
    tools: Array.isArray(manifest.tools) ? manifest.tools : [],
    keyId: manifest.keyId ?? keyId,
  };
}

const DEVICE_URL_RE = /^device:\/\/([^/]+)\/([\w-]+)/;
const HISTORY_URL_RE = /^history:\/\/([^/?]+)\/([\w-]+)(?:\?(.*))?$/;

function normalizeNode(node) {
  if (!node || typeof node !== 'object') return node;
  const next = { ...node };
  if (Array.isArray(node.children)) next.children = node.children.map(normalizeNode);

  switch (node.type) {
    case 'text':
      next.title = node.title ?? '';
      next.content = node.content ?? node.text ?? '';
      delete next.text;
      break;
    case 'switch': {
      next.title = node.title ?? node.label ?? '';
      const match = DEVICE_URL_RE.exec(node.bind ?? '');
      if (match) {
        const field = match[2] === 'state' ? 'state' : 'value';
        next.bind = `state://${match[1]}/${field}`;
        next.action = node.action ?? `device://${match[1]}/power`;
      }
      break;
    }
    case 'slider': {
      next.title = node.title ?? node.label ?? '';
      const match = DEVICE_URL_RE.exec(node.bind ?? '');
      if (match) {
        next.bind = `state://${match[1]}/value`;
        next.action = node.action ?? `device://${match[1]}/${match[2]}`;
      }
      break;
    }
    case 'button':
      next.title = node.title ?? node.label ?? '执行';
      break;
    case 'chart': {
      const source = node.queryKey ?? node.source ?? '';
      const history = HISTORY_URL_RE.exec(source);
      next.queryKey = history
        ? `history://${history[1]}?field=${history[2]}${history[3] ? `&${history[3]}` : ''}`
        : source;
      delete next.source;
      break;
    }
    default:
      break;
  }
  return next;
}

function normalizeMarketSchema(schema) {
  if (!schema || schema.type !== 'page') return null;
  return {
    ...schema,
    schemaVersion: schema.schemaVersion ?? 1,
    children: (schema.children ?? []).map(normalizeNode),
  };
}
