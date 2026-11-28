/**
 * 插件市场公共入口。
 * 实现拆分在 market/ 下：zip（读写）、keys（密钥/撤销）、catalog（索引/签名）、
 * index（HTTP 服务）。
 */
import { createZip, readZipEntries } from './market/zip.mjs';
import { scanPackages, listItems } from './market/catalog.mjs';
import { startMarket, DEFAULT_MARKET_DIR } from './market/index.mjs';

export { createZip, readZipEntries, scanPackages, listItems, startMarket, DEFAULT_MARKET_DIR };

export default { startMarket, createZip, readZipEntries, scanPackages, DEFAULT_MARKET_DIR };
