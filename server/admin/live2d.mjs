/** 后台 Live2D 模型目录扫描（web/live2d/<id>/<id>.model3.json）。 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = resolve(HERE, '..', '..', 'web');

export function listLive2dModels() {
  const root = join(WEB_ROOT, 'live2d');
  if (!existsSync(root)) return [];
  const items = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = join(root, entry.name);
    const modelFile = readdirSync(dir).find((name) => name.endsWith('.model3.json'));
    if (!modelFile) continue;
    let displayName = entry.name;
    try {
      const parsed = JSON.parse(readFileSync(join(dir, modelFile), 'utf8'));
      displayName = parsed?.name ?? parsed?.FileReferences?.Moc ?? entry.name;
    } catch {
      /* 使用目录名 */
    }
    items.push({
      id: entry.name,
      name: displayName,
      file: modelFile,
      url: `/live2d/${encodeURIComponent(entry.name)}/${encodeURIComponent(modelFile)}`,
    });
  }
  return items;
}
