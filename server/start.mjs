/**
 * 服务端 CLI 入口：加载配置 -> 组合根装配 -> 打印接入信息 -> 等待退出信号。
 * 这里只做进程级职责（参数、信号、退出码），不包含任何业务逻辑。
 */
import { networkInterfaces } from 'node:os';
import { loadConfig } from './config.mjs';
import { createApp } from './app.mjs';

function lanAddress() {
  for (const list of Object.values(networkInterfaces())) {
    for (const item of list ?? []) {
      if (item.family === 'IPv4' && !item.internal) return item.address;
    }
  }
  return '127.0.0.1';
}

let app = null;
let shuttingDown = false;

async function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log('\n[ghost] 正在关闭服务…');
  try {
    await app?.close();
  } catch (error) {
    console.error('[ghost] 关闭时出现错误：', error);
  }
  console.log('[ghost] 已退出');
  process.exit(code);
}

process.on('SIGINT', () => void shutdown(0));
process.on('SIGTERM', () => void shutdown(0));

async function main() {
  const config = loadConfig();
  for (const warning of config.warnings) console.warn(`[config] ${warning}`);

  app = await createApp({ config });
  const { store, bridge } = app;
  const ip = lanAddress();

  console.log('');
  console.log('  幽灵 · AI 管家服务已启动');
  console.log(`  运行模式        : ${config.mode}`);
  console.log(`  数据层          : ${store.kind === 'sqlite' ? 'SQLite' : 'JSON'} -> ${store.path}`);
  console.log(`  平板端 WebSocket: ws://${ip}:${config.bridgePort}/ws`);
  console.log(`  接入 Token      : ${config.production ? '（生产模式不打印，见 TOKEN）' : config.bridgeToken}`);
  console.log(`  局域网管理后台  : http://${ip}:${config.adminPort}/admin`);
  console.log(`  插件市场        : http://${ip}:${config.marketPort}/market/list`);
  console.log(`  健康检查        : http://${ip}:${config.adminPort}/health`);
  console.log(`  Agent           : ${bridge.agent?.llmEnabled ? '已配置 LLM' : '规则兜底模式'}`);
  const astrbotStatus = (() => {
    try {
      return app.astrbot?.status?.() ?? null;
    } catch {
      return null;
    }
  })();
  if (astrbotStatus) {
    const stateText = {
      running: '运行中',
      starting: '启动中',
      installing: '安装中',
      'not-installed': '未安装（后台 → AstrBot → 一键安装）',
      disabled: '已禁用',
      error: '异常',
      stopped: '已停止',
    }[astrbotStatus.state] ?? astrbotStatus.state;
    console.log(`  AstrBot         : ${stateText} · ${astrbotStatus.mode} · ${astrbotStatus.baseUrl}`);
  }
  console.log('  按 Ctrl+C 结束');
  console.log('');
}

main().catch(async (error) => {
  console.error('[ghost] 启动失败：', error.message);
  await app?.close().catch(() => {});
  process.exitCode = 1;
});
