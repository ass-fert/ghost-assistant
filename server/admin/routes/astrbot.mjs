/**
 * 后台 AstrBot 控制接口：配置、启停、安装、连通性测试。
 *
 * 运行时由组合根注入；这里只做参数校验、调用与审计日志，不直接读配置/环境变量。
 */
import { fail, readJson, sendJson } from '../http.mjs';

function requireRuntime(ctx) {
  if (!ctx.astrbot) {
    const error = new Error('AstrBot 运行时未装配');
    error.status = 503;
    throw error;
  }
  return ctx.astrbot;
}

function withStatus(ctx, extra = {}) {
  return { ok: true, ...extra, status: ctx.astrbot.status() };
}

export async function astrbotRoutes(ctx, req, res, url, path) {
  const { logLine } = ctx;
  if (!path.startsWith('/api/astrbot/')) return false;

  if (path === '/api/astrbot/config') {
    const runtime = requireRuntime(ctx);
    const body = await readJson(req, 64 * 1024);
    const patch = body?.config && typeof body.config === 'object' ? body.config : body;
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      fail(res, 400, 'BAD_CONFIG', 'AstrBot 配置必须是对象');
      return true;
    }
    try {
      const status = await runtime.updateSettings(patch);
      logLine('info', `AstrBot 配置已保存（${status.config?.mode ?? ''}）`);
      sendJson(res, 200, { ok: true, ...status });
    } catch (error) {
      const code = /不允许|必须|只能|超时|地址/.test(error.message) ? 400 : 500;
      fail(res, code, 'BAD_CONFIG', error.message);
    }
    return true;
  }

  if (path === '/api/astrbot/start' || path === '/api/astrbot/restart') {
    const runtime = requireRuntime(ctx);
    try {
      const result = path.endsWith('restart') ? await runtime.restart() : await runtime.start();
      logLine('info', `AstrBot ${path.endsWith('restart') ? '重启' : '启动'}：${result.state}`);
      sendJson(res, 200, withStatus(ctx));
    } catch (error) {
      const status = Number(error.status) || 502;
      logLine('warn', `AstrBot 启动失败：${error.message}`);
      fail(res, status, 'ASTRBOT_START_FAILED', error.message);
    }
    return true;
  }

  if (path === '/api/astrbot/stop') {
    const runtime = requireRuntime(ctx);
    try {
      await runtime.stop();
      logLine('info', 'AstrBot 已停止');
      sendJson(res, 200, withStatus(ctx));
    } catch (error) {
      fail(res, 500, 'ASTRBOT_STOP_FAILED', error.message);
    }
    return true;
  }

  if (path === '/api/astrbot/password') {
    const runtime = requireRuntime(ctx);
    const body = await readJson(req, 16 * 1024);
    try {
      await runtime.resetDashboardPassword(body.password);
      logLine('info', 'AstrBot Dashboard 密码已更新');
      sendJson(res, 200, withStatus(ctx));
    } catch (error) {
      fail(res, 400, 'ASTRBOT_PASSWORD_FAILED', error.message);
    }
    return true;
  }

  if (path === '/api/astrbot/install') {
    const runtime = requireRuntime(ctx);
    // 安装可能持续数分钟：立即返回，前端轮询 /api/astrbot/status 看进度与日志。
    runtime
      .install()
      .then(() => logLine('info', 'AstrBot 安装完成'))
      .catch((error) => logLine('warn', `AstrBot 安装失败：${error.message}`));
    sendJson(res, 200, withStatus(ctx, { started: true }));
    return true;
  }

  if (path === '/api/astrbot/test') {
    const runtime = requireRuntime(ctx);
    const result = await runtime.testConnection();
    logLine(result.ok ? 'info' : 'warn', `AstrBot 连通性测试：${result.message}`);
    sendJson(res, 200, { ok: true, ...result });
    return true;
  }

  if (path === '/api/astrbot/logs') {
    const runtime = requireRuntime(ctx);
    sendJson(res, 200, { ok: true, items: runtime.logs(160) });
    return true;
  }

  return false;
}

export default astrbotRoutes;
