/** 市场密钥与撤销列表：首次启动生成 ECDSA P-256 密钥对，私钥只留在本地。 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync } from 'node:crypto';

export const KEY_ALGORITHM = 'ES256';

export function ensureKeys(keysDir) {
  mkdirSync(keysDir, { recursive: true });
  const privatePath = join(keysDir, 'market-private.pem');
  const publicPath = join(keysDir, 'market-public.pem');
  const metaPath = join(keysDir, 'meta.json');
  let privatePem;
  let publicPem;
  let meta = null;
  if (existsSync(metaPath)) {
    try {
      meta = JSON.parse(readFileSync(metaPath, 'utf8'));
    } catch {
      meta = null;
    }
  }
  if (existsSync(privatePath)) {
    privatePem = readFileSync(privatePath, 'utf8');
  } else {
    const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    privatePem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' });
    publicPem = pair.publicKey.export({ type: 'spki', format: 'pem' });
    writeFileSync(privatePath, privatePem, { encoding: 'utf8', mode: 0o600 });
    writeFileSync(publicPath, publicPem, { encoding: 'utf8', mode: 0o644 });
  }
  const privateKey = createPrivateKey(privatePem);
  const publicKey = createPublicKey(privateKey);
  publicPem = publicKey.export({ type: 'spki', format: 'pem' });
  const keyId = `mk_${createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 16)}`;
  if (!meta || meta.keyId !== keyId || meta.algorithm !== KEY_ALGORITHM) {
    meta = { keyId, algorithm: KEY_ALGORITHM, createdAt: meta?.createdAt ?? new Date().toISOString() };
    writeFileSync(metaPath, `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
  }
  if (!existsSync(publicPath)) writeFileSync(publicPath, publicPem, { encoding: 'utf8', mode: 0o644 });
  return { privateKey, publicPem, keyId: meta.keyId, createdAt: meta.createdAt };
}

export function ensureRevocations(marketDir) {
  const file = join(marketDir, 'revocations.json');
  if (existsSync(file)) {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'));
      if (Array.isArray(parsed.revoked)) return { ...parsed, file };
    } catch {
      /* 重建 */
    }
  }
  const payload = {
    revoked: [
      {
        id: 'ghost.example.legacy',
        version: '0.8.0',
        reason: '示例：旧版本存在权限越界，已停止分发',
        revokedAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    updatedAt: new Date().toISOString(),
  };
  writeFileSync(file, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return { ...payload, file };
}
