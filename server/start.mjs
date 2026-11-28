/**
 * 一条命令启动 bridge(8899) / admin(8090) / market(8091)。
 * 三者共享同一个 store 与同一套 WebSocket 连接，Ctrl+C 优雅退出。
 *
 * 环境变量：
 *   BRIDGE_PORT / ADMIN_PORT / MARKET_PORT
 *   TOKEN（默认 ghost-demo）
 *   ADMIN_PASSWORD（默认 ghost-admin）
 *   LLM_BASE_URL / LLM_API_KEY / LLM_MODEL（可选）
 */
import { networkInterfaces } from 'node:os';
import { openStore } from './store.mjs';
import { Agent } from './agent.mjs';
import { startBridge, closeBridge } from './bridge.mjs';
import { startAdmin } from './admin.mjs';
import { startMarket } from './market.mjs';

const bridgePort = Number(process.env.BRIDGE_PORT ?? process.env.PORT ?? 8899);
const adminPort = Number(process.env.ADMIN_PORT ?? 8090);
const marketPort = Number(process.env.MARKET_PORT ?? 8091);
const token = String(process.env.TOKEN ?? 'ghost-demo');
const adminPassword = String(process.env.ADMIN_PASSWORD ?? 'ghost-admin');

function lanAddress() {
  for (const list of Object.values(networkInterfaces())) {
    for (const item of list ?? []) {
      if (item.family === 'IPv4' && !item.internal) return item.address;
    }
  }
  return '127.0.0.1';
}

let store = null;
let admin = null;
let market = null;
let shuttingDown = false;

async function closeAll() {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log('\n[ghost] 正在关闭服务…');
  const results = await Promise.allSettled([admin?.close?.(), market?.close?.(), closeBridge()]);
  for (const result of results) {
    if (result.status === 'rejected') console.warn('[ghost] 关闭时出现错误：', result.reason?.message ?? result.reason);
  }
  try {
    store?.close();
  } catch (error) {
    console.warn('[ghost] 数据层关闭失败：', error.message);
  }
  console.log('[ghost] 已退出');
}

async function main() {
  store = await openStore();
  console.log(`[ghost] 数据层：${store.kind === 'sqlite' ? 'SQLite' : 'JSON'} -> ${store.path}`);

  const agent = new Agent({ store });
  console.log(`[ghost] Agent：${agent.llmEnabled ? '已配置 LLM' : '规则兜底模式'}`);

  const bridge = await startBridge({ port: bridgePort, token, store, agent });
  admin = await startAdmin({ port: adminPort, store, password: adminPassword, bridge });
  market = await startMarket({ port: marketPort, store });

  const ip = lanAddress();
  console.log('');
  console.log('  幽灵 · AI 管家服务已启动');
  console.log(`  平板端 WebSocket : ws://${ip}:${bridgePort}/ws?token=${token}`);
  console.log(`  局域网管理后台   : http://${ip}:${adminPort}/admin`);
  console.log(`  插件市场         : http://${ip}:${marketPort}/market/list`);
  console.log(`  健康检查         : http://${ip}:${adminPort}/health`);
  console.log(`  桥接状态         : ${JSON.stringify(bridge.getRuntimeInfo())}`);
  console.log('  按 Ctrl+C 结束');
  console.log('');
}

process.on('SIGINT', () => {
  closeAll()
    .catch((error) => console.error('[ghost] 关闭失败', error))
    .finally(() => process.exit(0));
});
process.on('SIGTERM', () => {
  closeAll()
    .catch((error) => console.error('[ghost] 关闭失败', error))
    .finally(() => process.exit(0));
});

main().catch(async (error) => {
  console.error('[ghost] 启动失败：', error);
  await closeAll();
  process.exitCode = 1;
});
