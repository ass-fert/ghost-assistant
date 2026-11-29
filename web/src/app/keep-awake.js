/**
 * 屏幕常亮：优先使用 Screen Wake Lock API；不支持时静默降级。
 *
 * Android 外壳本来就常亮，WebView 里如果支持 wakeLock 则同样受设置控制；
 * 页面切到后台时浏览器会自动释放锁，回到前台后这里负责重新申请。
 */
export function createKeepAwake({ wakeLock = globalThis.navigator?.wakeLock ?? null, doc = globalThis.document ?? null } = {}) {
  let sentinel = null;
  let wanted = false;

  async function request() {
    if (!wanted || sentinel || !wakeLock?.request) return false;
    try {
      sentinel = await wakeLock.request('screen');
      sentinel?.addEventListener?.('release', () => {
        sentinel = null;
      });
      return true;
    } catch {
      // 权限被拒或处于省电模式：保持关闭，不打扰用户
      sentinel = null;
      return false;
    }
  }

  function release() {
    wanted = false;
    try {
      sentinel?.release?.();
    } catch {
      /* 已释放 */
    }
    sentinel = null;
  }

  if (doc?.addEventListener) {
    doc.addEventListener('visibilitychange', () => {
      if (doc.visibilityState === 'visible') void request();
    });
  }

  return {
    configure(enabled) {
      if (enabled) {
        wanted = true;
        void request();
      } else {
        release();
      }
      return wanted;
    },
    reacquire() {
      return request();
    },
    get supported() {
      return Boolean(wakeLock?.request);
    },
    get enabled() {
      return wanted;
    },
    get active() {
      return Boolean(sentinel);
    },
  };
}
