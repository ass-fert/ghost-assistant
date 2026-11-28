/**
 * 底部字幕：增量渲染消息节点，只更新变化的文本，
 * 并在用户位于底部时自动滚动。
 */
export function createTranscript({ store, root = document.getElementById('transcript') }) {
  const rendered = new Map();

  function sync() {
    if (!root) return;
    const { messages } = store.get();
    if (messages.length === 0) {
      root.innerHTML = '';
      rendered.clear();
      return;
    }
    const atBottom = root.scrollHeight - root.scrollTop - root.clientHeight < 40;
    for (const message of messages) {
      const existing = rendered.get(message.id);
      if (existing) {
        if (existing.textContent !== message.text) existing.textContent = message.text;
        continue;
      }
      const node = document.createElement('div');
      node.className = `msg ${message.role}`;
      node.textContent = message.text;
      root.appendChild(node);
      rendered.set(message.id, node);
    }
    while (root.children.length > 40) root.firstElementChild.remove();
    if (atBottom) root.scrollTop = root.scrollHeight;
  }

  return { sync };
}
