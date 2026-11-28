/**
 * 结构化日志：一行一个 JSON，便于采集与检索。
 * 领域模块通过注入的 logger 记录，不直接依赖 console。
 */
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

export function createLogger({ scope = 'ghost', level = 'info', stream = process.stderr } = {}) {
  const threshold = LEVELS[level] ?? LEVELS.info;

  function emit(levelName, message, meta) {
    if ((LEVELS[levelName] ?? LEVELS.info) < threshold) return;
    const record = {
      ts: new Date().toISOString(),
      level: levelName,
      scope,
      msg: String(message),
      ...(meta && typeof meta === 'object' ? { meta } : {}),
    };
    stream.write(`${JSON.stringify(record)}\n`);
  }

  return {
    level,
    debug: (message, meta) => emit('debug', message, meta),
    info: (message, meta) => emit('info', message, meta),
    warn: (message, meta) => emit('warn', message, meta),
    error: (message, meta) => emit('error', message, meta),
    child: (childScope) => createLogger({ scope: `${scope}.${childScope}`, level, stream }),
  };
}
