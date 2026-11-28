/**
 * 数据层公共入口。
 * 具体实现按领域拆在 store/ 下：schema / 后端驱动 / repos / facade。
 * 调用方继续 `import { openStore } from './store.mjs'`，无需感知内部结构。
 */
import {
  openStore,
  hashPassword,
  verifyPassword,
  isSensitiveKey,
  maskConfigValue,
  maskConfigObject,
} from './store/index.mjs';

export * from './store/index.mjs';

export default { openStore, hashPassword, verifyPassword, isSensitiveKey, maskConfigValue, maskConfigObject };
