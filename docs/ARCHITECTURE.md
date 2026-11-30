# 架构说明

本仓库按「平台层 / 应用层 / 领域层 / 视图层」拆分，Web、服务端、Android 各自独立，
同层模块只做一件事，跨层依赖通过显式参数或工厂注入。

## 1. 分层与依赖方向

```
┌──────────────────────────── Web（平板 UI，零构建 ESM） ────────────────────────────┐
│  main.js（组合根）                                                                  │
│    ├─ app/*        设置、运行时预设、模型服务配置、常亮、对话/播报、下行、动作、RPC、告警 │
│    ├─ ui/*         首页壳层、面板宿主（ui/panel-host.js）、设备面板、字幕、设置、确认框 │
│    ├─ pages/console/*  控制台壳层 + 7 个标签页（history/alerts/devices/plugins/...） │
│    ├─ core/*       协议、存储、家居、语音、形象、告警、插件、市场、日志、uiSchema 引擎 │
│    ├─ platform/*   浏览器 / Android GhostShell / Windows 桌面壳适配                │
│    └─ shared/*     DOM、服务地址、时间常量与免打扰判定                                │
└────────────────────────────────────────────────────────────────────────────────────┘

┌──────────────────────────── 服务端（Node ESM） ────────────────────────────────────┐
│  start.mjs（CLI：配置、信号、退出码）                                                 │
│    ├─ config.mjs   唯一 process.env 入口：端口/TOKEN/密码/目录/LLM 校验                │
│    ├─ app.mjs      组合根：创建资源、启动失败回滚、统一关闭                            │
│    ├─ kernel/      结构化日志                                                        │
│    ├─ devices/     设备目录、风险判定、名称解析（无内部依赖）                          │
│    ├─ store/       schema / json/sqlite 驱动 / 按领域拆分的 repos / Store 门面        │
│    ├─ agent/       llm 客户端 + 配置掩码、tools、rules、text、intent、skills/（确定性技能 + 指标）
│    ├─ astrbot/     内置 AstrBot 运行时：settings / vendor / installer / supervisor / client / runtime
│    ├─ bridge/      createBridge() 实例：设备缓存、连接集合、RPC、单连接会话、pairing（一机一令牌）、touch（触摸台词）
│    ├─ admin/       http 基础件、auth（Basic/Cookie/CSRF/锁定）、routes/* 按资源路由   │
│    ├─ market/      zip、keys、catalog（扫描/签名）、index（HTTP）                     │
│    └─ selftest.mjs 46 项集成测试（自建 store/端口，不经过 start.mjs，含假在线语音服务商）  │
│                                                                                      │
│  vendor/astrbot/   AstrBot 4.29.4 内嵌源码（第三方 AGPL，独立于模块矩阵）             │
└────────────────────────────────────────────────────────────────────────────────────┘

┌──────────────────────────── Android（Java + C++） ─────────────────────────────────┐
│  MainActivity          生命周期 + 视图层级（TextureView + 透明 WebView）              │
│  ShellBridge           GhostShell JS 接口，只做转发                                  │
│  AppPermissions        运行时权限与状态 JSON                                         │
│  KioskController       Device Owner / Lock Task                                      │
│  SystemIntents         系统设置页跳转                                                │
│  AudioVad / AssetServer / ImportedModels / NativeStageRenderer / GhostService        │
│  cpp/                  Cubism Native 接入（JNI、Delegate、Model、View、Manager…）     │
└────────────────────────────────────────────────────────────────────────────────────┘
```

依赖规则：

- `core/` 不访问 DOM（`ui-engine` 除外，它本身就是渲染引擎），不读写 `localStorage`；
- `core/` 之间只依赖 `protocol` / `bus` 等同层模块，不反向依赖 `app` / `ui`；
- `ui/`、`pages/` 只通过构造参数拿依赖，不 import `db` 或 `main`；
- `main.js` 是唯一组合根：创建实例、按顺序装配、启动；
- 服务端领域模块不读 `process.env`、不创建其它领域；配置只来自 `config.mjs`，由 `app.mjs` 注入；
- `startAdmin` 必须收到 `store` 与 `bridge` 实例，不再依赖模块级单例或自行 `openStore`；
- Android `ShellBridge` 不直接操作权限/Kiosk，交给对应控制器。

以上规则由 `node tools/boundary.mjs` 在 CI 中强制检查，而非仅靠文档约定；
矩阵、公共入口与新增模块流程见 [MODULES.md](MODULES.md)。

## 2. Web 关键契约

