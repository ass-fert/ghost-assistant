/**
 * 共享 DOM 小工具：只做元素创建/查询/转义/时间格式化，
 * 不感知任何业务状态。所有视图模块统一从这里取，避免每个文件各写一套。
 */

export const $ = (selector, root = document) => root.querySelector(selector);

export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

/**
 * 创建元素。
 * - class / text / html 走专用分支；
 * - onXxx 注册事件；
 * - 其余按 attribute 写入（input 的 value、option 的 selected 都能工作）。
 */
export function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'html') node.innerHTML = value;
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return node;
}

const HTML_ESCAPES = {
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
};

export const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => HTML_ESCAPES[char]);

const pad2 = (value) => String(value).padStart(2, '0');

/** 控制台/日志里的短时间格式：MM-DD HH:mm。 */
export const fmtTime = (ts) => {
  const date = new Date(ts);
  return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
};

/** 顶栏时钟：HH:mm。 */
export const fmtClock = (ts = Date.now()) => {
  const date = new Date(ts);
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
};
