/**
 * Live2D 虚拟形象（对应 :live2d 模块）。
 * 原型使用 Cubism Web 运行时，把「模型加载 / 动作 / 参数 / 嘴型 / 点击」封装为同一份 API，
 * 后续替换为 Cubism Native 时上层调用不变。
 *
 * 可调参数集中在 `tuning`：待机幅度、嘴型增益、眨眼、维护模式衰减、渲染高度占比。
 */

const DEFAULT_TUNING = Object.freeze({
  idleAmplitude: 1,
  mouthGain: 0.85,
  blink: true,
  maintenanceDamping: 0.35,
  avatarScale: 0.945,
});

function sanitizeTuning(input = {}) {
  const source = input && typeof input === 'object' ? input : {};
  const num = (value, fallback, min, max) => {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? Math.min(max, Math.max(min, numeric)) : fallback;
  };
  return {
    idleAmplitude: num(source.idleAmplitude, DEFAULT_TUNING.idleAmplitude, 0, 3),
    mouthGain: num(source.mouthGain, DEFAULT_TUNING.mouthGain, 0, 3),
    blink: source.blink === undefined ? DEFAULT_TUNING.blink : Boolean(source.blink),
    maintenanceDamping: num(source.maintenanceDamping, DEFAULT_TUNING.maintenanceDamping, 0, 1),
    avatarScale: num(source.avatarScale, DEFAULT_TUNING.avatarScale, 0.3, 1.2),
  };
}

export class Avatar {
  constructor({ modelUrl, onTap, onReady, onError, tuning = {} }) {
    this.modelUrl = modelUrl;
    this.onTap = onTap ?? (() => {});
    this.onReady = onReady ?? (() => {});
    this.onError = onError ?? (() => {});
    this.tuning = { ...DEFAULT_TUNING, ...sanitizeTuning(tuning) };

    this.app = null;
    this.model = null;
    this.core = null;
    this.baseHeight = 1;
    this.time = 0;
    this.pointer = { x: 0, y: 0 };
    this.look = { x: 0, y: 0 };
    this.mouth = 0;
    this.speaking = false;
    this.emotion = 'neutral';
    this.gesture = null;
    // 外部参数覆盖：key -> { value, until }，在有效期内压过待机动画
    this.overrides = new Map();
    this.anchorX = 0.5;
    this.ready = false;
  }

  async init(canvas) {
    if (!window.PIXI?.live2d) throw new Error('Live2D 运行库未加载');
    PIXI.live2d.Live2DModel.registerTicker(PIXI.Ticker);

    this.app = new PIXI.Application({
      view: canvas,
      backgroundAlpha: 0,
      resizeTo: window,
      antialias: true,
      powerPreference: 'high-performance',
    });

    this.model = await PIXI.live2d.Live2DModel.from(this.modelUrl, {
      autoInteract: false,
      autoUpdate: true,
    });

    this.core = this.model.internalModel.coreModel;
    this.baseHeight = this.model.height;
    this.model.anchor.set(0.5, 1);
    this.app.stage.addChild(this.model);
    this.layout();

    window.addEventListener('resize', () => this.layout());
    window.addEventListener('pointermove', (event) => {
      this.pointer.x = (event.clientX / window.innerWidth) * 2 - 1;
      this.pointer.y = (event.clientY / window.innerHeight) * 2 - 1;
    });

    canvas.addEventListener('pointerdown', (event) => {
      const rect = canvas.getBoundingClientRect();
      const x = (event.clientX - rect.left) / rect.width;
      const y = (event.clientY - rect.top) / rect.height;
      this.playMotion('tilt');
      this.onTap({ x: Number(x.toFixed(3)), y: Number(y.toFixed(3)) });
    });

    this.app.ticker.add(() => this.#tick(this.app.ticker.deltaMS / 1000));
    this.ready = true;
    this.onReady();
  }

  layout() {
    if (!this.model) return;
    const w = window.innerWidth;
    const h = window.innerHeight;
    const scale = (h * this.tuning.avatarScale) / this.baseHeight;
    this.model.scale.set(scale);
    this.model.position.set(w * this.anchorX, h + Math.round(h * 0.014));
  }

  /** 切换形象（对应 Live2D 管理器的 switchModel）。 */
  async switchModel(modelUrl) {
    if (!this.app) throw new Error('形象尚未初始化');
    const next = await PIXI.live2d.Live2DModel.from(modelUrl, { autoInteract: false, autoUpdate: true });
    const old = this.model;
    this.model = next;
    this.core = next.internalModel.coreModel;
    this.baseHeight = next.height;
    next.anchor.set(0.5, 1);
    this.app.stage.addChild(next);
    this.layout();
    this.ready = true;
    if (old) {
      this.app.stage.removeChild(old);
      old.destroy({ children: true });
    }
    this.modelUrl = modelUrl;
    return next;
  }

  /** 维护模式：降低动效幅度，减少不必要的渲染负担。 */
  setMaintenance(flag) {
    this.maintenance = Boolean(flag);
  }

  /** 运行时调整渲染参数（开发者选项）；改完立刻按新比例重新布局。 */
  configure(tuning = {}) {
    this.tuning = { ...this.tuning, ...sanitizeTuning({ ...this.tuning, ...tuning }) };
    this.layout();
    return this.tuning;
  }

  setSpeaking(active) {
    this.speaking = active;
    if (!active) this.mouth = 0;
  }

  setEmotion(emotion) {
    this.emotion = emotion || 'neutral';
    const map = { happy: 0.9, worried: -0.7, alert: -0.35, neutral: 0.1 };
    this.#set('ParamMouthForm', map[this.emotion] ?? 0.1);
  }

  playMotion(motionId) {
    const gestures = {
      nod: { duration: 1.0 },
      tilt: { duration: 1.2 },
      shake: { duration: 0.9 },
      wave: { duration: 1.4 },
      surprise: { duration: 0.9 },
      bounce: { duration: 0.8 },
      idle: null,
    };
    const gesture = gestures[motionId];
    if (!gesture) {
      this.gesture = { type: 'nod', t: 0, duration: 1.0 };
      return;
    }
    this.gesture = { type: motionId, t: 0, duration: gesture.duration };
    if (motionId === 'surprise') {
      this.#set('ParamEyeLOpen', 1.35);
      this.#set('ParamEyeROpen', 1.35);
    }
  }

  /** 外部（协议 / 脚本）临时接管某个参数，2.5 秒后交还待机动画。 */
  setParam(key, value) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return;
    this.overrides.set(key, { value: numeric, until: performance.now() + 2500 });
    this.#apply(key, numeric);
  }

