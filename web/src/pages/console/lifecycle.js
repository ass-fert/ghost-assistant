/**
 * 控制台标签页生命周期：串行化渲染、隔离过期结果、统一清理。
 *
 * 单独成层的理由：
 *   - 渲染是异步的（要读 IndexedDB），快速连点标签时，旧渲染可能在新标签之后完成；
 *   - 每个标签可能有定时器 / 订阅（插件 ui_page、日志面板），切换或关闭时必须回收；
 *   - 「谁还在前台」只在这里判断一次，页面模块只关心自己的 DOM 与清理函数。
 */

function safeCall(fn) {
  try {
    fn();
  } catch (error) {
    // 清理失败不应阻塞切换，但必须留下痕迹，避免定时器悄悄泄漏
    console.warn('[console] 标签清理失败', error);
  }
}

function chain(previous, next) {
  if (!previous) return next;
  return () => {
    safeCall(previous);
    safeCall(next);
  };
}

/**
 * @returns {{
 *   run: (task: (helpers: {onCleanup: (fn: Function) => void, isCurrent: () => boolean}) => Promise<Function|void>) => Promise<{stale: boolean, error?: Error}>,
 *   cancel: () => void,
 * }}
 */
export function createTabLifecycle() {
  let token = 0;
  let cleanup = null;

  function dispose() {
    const fn = cleanup;
    cleanup = null;
    if (fn) safeCall(fn);
  }

  return {
    /**
     * 运行一次标签渲染。无论渲染成功、失败还是被新渲染取代，都会得到确定结果：
     *   - stale=true：本次结果已过期，调用方不得再写 DOM；
     *   - error：渲染抛出的异常（已同时清理该标签的清理函数）。
     */
    async run(task) {
      const my = ++token;
      dispose();
      const isCurrent = () => my === token;
      const onCleanup = (fn) => {
        if (typeof fn !== 'function') return;
        if (!isCurrent()) {
          // 过期渲染在完成前注册的清理：立即执行，避免定时器跟着泄漏
          safeCall(fn);
          return;
        }
        cleanup = chain(cleanup, fn);
      };

      let result;
      try {
        result = await task({ onCleanup, isCurrent });
      } catch (error) {
        if (isCurrent()) dispose();
        return { stale: !isCurrent(), error };
      }

      if (!isCurrent()) {
        if (typeof result === 'function') safeCall(result);
        return { stale: true };
      }
      if (typeof result === 'function') onCleanup(result);
      return { stale: false };
    },

    /** 关闭 / 离开控制台：让所有在途渲染过期，并回收当前标签。 */
    cancel() {
      token += 1;
      dispose();
    },
  };
}
