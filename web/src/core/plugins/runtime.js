/**
 * WASM 插件执行沙盒（对应指南第十七/十八步骤）。
 *
 * ABI（简化版，和规范 7.3 对齐的实用子集）：
 *   - 导出 memory、alloc(len)->ptr、dealloc(ptr,len)（dealloc 可为空实现）
 *   - 可选导出 plugin_init()->i32（0 成功）
 *   - 可选导出 plugin_on_tool_call(namePtr,nameLen,argsPtr,argsLen)->i32
 *     返回指向 UTF-8 JSON 结果的指针（以 \0 结尾）；返回 0 表示无结果/失败
 *   - 导入 env.host_log(ptr,len)、env.host_call(opPtr,opLen,argPtr,argLen)->i32（预留）
 *
 * 沙盒策略：独立 Worker 执行、500ms 超时直接终止、内存上限 16MB、崩溃计数由 manager 持久化。
 * 线性内存之外的宿主能力全部经权限控制器，插件无法直接触达 DOM / 网络。
 */
const WORKER_SOURCE = `
let instance = null;
let memory = null;
let api = null;
const decoder = new TextDecoder();
const encoder = new TextEncoder();

function readCString(ptr) {
  if (!ptr || !memory) return '';
  const bytes = new Uint8Array(memory.buffer);
  let end = ptr;
  const limit = Math.min(bytes.length, ptr + 65536);
  while (end < limit && bytes[end] !== 0) end += 1;
  return decoder.decode(bytes.subarray(ptr, end));
}

self.onmessage = async (event) => {
  const msg = event.data;
  if (msg.type === 'init') {
    try {
      const result = await WebAssembly.instantiate(msg.wasm, {
        env: {
          host_log: (ptr, len) => {
            const bytes = new Uint8Array(memory ? memory.buffer : new ArrayBuffer(0), ptr, len);
            self.postMessage({ type: 'host-log', text: decoder.decode(bytes) });
          },
          host_call: () => 0,
        },
        wasi_snapshot_preview1: {
          fd_write: () => 0,
          proc_exit: () => { throw new Error('plugin exit'); },
        },
      });
      instance = result.instance;
      api = instance.exports;
      memory = api.memory;
      if (!memory) throw new Error('插件未导出 memory');
      if (memory.buffer.byteLength > 16 * 1024 * 1024) throw new Error('插件内存超过 16MB 限制');
      if (typeof api.alloc !== 'function') throw new Error('插件未导出 alloc');
      if (typeof api.plugin_init === 'function') {
        const code = api.plugin_init();
        if (code !== 0) throw new Error('plugin_init 返回 ' + code);
      }
      self.postMessage({ type: 'ready', exports: Object.keys(api) });
    } catch (error) {
      self.postMessage({ type: 'error', message: error.message });
    }
    return;
  }

  if (msg.type === 'call') {
    try {
      if (!api) throw new Error('插件未初始化');
      const fn = api.plugin_on_tool_call;
      if (typeof fn !== 'function') throw new Error('插件未实现 plugin_on_tool_call');
      const nameBytes = encoder.encode(msg.name);
      const argBytes = encoder.encode(JSON.stringify(msg.args ?? {}));
      const namePtr = api.alloc(nameBytes.length + 1);
      const argPtr = api.alloc(argBytes.length + 1);
      const view = new Uint8Array(memory.buffer);
      view.set(nameBytes, namePtr);
      view[namePtr + nameBytes.length] = 0;
      view.set(argBytes, argPtr);
      view[argPtr + argBytes.length] = 0;
      const resultPtr = fn(namePtr, nameBytes.length, argPtr, argBytes.length);
      if (typeof api.dealloc === 'function') {
        api.dealloc(namePtr, nameBytes.length + 1);
        api.dealloc(argPtr, argBytes.length + 1);
      }
      const text = readCString(resultPtr);
      let value = text;
      try { value = text ? JSON.parse(text) : null; } catch { /* 保持字符串 */ }
      self.postMessage({ type: 'result', id: msg.id, value });
    } catch (error) {
      self.postMessage({ type: 'result', id: msg.id, error: error.message });
    }
  }
};
`;

export class WasmSandbox {
  constructor({ pluginId, timeoutMs = 500, onLog } = {}) {
    this.pluginId = pluginId;
    this.timeoutMs = timeoutMs;
    this.onLog = onLog ?? (() => {});
    this.worker = null;
    this.ready = false;
    this.pending = new Map();
    this.sequence = 0;
    this.url = null;
  }

  async init(wasmBytes) {
    const blob = new Blob([WORKER_SOURCE], { type: 'text/javascript' });
    this.url = URL.createObjectURL(blob);
    this.worker = new Worker(this.url, { name: `plugin-${this.pluginId}` });
    this.worker.onmessage = (event) => {
      const msg = event.data;
      if (msg.type === 'ready') {
        this.ready = true;
        this.resolveReady?.();
      } else if (msg.type === 'error') {
        this.rejectReady?.(new Error(msg.message));
      } else if (msg.type === 'host-log') {
        this.onLog(msg.text);
      } else if (msg.type === 'result') {
        const pending = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (!pending) return;
        if (msg.error) pending.reject(new Error(msg.error));
        else pending.resolve(msg.value);
      }
    };
    this.worker.onerror = (event) => this.rejectReady?.(new Error(event.message || '插件 Worker 崩溃'));

    const ready = new Promise((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    this.worker.postMessage({ type: 'init', wasm: wasmBytes });
    await Promise.race([
      ready,
      new Promise((_, reject) => setTimeout(() => reject(new Error('插件初始化超时')), 2000)),
    ]);
  }

  callTool(name, args) {
    if (!this.worker || !this.ready) return Promise.reject(new Error('插件未就绪'));
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.worker?.terminate();
        this.ready = false;
        reject(new Error('插件调用超时（500ms）'));
      }, this.timeoutMs);
      this.pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
      this.worker.postMessage({ type: 'call', id, name, args });
    });
  }

  dispose() {
    this.worker?.terminate();
    this.worker = null;
    this.ready = false;
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = null;
    for (const pending of this.pending.values()) pending.reject(new Error('插件已卸载'));
    this.pending.clear();
  }
}