| 模块 | 职责 | 关键接口 |
| --- | --- | --- |
| `app/settings.js` | 设置默认值、迁移、持久化（值来自 schema） | `loadSettings(platform)` / `persistSettings` |
| `core/settings-schema.js` | 设置的声明式模型：5 个二级页、默认值、范围、归一化 | `normalizeSettings` / `defaultSettings` / `sectionsOfGroup(group)` |
| `app/runtime-presets.js` | 设置 → 运行时参数的唯一解释器（网络/数据/形象/语音/告警） | `timingOf` / `retentionOf` / `avatarTuningOf` / `shouldAutoSpeak` |
| `ui/settings/index.js` | 设置弹层编排：一级 5 行 → 二级页、定时器/订阅清理 | `createSettingsSheet(deps)` |
| `ui/panel-host.js` | 面板宿主：60px 栏 + 352px 列、切换 / 启停 / 空态 / 失败隔离 / 上次面板 | `createPanelHost(deps)` → `init/refresh/selectPanel/setPanelEnabled/update` |
| `ui/panels/index.js` | 自带面板注册表 + 下载面板适配 + 栏 HTML 的公共入口 | `builtinPanels()` / `downloadedPanels()` / `railHtml()` |
| `ui/plugin-actions.js` | 全屏插件页与面板共用的 `device://` 动作与权限判定 | `canPluginAction` / `createPluginActionHandler` |
| `ui/settings/dev-lock.js` | 开发者软锁：纯函数 + 可注入时钟的控制器 | `verifyPin` / `recordFailure` / `cooldownLeft` / `createDevLock` |
| `ui/settings/fields.js` | schema 驱动控件（switch/range/select/text/timerange） | `fieldHtml` / `groupHtml` / `bindFields` |
| `app/llm-config.js` | 平板侧模型服务配置：请求/响应配对、状态缓存 | `createLlmConfig({ client })` → `refresh/save/test/handle` |
| `core/log-buffer.js` | 运行日志环形缓冲、过滤、脱敏诊断包 | `createLogBuffer` / `buildDiagnostics` / `redactValue` |
| `core/ws-url.js` | 地址与令牌拆分/组装/掩码 | `buildWsUrl` / `splitWsUrl` / `maskToken` |
| `app/chat-log.js` | 消息合并与落库 | `createChatLog({ store, db, savedChat }).push` |
| `app/speech.js` | 逐句播报队列、VAD 暂停/恢复 | `createSpeechQueue({ store, avatar, voice, platform })` |
| `app/downlink.js` | WS 下行事件分发 | `createDownlinkHandler(deps).handle(message)` |
| `app/actions.js` | 用户动作 + 设置写入/运行时接线 | `createActions(deps)` → submitText/toggleMic/setModel/importModel/updateSettings |
| `app/admin-rpc.js` | 后台 RPC 方法表 | `createAdminRpc(deps).handle(message)` |
| `platform/index.js` | 平台适配（浏览器 / Android / 桌面壳） | `createPlatform(shell)` → 统一能力接口；桌面壳的 `builtinServer` 指向本机注入地址 |
| `ui/index.js` | 首页壳层 | `createUI({ store, home, actions, toast, dialog, platform })` |
| `pages/console/index.js` | 控制台路由 | `createConsole(ctx)`，标签页签名 `(ctx, body, nav)` |
| `core/ui-engine.js` | uiSchema 渲染 | `renderUiPage(schema, ctx)` |

控制台标签页契约：

```js
export async function renderXxx(ctx, body, nav) {
  // ctx: { db, home, plugins, market, alerts, ui, actions, panels }
  // body: #console-body
  // nav: { switchTab(tab), onCleanup(fn) }
  return null; // 或 cleanup 函数
}
```

面板契约（`ui/panels/` 与 `ui/panel-host.js`）：

```js
{ id, title, icon, order, source: 'builtin' | 'downloaded',
  async mount(ctx) -> { el, update?, destroy? },   // ctx: { store, home, actions, toast, can }
  badge?(ctx) -> number }

// 宿主：栏 + 列、启停、空态、单面板失败隔离、上次面板持久化（db config）
// builtin 不可卸载、不进信任链；downloaded 由 ui_page + ui.panel + ui:panel 适配
```

## 3. 服务端关键契约

