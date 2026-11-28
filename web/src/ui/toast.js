import { escapeHtml } from '../shared/dom.js';

/** 轻量 toast：统一从 #toasts 容器出栈，样式与移除动画沿用 styles.css。 */
export function createToast({ root = document.getElementById('toasts') } = {}) {
  function toast(message, type = 'info', duration = 3200) {
    if (!root) return;
    const node = document.createElement('div');
    node.className = `toast ${type}`;
    node.innerHTML = `<span class="toast-dot"></span><span>${escapeHtml(message)}</span>`;
    root.appendChild(node);
    setTimeout(() => {
      node.classList.add('leaving');
      setTimeout(() => node.remove(), 260);
    }, duration);
  }

  return toast;
}
