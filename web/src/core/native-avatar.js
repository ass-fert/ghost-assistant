/**
 * 原生 Cubism 渲染桥（Android 外壳内使用）。
 * 与 Web 版 Avatar 保持同一组方法，main.js 可以无感切换。
 * 只依赖 platform 接口，不直接触碰 window.GhostShell。
 */
export class NativeAvatar {
  constructor(platform) {
    if (!platform) throw new Error('NativeAvatar 需要 platform 适配层');
    this.platform = platform;
    this.ready = true;
    this.maintenance = false;
    this.native = true;
    this.timers = [];
  }

  async init() {
    return this;
  }

  layout() {}

  async switchModel(directory) {
    /* 原生模型切换由外壳负责 */
    if (directory) this.platform.setModel(directory);
  }

  setModel(directory) {
    this.platform.setModel(directory);
  }

  setSpeaking(active) {
    this.platform.setSpeaking(Boolean(active));
  }

  setEmotion(emotion) {
    this.platform.setEmotion(emotion ?? 'neutral');
  }

  setParam(key, value) {
    this.platform.setParam(key, Number(value) || 0);
  }

  setMaintenance(flag) {
    this.maintenance = Boolean(flag);
  }

  /**
   * 原生渲染的幅度/嘴型由 Cubism 侧控制，这里只记录参数，
   * 保持与 Web 版 Avatar 相同的方法签名，组合根无需分支。
   */
  configure(tuning = {}) {
    this.tuning = { ...(this.tuning ?? {}), ...(tuning ?? {}) };
    return this.tuning;
  }

  playMotion(motionId) {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers = [];
    const set = (key, value, delay) => {
      this.timers.push(setTimeout(() => this.setParam(key, value), delay));
    };
    switch (motionId) {
      case 'nod':
        set('ParamAngleY', -7, 0); set('ParamAngleY', 5, 260); set('ParamAngleY', 0, 560);
        break;
      case 'tilt':
        set('ParamAngleZ', 9, 0); set('ParamAngleZ', 0, 700);
        break;
      case 'shake':
        set('ParamAngleX', -8, 0); set('ParamAngleX', 8, 180); set('ParamAngleX', 0, 420);
        break;
      case 'surprise':
        set('ParamAngleY', -6, 0); set('ParamAngleY', 0, 500);
        break;
      default:
        break;
    }
  }

  tap(x, y) {
    this.platform.tap(x, y);
  }
}
