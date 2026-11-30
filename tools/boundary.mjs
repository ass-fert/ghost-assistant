#!/usr/bin/env node
/**
 * 模块边界检查（零配置、CI 必跑）。
 *
 * 检查四件事：
 *   1. 分层矩阵：谁可以依赖谁（web / server 各自一套）；
 *   2. 公共入口：跨模块只能 import 模块的 index/公开文件，不能深入实现目录；
 *   3. 禁止依赖项：兼容壳、组合根、测试入口不能被业务代码反向依赖；
 *   4. 循环依赖与无法解析的相对路径。
 *
 * 用法：node tools/boundary.mjs [--verbose]
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { init, parse } from 'es-module-lexer';

await init;

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const VERBOSE = process.argv.includes('--verbose');

const toPosix = (path) => path.split(sep).join('/');
const relOf = (file) => toPosix(relative(ROOT, file));
const absOf = (rel) => resolve(ROOT, rel);

const SCAN_ROOTS = ['web/src', 'server'];

/**
 * 分层规则：importer context -> 允许的 target context。
 * tools/ 是测试与构建夹具，不受矩阵约束。
 */
const ALLOWED = {
  'web:shared': [],
  'web:core': ['web:shared', 'web:core'],
  'web:platform': ['web:shared', 'web:platform'],
  'web:app': ['web:core', 'web:shared', 'web:app'],
  'web:ui': ['web:core', 'web:shared', 'web:ui'],
  'web:pages': ['web:core', 'web:shared', 'web:ui', 'web:pages'],
  'web:main': ['web:core', 'web:shared', 'web:platform', 'web:app', 'web:ui', 'web:pages', 'web:main'],
  'server:devices': [],
  'server:kernel': [],
  'server:store': ['server:kernel'],
  'server:agent': ['server:devices', 'server:kernel'],
  'server:astrbot': ['server:kernel'],
  'server:bridge': ['server:devices', 'server:agent', 'server:kernel'],
  'server:admin': ['server:store', 'server:bridge', 'server:kernel'],
  'server:market': ['server:store', 'server:kernel'],
  'server:app': [
    'server:store',
    'server:agent',
    'server:astrbot',
    'server:bridge',
    'server:admin',
    'server:market',
    'server:devices',
    'server:kernel',
  ],
  'server:entry': null,
  tools: null,
};

/** 私有实现目录 -> 唯一公共入口。 */
const PRIVATE_DIRS = [
  { dir: 'web/src/core/plugins', entry: 'web/src/core/plugins/index.js' },
  { dir: 'web/src/core/db', entry: 'web/src/core/db.js' },
  { dir: 'web/src/core/alerts', entry: 'web/src/core/alerts.js' },
  { dir: 'web/src/core/ui-engine', entry: 'web/src/core/ui-engine.js' },
  { dir: 'web/src/pages/console', entry: 'web/src/pages/console/index.js' },
  { dir: 'web/src/ui/settings', entry: 'web/src/ui/settings/index.js' },
  { dir: 'web/src/ui/panels', entry: 'web/src/ui/panels/index.js' },
  { dir: 'server/devices', entry: 'server/devices/index.mjs' },
  { dir: 'server/store', entry: 'server/store/index.mjs' },
  { dir: 'server/agent', entry: 'server/agent/index.mjs' },
  { dir: 'server/astrbot', entry: 'server/astrbot/index.mjs' },
  { dir: 'server/bridge', entry: 'server/bridge/index.mjs' },
  { dir: 'server/admin', entry: 'server/admin/index.mjs' },
  { dir: 'server/market', entry: 'server/market/index.mjs' },
  { dir: 'server/kernel', entry: 'server/kernel/index.mjs' },
];

/** 业务代码绝不能依赖这些文件。 */
const FORBIDDEN_TARGETS = new Set([
  'web/src/main.js',
  'server/start.mjs',
  'server/desktop.mjs',
  'server/android-main.mjs',
  'server/selftest.mjs',
  'server/store.mjs',
  'server/agent.mjs',
  'server/bridge.mjs',
  'server/admin.mjs',
  'server/market.mjs',
]);

const PACKAGE = JSON.parse(readFileSync(absOf('package.json'), 'utf8'));
const DECLARED_DEPS = new Set([
  ...Object.keys(PACKAGE.dependencies ?? {}),
  ...Object.keys(PACKAGE.devDependencies ?? {}),
]);

const isInside = (file, dir) => file === dir || file.startsWith(`${dir}/`);