| 模块 | 职责 | 关键接口 |
| --- | --- | --- |
| `bridge/index.js` | WS 桥实例（主令牌 + 一机一令牌） | `createBridge({ port, token, store, agent })` → `start/close/sendRpc/getRuntimeInfo`；`createPairingCode/revokePairedDevice` |
| `store/index.js` | 数据层入口 | `openStore({ dataDir, engine })` → `Store` 门面 |
| `store/repos/*` | 各表读写 | 纯函数 `(store, ...args)` |
| `admin/index.js` | 后台装配 | `startAdmin({ port, store, password, bridge })` |
| `admin/routes/*` | 按资源路由 | `(ctx, req, res, url, path) => boolean` |
| `agent/index.js` | Agent 运行时 + 模型服务配置（密钥只回尾号） | `new Agent({ store, llm, astrbot })` → `handleUtterance/handleAlert/llmStatus/configureLlm/testLlm` |
| `astrbot/index.mjs` | AstrBot 内置运行时 | `createAstrBotRuntime({ store, defaults, dataDir })` → `start/stop/install/status/chat/updateSettings` |
| `market/index.js` | 市场服务 | `startMarket({ port, store })` |
| `desktop.mjs` | 桌面入口（Windows 安装包）：单进程起界面 + WS/后台/市场 | `startDesktop({ env })` → `{ config, app, staticServer, url, wsUrl, close }`；`buildBootstrapScript/injectBootstrap` 只用于向页面注入「内置服务」连接（本机地址 + 令牌） |

`Store` 门面保留原有方法名（`getConfig` / `addChat` / `listDevices`…），内部委派给
`store/repos/*`，因此测试与旧调用无需改动。

## 4. 验证方式

| 命令 | 覆盖 |
| --- | --- |
| `npm run boundary` | 分层矩阵、公共入口、循环依赖、未声明依赖、兼容壳 |
| `npm run lint` | `no-undef` / `no-unused-vars`（零预设，CI 必跑） |
| `npm run test:unit` | 告警 DSL、ZIP、协议、平台、模型目录、插件验签与运行时、静态服务（含桌面注入钩子）、设置模型/预设、开发者锁、日志脱敏、模型服务配置、面板契约与权限、配置、AstrBot、桌面入口、Python 桥、触摸、技能、配对（241 项） |
| `npm run test:integration` | store 双后端、bridge、admin 鉴权/CSRF/RPC、market、agent、模型服务通道（47 项） |
| `npm test` | 以上四项，CI 必跑 |
| `node tools/e2e.mjs` | 启动 → 连接 → 对话 → 告警 → 插件安装 → 控制台历史 → 刷新恢复 |
| `node tools/smoke.mjs` | 首页/设置/7 个控制台标签/插件 ui_page/ui-engine 全节点/确认框 |

前置：`npm run web` 与 `npm start` 已启动（e2e/smoke 需要；浏览器路径可用 `BROWSER_PATH` 指定，默认探测本机 Edge，不属于 CI）。

## 5. 设计取舍

- **零构建**：Web 直接用 ESM，模块图就是文件图，便于阅读与热改；代价是没有 tree-shaking 与压缩。
- **Store 门面而非全面改造调用方**：60+ 个数据方法按领域拆到 repos，但保留门面方法名，
  避免一次性改动 admin/bridge/agent/selftest 的大量调用点。
- **bridge 实例化**：设备缓存、连接集合、RPC 等待表都挂在实例上，可以并行起多个桥；
  兼容壳 `bridge.mjs` 已删除，`createBridge()` 是唯一构造入口。
- **Android 桥拆分**：`ShellBridge` 只做 JS ↔ 原生转发，权限/Kiosk/系统设置各自独立，
  方便后续替换为 Compose 或其它宿主。
- **规则可执行**：模块边界交给 `tools/boundary.mjs`，而不是只写在文档里；代价是新增模块需要登记矩阵。
- **组合根集中**：`config.mjs` + `app.mjs` 收口环境与生命周期；代价是领域函数签名变长，
  测试必须显式注入依赖（这正是 selftest 能并行起多套服务的原因）。
- **插件签名硬失败**：坏签名不再降级、`manifest.files` 必填；代价是旧签名包必须重签，
  仓库内示例包已用新流程重新生成。
- **AstrBot 作为可托管子运行时**：源码内嵌在 `vendor/astrbot`，Python 依赖隔离在
  `server/data/astrbot/venv`，Node 侧只通过 `createAstrBotRuntime` 门面管理生命周期与 OpenAPI；
  代价是首次安装依赖较重（数百 MB），因此默认不在启动时自动下载，需要后台安装依赖或
  显式 `ASTRBOT_AUTO_INSTALL=1`。
- **AstrBot 不接管设备工具**：设备/场景意图在 `agent/intent.mjs` 判定后留在本地，保证高风险
  二次确认与设备权限不被旁路；代价是 AstrBot 无法直接控制家居设备，只能做开放对话。
