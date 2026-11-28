/**
 * 对话记录：把「合并连续播报 / 独立告警 / 持久化到 IndexedDB」从 main.js 里独立出来。
 * 入参 savedChat 是启动时从 db 读到的最近记录，用于恢复计数与合并窗口。
 */

export function createChatLog({ store, db, savedChat = [] }) {
  let messageSeq = savedChat.length;
  let lastAssistantAt = savedChat.at(-1)?.ts ?? 0;
  let lastChatId = savedChat.at(-1)?.id ?? null;
  let lastMessageKind = savedChat.at(-1)
    ? (savedChat.at(-1).role === 'assistant' ? 'tts' : 'user')
    : null;

  /**
   * kind 用于区分消息来源：
   * - tts：服务端逐句播报，短时间内可合并为一条
   * - alert / note / user：永远独立成条，不能和播报粘在一起
   */
  function push(role, text, { fresh = false, kind = 'chat' } = {}) {
    const messages = store.get().messages;
    const last = messages[messages.length - 1];
    const canMerge = !fresh
      && kind === 'tts'
      && lastMessageKind === 'tts'
      && role === 'assistant'
      && last?.role === 'assistant'
      && Date.now() - lastAssistantAt < 1500;

    let message;
    if (canMerge) {
      message = { ...last, text: `${last.text}${text}` };
      store.set({ messages: [...messages.slice(0, -1), message] });
      if (lastChatId !== null) db.updateChat(lastChatId, message.text).catch(() => {});
    } else {
      message = { id: ++messageSeq, role, text, ts: Date.now() };
      store.set({ messages: [...messages, message] });
      db.appendChat({ role, text, ts: message.ts, meta: { kind } })
        .then((record) => { lastChatId = record?.id ?? null; })
        .catch(() => {});
    }
    if (role === 'assistant') lastAssistantAt = Date.now();
    lastMessageKind = kind;
  }

  return { push };
}
