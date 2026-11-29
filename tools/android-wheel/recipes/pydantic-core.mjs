/** pydantic-core 的构建配方（crate 目录 = sdist 解压后的根）。 */
export default {
  name: 'pydantic-core',
  packageName: 'pydantic-core',
  version: '2.41.5',
  soName: '_pydantic_core',
  soDest: 'pydantic_core/_pydantic_core.cpython-312.so',
  moduleSources: ['python/pydantic_core'],
  pythonVersion: '3.12',
  summary: 'Core validation logic for pydantic (Android build)',
};
