/**
 * ESLint 平铺配置（零预设，规则少而硬）。
 *
 * 目标只有一个：让 `no-undef` / `no-unused-vars` 这类「运行期才暴露」的问题在 CI 里暴露。
 * 分层边界由 `npm run boundary` 负责，格式化交给编辑器，这里不做风格检查。
 */
const SHARED = {
  console: 'readonly',
  URL: 'readonly',
  URLSearchParams: 'readonly',
  TextEncoder: 'readonly',
  TextDecoder: 'readonly',
  fetch: 'readonly',
  Response: 'readonly',
  Request: 'readonly',
  Headers: 'readonly',
  AbortController: 'readonly',
  AbortSignal: 'readonly',
  crypto: 'readonly',
  atob: 'readonly',
  btoa: 'readonly',
  performance: 'readonly',
  structuredClone: 'readonly',
  setTimeout: 'readonly',
  clearTimeout: 'readonly',
  setInterval: 'readonly',
  clearInterval: 'readonly',
  queueMicrotask: 'readonly',
};

const BROWSER = {
  ...SHARED,
  window: 'readonly',
  document: 'readonly',
  navigator: 'readonly',
  location: 'readonly',
  localStorage: 'readonly',
  sessionStorage: 'readonly',
  requestAnimationFrame: 'readonly',
  cancelAnimationFrame: 'readonly',
  getComputedStyle: 'readonly',
  matchMedia: 'readonly',
  Blob: 'readonly',
  File: 'readonly',
  FileReader: 'readonly',
  Worker: 'readonly',
  WebSocket: 'readonly',
  DecompressionStream: 'readonly',
  CompressionStream: 'readonly',
  indexedDB: 'readonly',
  IDBKeyRange: 'readonly',
  CustomEvent: 'readonly',
  Event: 'readonly',
  EventTarget: 'readonly',
  HTMLElement: 'readonly',
  Image: 'readonly',
  Audio: 'readonly',
  Text: 'readonly',
  SpeechSynthesisUtterance: 'readonly',
  speechSynthesis: 'readonly',
  SpeechRecognition: 'readonly',
  webkitSpeechRecognition: 'readonly',
  alert: 'readonly',
  confirm: 'readonly',
  prompt: 'readonly',
  caches: 'readonly',
  PIXI: 'readonly',
  Live2DCubismCore: 'readonly',
};

const NODE = {
  ...SHARED,
  process: 'readonly',
  Buffer: 'readonly',
  global: 'readonly',
  __dirname: 'readonly',
  __filename: 'readonly',
  WebSocket: 'readonly',
};

export default [
  {
    ignores: [
      'node_modules/**',
      'server/data/**',
      'server/node_modules/**',
      'vendor/**',
      'dist/**',
      'web/vendor/**',
      'tools/wasm/node_modules/**',
      'android/**',
    ],
  },
  {
    files: ['**/*.{js,mjs}'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: SHARED,
    },
    rules: {
      'no-undef': 'error',
      'no-unused-vars': ['error', {
        args: 'after-used',
        argsIgnorePattern: '^_',
        varsIgnorePattern: '^_',
        caughtErrors: 'none',
      }],
      'no-unreachable': 'error',
      'no-dupe-keys': 'error',
      'no-constant-binary-expression': 'error',
      'no-self-compare': 'error',
    },
  },
  {
    files: ['web/src/**/*.js'],
    languageOptions: { globals: BROWSER },
  },
  {
    files: ['server/**/*.mjs', 'tools/**/*.mjs'],
    languageOptions: { globals: NODE },
  },
  {
    // 设置面板结构测试自带最小 DOM 桩，需要浏览器全局
    files: ['tools/settings-ui.test.mjs'],
    languageOptions: { globals: BROWSER },
  },
];
