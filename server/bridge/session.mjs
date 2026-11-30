/**
 * 单个平板端连接：协议上下行、风险确认、插件工具调用、Agent 上下文。
 * 所有共享状态都挂在 bridge 实例上，不再访问模块级变量。
 */
import { splitSentences } from '../agent/index.mjs';
import { isHighRisk } from '../devices/index.mjs';
import { normalizeTouchZone, pickTouchLine, readTouchMemory, writeTouchMemory } from './touch.mjs';

const RISK_TIMEOUT_MS = 12000;
const PLUGIN_TIMEOUT_MS = 5000;

function isOpen(socket) {
  return socket && socket.readyState === socket.OPEN;
}

export function rejectPendingForSocket(bridge, socket, reason) {
  for (const [reqId, pending] of bridge.rpcPending) {
    if (pending.socket !== socket) continue;
    clearTimeout(pending.timer);
    bridge.rpcPending.delete(reqId);
    const error = new Error(reason);
    error.code = 'NO_CLIENT';
    error.status = 503;
    pending.reject(error);
  }
  for (const [toolCallId, pending] of bridge.pluginPending) {
    if (pending.socket !== socket) continue;
    clearTimeout(pending.timer);
    bridge.pluginPending.delete(toolCallId);
    pending.reject(new Error(reason));
  }
}

