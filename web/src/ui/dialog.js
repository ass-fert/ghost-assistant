/**
 * 二次确认对话框（高风险设备操作、清空数据等）。
 * request() 返回 Promise<boolean>；同一时刻只允许一个确认框。
 */
const els = () => ({
  root: document.getElementById('confirm'),
  backdrop: document.getElementById('dialog-backdrop'),
  title: document.getElementById('confirm-title'),
  text: document.getElementById('confirm-text'),
  ok: document.getElementById('confirm-ok'),
  cancel: document.getElementById('confirm-cancel'),
});

export function createConfirmDialog() {
  const ui = els();
  let resolve = null;
  let open = false;

  function settle(value) {
    if (!open) return;
    open = false;
    ui.root.classList.remove('open');
    ui.backdrop.classList.remove('open');
    const done = resolve;
    resolve = null;
    setTimeout(() => {
      ui.root.hidden = true;
      ui.backdrop.hidden = true;
    }, 260);
    done?.(value);
  }

  function request({ title, text, okLabel = '确认' }) {
    if (!ui.root || !ui.backdrop) return Promise.resolve(false);
    if (open) return Promise.resolve(false);
    open = true;
    ui.title.textContent = title;
    ui.text.textContent = text;
    ui.ok.textContent = okLabel;
    ui.root.hidden = false;
    ui.backdrop.hidden = false;
    requestAnimationFrame(() => {
      ui.root.classList.add('open');
      ui.backdrop.classList.add('open');
    });
    return new Promise((done) => {
      resolve = done;
      ui.ok.focus({ preventScroll: true });
    });
  }

  ui.ok?.addEventListener('click', () => settle(true));
  ui.cancel?.addEventListener('click', () => settle(false));
  ui.backdrop?.addEventListener('click', () => settle(false));

  return {
    request,
    settle,
    get open() {
      return open;
    },
  };
}
