import { readZip } from './plugins/zip.js';

const CHUNK_BYTES = 192 * 1024; // 3 的倍数，base64 无填充问题
const MAX_TOTAL = 120 * 1024 * 1024;
const MAX_FILES = 500;

const encodeBase64 = (bytes) => {
  let text = '';
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    text += String.fromCharCode.apply(null, bytes.subarray(offset, offset + 8192));
  }
  return btoa(text);
};

const sanitizeId = (name) => String(name)
  .replace(/\.zip$/i, '')
  .toLowerCase()
  .replace(/[^a-z0-9_-]+/g, '-')
  .replace(/^-+|-+$/g, '')
  .slice(0, 32) || 'model';

const uniqueId = (base, existing) => {
  if (!existing.includes(base)) return base;
  for (let index = 2; index < 100; index += 1) {
    const next = `${base}-${index}`;
    if (!existing.includes(next)) return next;
  }
  return `${base}-${Date.now().toString(36)}`;
};

async function writeFile(id, relative, bytes) {
  let first = true;
  for (let offset = 0; offset < bytes.length; offset += CHUNK_BYTES) {
    const chunk = bytes.subarray(offset, Math.min(offset + CHUNK_BYTES, bytes.length));
    const ok = window.GhostShell.writeModelChunk(id, relative, encodeBase64(chunk), !first);
    if (!ok) throw new Error(`写入失败：${relative}`);
    first = false;
  }
  if (bytes.length === 0) window.GhostShell.writeModelChunk(id, relative, '', false);
}

/**
 * 解析 Live2D ZIP 并通过 Android 桥把文件落到应用私有目录。
 * 只支持原生外壳；浏览器模式没有文件系统写入能力。
 */
export async function importModelZip(buffer, filename, existingIds = [], onProgress = () => {}) {
  const shell = window.GhostShell;
  if (!shell?.beginModelImport) throw new Error('当前环境不支持导入模型（需要在 Android 应用内）');

  const files = await readZip(buffer);
  const entries = [...files.entries()].filter(([name]) => name && !name.endsWith('/'));
  if (!entries.length) throw new Error('ZIP 是空的');
  if (entries.length > MAX_FILES) throw new Error(`文件太多（上限 ${MAX_FILES}）`);

  const jsonEntry = entries.find(([name]) => name.toLowerCase().endsWith('.model3.json'));
  if (!jsonEntry) throw new Error('ZIP 里没有 .model3.json');
  const jsonName = jsonEntry[0].replace(/\\/g, '/');
  const prefix = jsonName.slice(0, jsonName.lastIndexOf('/') + 1);

  let json;
  try {
    json = JSON.parse(new TextDecoder().decode(jsonEntry[1]));
  } catch {
    throw new Error('model3.json 不是合法 JSON');
  }
  const refs = json.FileReferences;
  if (!refs?.Moc) throw new Error('model3.json 缺少 FileReferences.Moc');

  const findEntry = (relative) => {
    const normalized = String(relative).replace(/\\/g, '/');
    return entries.find(([name]) => name === `${prefix}${normalized}`) ?? entries.find(([name]) => name === normalized);
  };

  const mocEntry = findEntry(refs.Moc);
  if (!mocEntry) throw new Error(`缺少模型文件：${refs.Moc}`);
  if (mocEntry[1][0] !== 0x4d || mocEntry[1][1] !== 0x4f || mocEntry[1][2] !== 0x43 || mocEntry[1][3] !== 0x33) {
    throw new Error('moc3 文件头不合法');
  }
  const mocVersion = mocEntry[1][4];
  if (mocVersion > 5) throw new Error(`moc3 版本 ${mocVersion} 高于当前 Core（最高 5）`);

  const scoped = entries.filter(([name]) => name.startsWith(prefix));
  const total = scoped.reduce((sum, [, data]) => sum + data.length, 0);
  if (total > MAX_TOTAL) throw new Error('模型包超过 120MB');

  const id = uniqueId(sanitizeId(filename), existingIds);
  if (!shell.beginModelImport(id)) throw new Error('无法创建模型目录');

  let index = 0;
  try {
    for (const [name, data] of scoped) {
      const relative = name.slice(prefix.length);
      if (!relative) continue;
      const target = name === jsonName ? `${id}.model3.json` : relative;
      await writeFile(id, target, data);
      index += 1;
      onProgress(index, scoped.length);
    }
    const path = shell.finishModelImport(id);
    if (!path) throw new Error('模型文件不完整，导入失败');
    return { id, name: filename.replace(/\.zip$/i, ''), path };
  } catch (error) {
    shell.deleteImportedModel?.(id);
    throw error;
  }
}