export function createSession(bridge, socket) {
  const session = {
    socket,
    pendingRisk: new Map(),
    riskNotices: new Map(),
    timers: new Set(),
  };

  const send = (payload) => {
    if (isOpen(socket)) socket.send(JSON.stringify(payload));
  };
  session.send = send;

  const later = (fn, ms) => {
    const timer = setTimeout(() => {
      session.timers.delete(timer);
      fn();
    }, ms);
    session.timers.add(timer);
  };

  const speak = (text, emotion = 'neutral', meta = null) => {
    const motionId = emotion === 'happy' ? 'nod' : emotion === 'worried' ? 'tilt' : emotion === 'alert' ? 'surprise' : 'idle';
    send({ type: 'live2d_motion', motionId });
    let delay = 0;
    const streamId = bridge.nextId('s');
    for (const line of splitSentences(text)) {
      later(() => send({ type: 'tts_speak', text: line, streamId, emotion, ...(meta ? { meta } : {}) }), delay);
      delay += 380;
    }
  };

  const control = (deviceId, cmd, { awaitRisk = false } = {}) => {
    const toolCallId = bridge.nextId('t');
    const device = bridge.devices.get(deviceId);
    send({ type: 'device_control', toolCallId, deviceId, cmd });
    if (isHighRisk(device)) {
      // 记录一次待确认，用于用户取消时给出反馈。
      const noticeTimer = setTimeout(() => {
        session.riskNotices.delete(toolCallId);
        session.timers.delete(noticeTimer);
      }, 60000);
      session.timers.add(noticeTimer);
      session.riskNotices.set(toolCallId, { deviceId, cmd });
    }
    if (!awaitRisk) return Promise.resolve(true);
    return new Promise((resolvePromise) => {
      const timer = setTimeout(() => {
        session.pendingRisk.delete(toolCallId);
        session.timers.delete(timer);
        resolvePromise(false);
      }, RISK_TIMEOUT_MS);
      session.timers.add(timer);
      session.pendingRisk.set(toolCallId, (accept) => {
        clearTimeout(timer);
        session.timers.delete(timer);
        session.pendingRisk.delete(toolCallId);
        resolvePromise(accept);
      });
    });
  };

  const invokePlugin = ({ pluginId, tool, args = {} }) => {
    const toolCallId = bridge.nextId('pt');
    send({ type: 'tool_call', toolCallId, name: 'plugin_tool', pluginId, tool, args });
    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        bridge.pluginPending.delete(toolCallId);
        rejectPromise(new Error('插件工具调用超时'));
      }, PLUGIN_TIMEOUT_MS);
      bridge.pluginPending.set(toolCallId, {
        socket,
        resolve: resolvePromise,
        reject: rejectPromise,
        timer,
        pluginId,
        tool,
      });
    });
  };

  /** 交给 Agent 的上下文。 */
  const ctx = {
    source: 'client',
    send,
    speak,
    control,
    listDevices: () => [...bridge.devices.values()],
    rpc: (method, params, timeoutMs) => bridge.sendRpc(method, params, { timeoutMs }),
    invokePlugin,
  };

  send({ type: 'dialog_state', state: 'IDLE' });
  const hour = new Date().getHours();
  const greeting = hour < 11 ? '早上好呀。' : hour < 18 ? '下午好呀。' : '晚上好呀。';
  later(() => {
    speak(`${greeting}我在这儿。`, 'happy', { greeting: true });
    try {
      bridge.store?.addChat({
        role: 'assistant',
        text: `${greeting}我在这儿。`,
        meta: { source: 'greeting' },
      });
    } catch {
      /* 日志失败不影响连接 */
    }
  }, 700);

  socket.on('message', async (raw) => {
    let message;
    try {
      message = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (!message || typeof message.type !== 'string') return;

    if (message.type === 'ping') {
      send({ type: 'pong', ts: Date.now() });
      return;
    }

    if (message.type === 'device_state') {
      if (!message.deviceId) return;
      const previous = bridge.devices.get(message.deviceId) ?? {};
      const entity = {
        ...previous,
        ...message,
        online: message.online !== false,
        extra: {
          name: message.extra?.name ?? previous.extra?.name ?? previous.name ?? message.deviceId,
          riskLevel:
            message.extra?.riskLevel ??
            previous.extra?.riskLevel ??
            (isHighRisk({ deviceId: message.deviceId, extra: message.extra }) ? 'high' : 'low'),
        },
      };
      bridge.devices.set(message.deviceId, entity);
      try {
        bridge.store?.upsertDevice(message.deviceId, entity);
      } catch (error) {
        bridge.log('设备镜像写入失败', error.message);
      }
      return;
    }

    if (message.type === 'risk_confirm') {
      const accepted = Boolean(message.accept);
      const waiter = session.pendingRisk.get(message.toolCallId);
      if (waiter) waiter(accepted);
      if (!accepted) {
        session.riskNotices.delete(message.toolCallId);
        speak('好的，那我先不动它。', 'neutral');
      }
      return;
    }

    if (message.type === 'live2d_tap') {
      // 视觉反馈由平板本地立即完成；这里只回一句「有记忆」的台词。
      // 120ms 只为错开动作起手，不承担「即时性」。
      const picked = pickTouchLine({
        zone: normalizeTouchZone(message.zone),
        memory: readTouchMemory(bridge.store),
        now: Date.now(),
      });
      writeTouchMemory(bridge.store, picked.memory);
      later(() => speak(picked.text, picked.emotion, { source: 'touch', zone: normalizeTouchZone(message.zone) }), 120);
      return;
    }

    if (message.type === 'wake_up') {
      send({ type: 'dialog_state', state: 'LISTENING' });
      return;
    }

    if (message.type === 'asr_result') {
      const text = String(message.text ?? '').trim();
      if (!text || message.isFinal === false) return;
      send({ type: 'dialog_state', state: 'THINKING' });
      later(() => {
        Promise.resolve(bridge.agent?.handleUtterance(text, ctx)).catch((error) => {
          bridge.log('Agent 处理失败', error.message);
          send({ type: 'dialog_state', state: 'IDLE' });
          speak('我刚刚走神了，你再说一次好吗？', 'worried');
        });
      }, 420);
      return;
    }

    if (message.type === 'admin_response') {
      const pending = bridge.rpcPending.get(message.reqId);
      if (!pending) return;
      clearTimeout(pending.timer);
      bridge.rpcPending.delete(message.reqId);
      if (message.ok) {
        pending.resolve(message.data ?? null);
      } else {
        const error = new Error(message.error?.message ?? message.error ?? '平板端处理失败');
        error.code = 'CLIENT_ERROR';
        error.status = 502;
        pending.reject(error);
      }
      return;
    }

    if (message.type === 'plugin_result') {
      const pending = bridge.pluginPending.get(message.toolCallId);
      if (!pending) return;
      clearTimeout(pending.timer);
      bridge.pluginPending.delete(message.toolCallId);
      if (message.ok === false) pending.reject(new Error(message.error?.message ?? message.error ?? '插件执行失败'));
      else pending.resolve(message.data ?? message.result ?? null);
      return;
    }

    if (message.type === 'llm_status' || message.type === 'llm_config' || message.type === 'llm_test') {
      handleLlmRequest(bridge, session, message);
      return;
    }

    if (
      message.type === 'tts_status'
      || message.type === 'tts_config'
      || message.type === 'tts_test'
      || message.type === 'tts_synth'
    ) {
      handleTtsRequest(bridge, session, message);
      return;
    }

    if (message.type.startsWith('plugin_')) {
      handlePluginUpstream(bridge, session, message);
      return;
    }

    if (message.type === 'alert') {
      send({ type: 'dialog_state', state: 'THINKING' });
      Promise.resolve(bridge.agent?.handleAlert(ctx, message))
        .catch((error) => bridge.log('告警处理失败', error.message))
        .finally(() => send({ type: 'dialog_state', state: 'IDLE' }));
      return;
    }

    if (message.type === 'pong') return;
  });

  socket.on('close', () => {
    for (const timer of session.timers) clearTimeout(timer);
    session.timers.clear();
    session.pendingRisk.clear();
    session.riskNotices.clear();
    bridge.sessions.delete(session);
    rejectPendingForSocket(bridge, socket, '平板端已断开');
    bridge.log(`client left (${bridge.sessions.size})`);
  });

  socket.on('error', (error) => bridge.log('客户端连接错误', error.message));

  bridge.sessions.add(session);
  return session;
}

