/**
 * 局域网后台 RPC 调度：server/admin/index.mjs 通过 WebSocket 下发 admin_request，
 * 这里把方法名映射到平板端能力（设备/插件/历史/告警/配置/备份）。
 */
import { listModels, modelOf } from '../core/models.js';
import { UPLINK } from '../core/protocol.js';

export function createAdminRpc({
  store,
  db,
  home,
  plugins,
  market,
  alerts,
  actions,
  client,
  getMarketBase = () => '',
}) {
  const handlers = {
    async 'device.list'() {
      return home.list().map((d) => ({
        deviceId: d.deviceId,
        name: d.extra.name,
        type: d.deviceType,
        room: d.room,
        state: d.state,
        value: d.value,
        unit: d.unit,
        online: d.online,
        riskLevel: d.extra.riskLevel,
        timestamp: d.timestamp ?? Date.now(),
      }));
    },

    async 'plugin.list'() {
      return plugins.list().map((r) => ({
        id: r.id, name: r.name, version: r.version, type: r.type, trust: r.trust,
        enabled: r.enabled, permissions: r.permissions, source: r.source, installedAt: r.installedAt,
        verified: r.verified, keyId: r.keyId,
      }));
    },

    async 'plugin.permissions'({ id }) {
      const record = plugins.get(id);
      if (!record) throw new Error('插件不存在');
      return { id, permissions: record.permissions, trust: record.trust, keyId: record.keyId };
    },

    async 'plugin.permissions.revoke'({ id, permissions = [] }) {
      for (const permission of permissions) await plugins.revokePermission(id, permission);
      return { id, permissions: plugins.get(id)?.permissions ?? [] };
    },

    async 'plugin.enable'({ id }) { await plugins.setEnabled(id, true); return { id, enabled: true }; },

    async 'plugin.disable'({ id }) { await plugins.setEnabled(id, false); return { id, enabled: false }; },

    async 'plugin.uninstall'({ id }) { await plugins.uninstall(id); return { id, uninstalled: true }; },

    async 'plugin.install'({ id, base64, fileBase64 }) {
      const payload = base64 ?? fileBase64;
      if (!payload) throw new Error('后台未提供插件包内容，请在平板端控制台导入');
      const bytes = Uint8Array.from(atob(payload), (c) => c.charCodeAt(0));
      const record = await plugins.installBuffer(bytes.buffer, { source: `admin:${id ?? 'upload'}` });
      return { id: record.id, version: record.version };
    },

    async 'panel.preview'({ id }) {
      const record = plugins.get(id);
      if (!record) throw new Error('插件不存在');
      return { id, schema: await plugins.getUiSchema(id) };
    },

    async 'sensor.history'(query = {}) {
      const field = query.field
        ?? (query.metric === 'humidity' ? 'humidity' : query.metric === 'temperature' ? 'temp' : 'value');
      const hours = Number(query.hours ?? 24);
      return db.querySensor({
        deviceId: query.deviceId ?? 'sensor_living_01',
        field,
        from: Number(query.from ?? Date.now() - hours * 3600e3),
        to: Number(query.to ?? Date.now()),
        agg: query.agg ?? 'avg',
        bucketMs: Number(query.bucketMs ?? 300e3),
      });
    },

    async 'alert.save'({ id, rule, enabled }) {
      const next = { enabled: true, ...(rule ?? {}), id: id ?? rule?.id ?? `rule_${Date.now().toString(36)}` };
      if (enabled !== undefined) next.enabled = Boolean(enabled);
      await db.saveAlertRule(next);
      alerts.setRules(await db.listAlertRules());
      return next;
    },

    async 'alert.delete'({ id }) {
      await db.deleteAlertRule(id);
      alerts.setRules(await db.listAlertRules());
      return true;
    },

    async 'alert.list'() { return db.listAlertRules(); },

    async 'live2d.list'() {
      const current = store.get().settings.modelId;
      return listModels().map((model) => ({
        id: model.id,
        name: model.name,
        current: model.id === current,
        imported: model.source === 'imported',
      }));
    },

    async 'live2d.switch'({ id }) {
      if (!modelOf(id)) throw new Error('模型不存在');
      await actions.setModel(id);
      return { id, url: modelOf(id).url ?? '' };
    },

    async 'config.get'() {
      return {
        ...store.get().settings,
        devmode: Boolean(await db.getConfig('devmode', false)),
        marketUrl: getMarketBase(),
      };
    },

    async 'config.save'(patch = {}) { actions.updateSettings(patch); return true; },

    async 'audit.list'({ limit = 100 } = {}) { return db.listAudit({ limit }); },

    async 'chat.log'({ limit = 100 } = {}) { return db.listChat({ limit }); },

    async 'trustKeys.list'() {
      const keys = (await db.getKv('trustKeys', {})) ?? {};
      return Object.entries(keys).map(([keyId, key]) => ({ keyId, name: key.name, official: key.official }));
    },

    async 'trustKeys.add'({ keyId, pem, name }) {
      const keys = (await db.getKv('trustKeys', {})) ?? {};
      keys[keyId] = { pem, name, official: false };
      await db.setKv('trustKeys', keys);
      return true;
    },

    async 'trustKeys.delete'({ keyId }) {
      const keys = (await db.getKv('trustKeys', {})) ?? {};
      delete keys[keyId];
      await db.setKv('trustKeys', keys);
      return true;
    },

    async 'market.sources'() { return market.sources(); },

    async 'market.sources.save'(source) { return market.saveSource(source); },

    async 'memory.list'() { return (await db.getKv('memories', [])) ?? []; },

    async 'memory.delete'({ id }) {
      const list = ((await db.getKv('memories', [])) ?? []).filter((m) => m.id !== id);
      await db.setKv('memories', list);
      return true;
    },

    async 'data.export'() { return db.exportAll(); },

    async 'data.restore'(snapshot) { await db.importAll(snapshot); return true; },

    async 'system.devmode'({ enabled }) { await db.setConfig({ devmode: Boolean(enabled) }); return true; },

    async 'device.command'({ deviceId, cmd }) { return home.applyRemote({ deviceId, cmd }); },
  };

  // 后台历史上使用过这些复数别名
  handlers['devices.list'] = handlers['device.list'];
  handlers['plugins.list'] = handlers['plugin.list'];
  handlers['plugins.install'] = handlers['plugin.install'];

  async function handle(message) {
    const handler = handlers[message.method];
    try {
      if (!handler) throw new Error(`未知的后台方法：${message.method}`);
      const data = await handler(message.params ?? {});
      client.send({ type: UPLINK.ADMIN_RESPONSE, reqId: message.reqId, ok: true, data });
    } catch (error) {
      client.send({
        type: UPLINK.ADMIN_RESPONSE,
        reqId: message.reqId,
        ok: false,
        error: error.message,
      });
    }
  }

  return { handle, handlers };
}