  #tick(dt) {
    if (!this.core) return;
    this.time += dt;

    const targetLookX = this.pointer.x * 0.8;
    const targetLookY = this.pointer.y * 0.6;
    this.look.x += (targetLookX - this.look.x) * Math.min(1, dt * 5);
    this.look.y += (targetLookY - this.look.y) * Math.min(1, dt * 5);

    // 复合待机：多条互不同频的正弦叠加 —— 幅度更大，而且任何时刻都在动，不会停在某个姿势上
    const wave = (freq, phase = 0) => Math.sin(this.time * freq + phase);
    let angleX = wave(0.62) * 8.5 + wave(1.37, 1.1) * 3.8 + this.look.x * 15;
    let angleY = wave(0.47, 0.8) * 6 + wave(1.13, 2.3) * 3 - this.look.y * 8;
    let angleZ = wave(0.35, 1.6) * 3.6 + wave(0.91, 0.2) * 2;
    let bodyX = wave(0.52, 0.4) * 4.2 + wave(1.21) * 1.8 + this.look.x * 3;
    let bodyY = wave(0.41, 1.2) * 2.6 + wave(0.97, 0.6) * 1.2;
    let bodyZ = wave(0.31, 2.1) * 2.8 + wave(0.77, 0.9) * 1.5;
    let breath = 0.5 + 0.5 * wave(1.25);
    if (this.maintenance) {
      const damping = this.tuning.maintenanceDamping;
      angleX *= damping;
      angleY *= damping;
      angleZ *= damping;
      bodyX *= damping;
      bodyY *= damping;
      bodyZ *= damping;
      breath = 0.5 + (breath - 0.5) * damping;
    }
    let mouthOpen = 0;

    if (this.speaking) {
      const envelope = 0.5 + 0.5 * Math.sin(this.time * 13.5);
      const jitter = 0.75 + 0.25 * Math.sin(this.time * 31);
      mouthOpen = envelope * jitter * this.tuning.mouthGain;
    }
    this.mouth += (mouthOpen - this.mouth) * Math.min(1, dt * 22);

    if (this.gesture) {
      const g = this.gesture;
      g.t += dt;
      const p = Math.min(1, g.t / g.duration);
      const damp = 1 - p;
      const wave = Math.sin(p * Math.PI * 2);
      switch (g.type) {
        case 'nod': angleY += wave * 7 * damp; break;
        case 'tilt': angleZ += Math.sin(p * Math.PI) * 9 * damp; break;
        case 'shake': angleX += Math.sin(p * Math.PI * 3) * 6 * damp; break;
        case 'wave': bodyZ += Math.sin(p * Math.PI * 2) * 5 * damp; break;
        case 'surprise': angleY -= Math.sin(p * Math.PI) * 6 * damp; break;
        case 'bounce': angleY -= Math.abs(Math.sin(p * Math.PI * 2)) * 5 * damp; break;
        default: break;
      }
      if (g.type === 'surprise') {
        const open = 1 + Math.sin(Math.min(1, p) * Math.PI) * 0.35;
        this.#set('ParamEyeLOpen', open);
        this.#set('ParamEyeROpen', open);
      }
      if (p >= 1) this.gesture = null;
    }

    const amplitude = this.tuning.idleAmplitude;
    this.#set('ParamAngleX', angleX * amplitude);
    this.#set('ParamAngleY', angleY * amplitude);
    this.#set('ParamAngleZ', angleZ * amplitude);
    this.#set('ParamBodyAngleX', bodyX * amplitude);
    this.#set('ParamBodyAngleY', bodyY * amplitude);
    this.#set('ParamBodyAngleZ', bodyZ * amplitude);
    this.#set('ParamMouthOpenY', this.mouth);
    this.#set('ParamBreath', breath);

    // 眨眼：模型自带的 EyeBlink 组不可用时，用一条缓慢的眨眼曲线兜底
    if (this.tuning.blink && this.#has('ParamEyeLOpen')) {
      const cycle = this.time % 4.6;
      let open = 1;
      if (cycle > 4.3) {
        const p = (cycle - 4.3) / 0.3;
        open = Math.abs(p * 2 - 1);
      }
      this.#set('ParamEyeLOpen', open);
      this.#set('ParamEyeROpen', open);
    }
  }

  #has(id) {
    return this.model?.internalModel?.coreModel?.getParameterIndex?.(id) >= 0;
  }

  /** 待机动画写参数：外部覆盖还没过期时让位，过期后自动收回控制权。 */
  #set(id, value) {
    const override = this.overrides.get(id);
    if (override) {
      if (override.until > performance.now()) return;
      this.overrides.delete(id);
    }
    this.#apply(id, value);
  }

  #apply(id, value) {
    if (!this.core) return;
    try {
      this.core.setParameterValueById(id, value);
    } catch {
      /* 参数不存在时忽略 */
    }
  }
}
