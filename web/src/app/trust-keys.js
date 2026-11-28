/**
 * 首次启动写入内置演示公钥（插件市场/示例包用）。
 * 已有 trustKeys 时不做任何事。
 */
export async function seedTrustKeys(db) {
  try {
    const keys = (await db.getKv('trustKeys', {})) ?? {};
    if (keys['demo-official']) return;
    const response = await fetch('./plugins/demo-key.json');
    if (!response.ok) return;
    const demo = await response.json();
    keys[demo.keyId] = { pem: demo.pem, name: demo.name, official: true };
    await db.setKv('trustKeys', keys);
  } catch (error) {
    console.info('[plugins] 内置信任密钥不可用', error.message);
  }
}
