/** 插件：ZIP 上传、安装/卸载/启停、权限撤销。 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, extname, join, resolve, sep } from 'node:path';
import {
  fail,
  readJson,
  readBody,
  parseMultipart,
  sanitizePluginId,
  isZipBuffer,
  listZipEntryNames,
  hasUnsafeZipEntry,
  sendJson,
  MAX_UPLOAD_BYTES,
} from '../http.mjs';

export async function pluginRoutes(ctx, req, res, url, path) {
  const { store, rpcRoute, logLine } = ctx;

  if (path === '/api/plugin/upload') {
    const declaredLength = Number(req.headers['content-length']);
    if (Number.isFinite(declaredLength) && declaredLength > MAX_UPLOAD_BYTES + 2 * 1024 * 1024) {
      fail(res, 413, 'TOO_LARGE', '插件包不能超过 50MB');
      return true;
    }
    const upload = await readBody(req, MAX_UPLOAD_BYTES + 2 * 1024 * 1024);
    let fileBuffer = upload;
    let filename =
      url.searchParams.get('filename') ??
      url.searchParams.get('name') ??
      req.headers['x-filename'] ??
      '';
    let requestedId = url.searchParams.get('id') ?? '';
    const contentType = String(req.headers['content-type'] ?? '');
    if (contentType.toLowerCase().startsWith('multipart/form-data')) {
      const parts = parseMultipart(upload, contentType);
      const filePart = parts.find((part) => part.filename) ?? parts.find((part) => part.name === 'file');
      if (!filePart) {
        fail(res, 400, 'NO_FILE', '没有找到上传文件');
        return true;
      }
      fileBuffer = filePart.data;
      filename = filePart.filename ?? filename;
      requestedId = parts.find((part) => part.name === 'id')?.data?.toString('utf8').trim() || requestedId;
    }
    if (!filename) {
      fail(res, 400, 'NO_FILENAME', '缺少文件名');
      return true;
    }
    const safeName = basename(filename);
    if (extname(safeName).toLowerCase() !== '.zip') {
      fail(res, 400, 'BAD_EXTENSION', '只允许上传 .zip 插件包');
      return true;
    }
    if (fileBuffer.length > MAX_UPLOAD_BYTES) {
      fail(res, 413, 'TOO_LARGE', '插件包不能超过 50MB');
      return true;
    }
    if (!isZipBuffer(fileBuffer)) {
      fail(res, 400, 'BAD_ZIP', '文件不是合法的 ZIP 包');
      return true;
    }
    const entryNames = listZipEntryNames(fileBuffer);
    if (!entryNames) {
      fail(res, 400, 'BAD_ZIP', 'ZIP 中央目录无法解析');
      return true;
    }
    if (hasUnsafeZipEntry(entryNames)) {
      fail(res, 400, 'UNSAFE_ZIP_ENTRY', 'ZIP 内包含非法路径条目');
      return true;
    }
    const id = sanitizePluginId(requestedId || safeName.replace(/\.zip$/i, ''));
    if (!id) {
      fail(res, 400, 'BAD_ID', '插件 ID 不合法');
      return true;
    }
    const pluginsDir = join(store.dataDir, 'plugins');
    mkdirSync(pluginsDir, { recursive: true });
    const target = resolve(pluginsDir, `${id}.zip`);
    if (!target.startsWith(pluginsDir + sep)) {
      fail(res, 403, 'FORBIDDEN_PATH', '目标路径不合法');
      return true;
    }
    writeFileSync(target, fileBuffer);
    const sha256 = createHash('sha256').update(fileBuffer).digest('hex');
    logLine('info', `插件包上传：${id} (${fileBuffer.length} 字节)`);
    sendJson(res, 200, { ok: true, id, file: target, size: fileBuffer.length, sha256 });
    return true;
  }

  if (path === '/api/plugin/install' || path === '/api/plugin/uninstall' || path === '/api/plugin/enable' || path === '/api/plugin/disable') {
    const body = await readJson(req, 1024 * 1024);
    const id = sanitizePluginId(body.id ?? body.pluginId);
    if (!id) {
      fail(res, 400, 'BAD_ID', '插件 ID 不合法');
      return true;
    }
    const method = path.split('/').pop();
    const params = { id };
    if (method === 'install') {
      const file = resolve(join(store.dataDir, 'plugins', `${id}.zip`));
      if (existsSync(file)) {
        // 平板端无法读取主机路径，直接把 ZIP 以 base64 经 RPC 下发
        params.fileBase64 = readFileSync(file).toString('base64');
      }
    }
    await rpcRoute(res, `plugin.${method}`, params);
    return true;
  }

  if (path === '/api/plugin/permissions/revoke') {
    const body = await readJson(req, 1024 * 1024);
    const id = sanitizePluginId(body.id ?? body.pluginId);
    if (!id) {
      fail(res, 400, 'BAD_ID', '插件 ID 不合法');
      return true;
    }
    const permissions = Array.isArray(body.permissions) ? body.permissions.map(String) : [];
    if (!permissions.length) {
      fail(res, 400, 'NO_PERMISSIONS', '需要指定要撤销的权限');
      return true;
    }
    await rpcRoute(res, 'plugin.permissions.revoke', { id, permissions });
    return true;
  }

  return false;
}