function contextOf(relPath) {
  if (relPath === 'web/src/main.js') return 'web:main';
  if (relPath.startsWith('web/src/')) {
    const top = relPath.slice('web/src/'.length).split('/')[0];
    return `web:${top}`;
  }
  if (relPath === 'server/start.mjs' || relPath === 'server/selftest.mjs' || relPath === 'server/android-main.mjs'
    || relPath === 'server/desktop.mjs') {
    return 'server:entry';
  }
  if (relPath === 'server/app.mjs' || relPath === 'server/config.mjs') return 'server:app';
  if (relPath.startsWith('server/')) {
    const top = relPath.slice('server/'.length).split('/')[0];
    if (['devices', 'kernel', 'store', 'agent', 'astrbot', 'bridge', 'admin', 'market'].includes(top)) return `server:${top}`;
  }
  return 'other';
}

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(absOf(dir), { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'data') continue;
    const child = `${dir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...walk(child));
    else if (/\.(mjs|js)$/.test(entry.name)) out.push(child);
  }
  return out;
}

function lineAt(source, index) {
  let line = 1;
  for (let i = 0; i < index && i < source.length; i += 1) {
    if (source[i] === '\n') line += 1;
  }
  return line;
}

const files = SCAN_ROOTS.flatMap(walk).sort();
const violations = [];
const edges = [];
let importCount = 0;

for (const relFile of files) {
  const source = readFileSync(absOf(relFile), 'utf8');
  let imports;
  try {
    [imports] = parse(source);
  } catch (error) {
    violations.push({ file: relFile, line: 0, rule: 'parse', message: `无法解析：${error.message}` });
    continue;
  }
  const ctx = contextOf(relFile);

  for (const item of imports) {
    if (!item.n) continue; // import.meta / 空说明符
    importCount += 1;
    const spec = item.n;
    const line = lineAt(source, item.ss);

    if (spec.startsWith('.') || spec.startsWith('/')) {
      const targetAbs = resolve(dirname(absOf(relFile)), spec);
      const targetRel = relOf(targetAbs);
      let resolved = false;
      try {
        resolved = statSync(targetAbs).isFile();
      } catch {
        resolved = false;
      }
      if (!resolved) {
        violations.push({
          file: relFile,
          line,
          rule: 'unresolved',
          message: `无法解析的相对依赖 ${spec}（解析为 ${targetRel}）`,
        });
        continue;
      }
      edges.push({ from: relFile, to: targetRel, line });

      if (FORBIDDEN_TARGETS.has(targetRel)) {
        violations.push({
          file: relFile,
          line,
          rule: 'forbidden-target',
          message: `禁止依赖 ${targetRel}（组合根/兼容壳/测试入口不可被业务代码引用）`,
        });
        continue;
      }

      const targetCtx = contextOf(targetRel);
      const allowed = ALLOWED[ctx];
      if (targetCtx !== ctx && allowed && !allowed.includes(targetCtx)) {
        violations.push({
          file: relFile,
          line,
          rule: 'layer',
          message: `${ctx} 不允许依赖 ${targetCtx}（${targetRel}）`,
        });
      }

      for (const { dir, entry } of PRIVATE_DIRS) {
        if (!isInside(targetRel, dir)) continue;
        const importerInside = isInside(relFile, dir);
        const importerIsEntry = relFile === entry;
        if (importerInside || importerIsEntry) continue;
        if (targetRel === entry) continue;
        violations.push({
          file: relFile,
          line,
          rule: 'private-import',
          message: `${dir} 只能通过公共入口 ${entry} 引用（当前 ${spec}）`,
        });
        break;
      }
      continue;
    }

    if (spec.startsWith('node:')) continue;
    const pkgName = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
    if (!DECLARED_DEPS.has(pkgName)) {
      violations.push({
        file: relFile,
        line,
        rule: 'undeclared-dependency',
        message: `依赖 ${spec} 未在根 package.json 声明`,
      });
    }
  }
}

/* ------------------------------ 循环依赖 ------------------------------ */
const graph = new Map();
for (const edge of edges) {
  if (!graph.has(edge.from)) graph.set(edge.from, []);
  graph.get(edge.from).push(edge.to);
}
const color = new Map();
const stack = [];
const cycles = [];
function dfs(node) {
  if (cycles.length >= 10) return;
  const state = color.get(node) ?? 0;
  if (state === 1) {
    const start = stack.indexOf(node);
    cycles.push([...stack.slice(start), node]);
    return;
  }
  if (state === 2) return;
  color.set(node, 1);
  stack.push(node);
  for (const next of graph.get(node) ?? []) dfs(next);
  stack.pop();
  color.set(node, 2);
}
for (const file of graph.keys()) dfs(file);

for (const cycle of cycles) {
  violations.push({
    file: cycle[0],
    line: 0,
    rule: 'cycle',
    message: `循环依赖：${cycle.join(' -> ')}`,
  });
}

/* ------------------------------ 兼容壳存在性 ------------------------------ */
for (const legacy of ['server/store.mjs', 'server/agent.mjs', 'server/bridge.mjs', 'server/admin.mjs', 'server/market.mjs']) {
  try {
    if (statSync(absOf(legacy)).isFile()) {
      violations.push({ file: legacy, line: 0, rule: 'legacy-shim', message: '兼容壳必须删除，公共入口是模块目录的 index' });
    }
  } catch {
    /* 不存在即通过 */
  }
}

/* ------------------------------ 输出 ------------------------------ */
if (VERBOSE && cycles.length === 0) {
  for (const [from, targets] of graph) {
    console.log(`${from} -> ${targets.join(', ')}`);
  }
}

if (violations.length) {
  console.error(`✗ 模块边界检查失败：${violations.length} 项（扫描 ${files.length} 个文件 / ${importCount} 条依赖）\n`);
  for (const item of violations) {
    const at = item.line ? `${item.file}:${item.line}` : item.file;
    console.error(`  [${item.rule}] ${at}\n      ${item.message}`);
  }
  console.error('\n规则与目录约定见 docs/MODULES.md');
  process.exit(1);
}

console.log(`✓ 模块边界检查通过（${files.length} 个文件 / ${importCount} 条依赖 / ${edges.length} 条内部边 / 0 循环）`);