function handlePluginUpstream(bridge, session, message) {
  const data = message.data ?? message;
  const plugins = Array.isArray(data)
    ? data
    : Array.isArray(data?.plugins)
      ? data.plugins
      : data?.plugin
        ? [data.plugin]
        : message.plugin
          ? [message.plugin]
          : null;
  if (plugins) {
    for (const plugin of plugins) {
      if (!plugin || !(plugin.id || plugin.pluginId)) continue;
      try {
        bridge.store?.upsertPlugin(plugin.id ?? plugin.pluginId, plugin);
      } catch (error) {
        bridge.log('插件镜像写入失败', error.message);
      }
    }
  }
  try {
    bridge.store?.addAudit({
      tool: message.type,
      args: { pluginId: message.pluginId ?? data?.id ?? null },
      result: { ok: true, received: true },
      source: 'client',
      durationMs: 0,
    });
  } catch {
    /* 忽略审计失败 */
  }
  session.send({ type: 'ack', of: message.type, ts: Date.now() });
}

/**
 * 在线语音通道（平板 → 服务端）：
 *   tts_status 查询（密钥只回尾号）、tts_config 写入、tts_test 试合成、
 *   tts_synth 合成一句并回 base64 音频。
 * 合成失败返回 ok=false，由平板自动回退本地音色，不在这里重试。
 */
async function handleTtsRequest(bridge, session, message) {
  const requestId = String(message.requestId ?? '');
  const reply = (ok, payload) => session.send({
    type: message.type,
    requestId,
    ok,
    ...(ok ? { data: payload } : { error: { message: String(payload?.message ?? payload ?? '请求失败') } }),
  });

  const agent = bridge.agent;
  if (!agent?.ttsStatus) {
    reply(false, '服务端语音合成不可用');
    return;
  }
  try {
    if (message.type === 'tts_status') {
      reply(true, agent.ttsStatus());
    } else if (message.type === 'tts_config') {
      reply(true, agent.configureTts({
        baseUrl: message.baseUrl,
        model: message.model,
        apiKey: message.apiKey,
        clearKey: message.clearKey === true,
      }));
    } else if (message.type === 'tts_test') {
      reply(true, await agent.testTts(message.voice));
    } else {
      const result = await agent.synthesize(message.text, message.voice);
      reply(true, {
        audio: result.audio.toString('base64'),
        mime: result.mime,
        voice: result.voice,
        bytes: result.audio.length,
      });
    }
  } catch (error) {
    bridge.log('TTS 请求失败', error.message);
    reply(false, error);
  }
}

/**
 * LLM 配置通道（平板 → 服务端）：
 *   llm_status 查询（密钥只回尾号）、llm_config 写入、llm_test 连通性测试。
 * 只做这三件事，不暴露通用配置读写。
 */
async function handleLlmRequest(bridge, session, message) {
  const requestId = String(message.requestId ?? '');
  const reply = (ok, payload) => session.send({
    type: message.type,
    requestId,
    ok,
    ...(ok ? { data: payload } : { error: { message: String(payload?.message ?? payload ?? '请求失败') } }),
  });

  const agent = bridge.agent;
  if (!agent?.llmStatus) {
    reply(false, '服务端 Agent 不可用');
    return;
  }
  try {
    if (message.type === 'llm_status') {
      reply(true, agent.llmStatus());
    } else if (message.type === 'llm_config') {
      reply(true, agent.configureLlm({
        baseUrl: message.baseUrl,
        model: message.model,
        apiKey: message.apiKey,
        clearKey: message.clearKey === true,
      }));
    } else {
      reply(true, await agent.testLlm());
    }
  } catch (error) {
    bridge.log('LLM 配置请求失败', error.message);
    reply(false, error);
  }
}
