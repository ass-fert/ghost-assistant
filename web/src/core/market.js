/**
 * 插件市场客户端（对应指南第二十步骤 / API 第九章）。
 * 服务端只负责元数据与 ZIP 分发；验签、信任等级判定由本客户端的 PluginManager 完成。
 */
export class MarketClient {
  constructor({ getBaseUrl, db, plugins, onLog }) {
    this.getBaseUrl = getBaseUrl;
    this.db = db;
    this.plugins = plugins;
    this.onLog = onLog ?? (() => {});
  }

  get base() {
    return String(this.getBaseUrl()).replace(/\/$/, '');
  }

  async request(path, options) {
    const response = await fetch(`${this.base}${path}`, { cache: 'no-cache', credentials: 'omit', ...options });
    if (!response.ok) throw new Error(`市场请求失败：HTTP ${response.status}`);
    return response;
  }

  async list() {
    const response = await this.request('/market/list');
    const data = await response.json();
    return Array.isArray(data) ? data : data.items ?? data.plugins ?? [];
  }

  async detail(id) {
    const response = await this.request(`/market/plugin/${encodeURIComponent(id)}`);
    return response.json();
  }

  async revocation() {
    try {
      const response = await this.request('/market/revocation');
      return response.json();
    } catch {
      return { revoked: [] };
    }
  }

  /** 市场公钥自动导入为受信密钥（仅在用户点击安装时调用）。 */
  async ensureKey(keyId) {
    if (!keyId) return;
    const keys = (await this.db.getKv('trustKeys', {})) ?? {};
    if (keys[keyId]) return;
    const response = await this.request('/market/keys');
    const data = await response.json();
    const list = Array.isArray(data) ? data : data.keys ?? [data];
    const key = list.find((item) => (item.keyId ?? data.keyId) === keyId);
    const pem = key?.pem ?? key?.publicKey ?? data.publicKey;
    if (!pem) throw new Error('市场未提供签名公钥');
    keys[keyId] = { pem, name: key?.name ?? '插件市场', official: true };
    await this.db.setKv('trustKeys', keys);
    this.onLog(`已导入市场公钥 ${keyId}`);
  }

  async install(plugin, version = plugin.latestVersion ?? plugin.version) {
    const detail = await this.detail(plugin.id);
    const keyId = detail.keyId ?? plugin.keyId;
    if (keyId) await this.ensureKey(keyId);
    const url = `${this.base}/market/download/${encodeURIComponent(plugin.id)}/${encodeURIComponent(version)}`;
    const response = await this.request(`/market/download/${encodeURIComponent(plugin.id)}/${encodeURIComponent(version)}`);
    const buffer = await response.arrayBuffer();
    return this.plugins.installMarket(buffer, detail, { source: url });
  }

  async sources() {
    const builtin = [{ id: 'official', name: '官方源', url: this.base, official: true }];
    const custom = (await this.db.getKv('marketSources', [])) ?? [];
    return [...builtin, ...custom];
  }

  async saveSource(source) {
    const custom = (await this.db.getKv('marketSources', [])) ?? [];
    const next = custom.filter((s) => s.id !== source.id).concat(source.id ? [source] : []);
    await this.db.setKv('marketSources', next);
    return next;
  }
}
