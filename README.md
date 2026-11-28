# 幽灵 · AI 管家（产品化开发线 v0.4 · Android 0.3.3）

依据《Live2D AI 管家平板端 · 模块化开发步骤指南》与《API 规范》实现。
v0.4 进入产品化改造，重点不在加功能，而在把「能演示」变成「能交付」：

- **模块边界可执行**：分层矩阵、公共入口、循环依赖由 `npm run boundary` 检查，CI 必跑；
- **服务端有组合根**：`config.mjs` 收口环境变量，`app.mjs` 负责创建/回滚/关闭资源，领域模块不再各自建 store；
- **安全默认值收口**：生产模式拒绝演示 TOKEN/密码；插件验签失败硬拒绝；已签名插件必须覆盖包内全部文件；
- **工程基线**：根 `package.json` + 锁文件 + GitHub Actions，单元/安全/集成测试一条命令跑完。

Android 端沿用 v0.3.3 的 **Cubism Native SDK（C++ / OpenGL ES）** 渲染：TextureView 渲染角色，WebView 透明叠加 UI，嘴型/情绪/点击通过 JNI 桥接。

> 模块规则见 [docs/MODULES.md](docs/MODULES.md)；分层说明见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)；
> 信任边界与部署缺口见 [docs/SECURITY.md](docs/SECURITY.md)。

![首页](docs/screenshots/01-home.png)

| 对话与设备控制 | 高风险二次确认 |
| --- | --- |
| ![对话](docs/screenshots/02-chat.png) | ![确认](docs/screenshots/03-confirm.png) |

| 控制台 · 插件 | 控制台 · 历史 |
| --- | --- |
| ![插件](docs/screenshots/09-plugins.png) | ![历史](docs/screenshots/08-history.png) |

| 控制台 · 告警 | 控制台 · 市场 |
| --- | --- |
| ![告警](docs/screenshots/10-alerts.png) | ![市场](docs/screenshots/11-market.png) |

| 平板上的控制台 | 局域网后台 |
| --- | --- |
| ![Android 控制台](docs/screenshots/07-console-android.png) | ![后台](docs/screenshots/12-admin.png) |

原生 Cubism 渲染（TextureView + 透明 WebView，内置「缘」）：

![原生渲染](docs/screenshots/13-native.png)

---

## 1. 快速开始

环境：Node.js **22.5+**（推荐 24；低于 22.5 时 `node:sqlite` 不可用，会自动退化为 JSON 存储）。

```bash
npm install          # 安装 ws 与模块边界检查工具
npm start            # 服务端：WS 8899 / 后台 8090 / 市场 8091
npm run web          # 另开终端：界面 http://localhost:8099
```

Windows 也可以双击 `start.bat`（会先检查依赖是否已安装）。

开发模式默认 `TOKEN=ghost-demo`、后台密码 `ghost-admin`，启动时会打印安全告警。**接入局域网前**至少改成：

```bash
# Linux / macOS / Git Bash
GHOST_ENV=production \
TOKEN="$(openssl rand -hex 24)" \
ADMIN_PASSWORD="至少 12 位的强密码" \
npm start
```

```bat
:: Windows PowerShell
$env:GHOST_ENV="production"; $env:TOKEN="<随机 48 位>"; $env:ADMIN_PASSWORD="<强密码>"; npm start
```

生产模式会拒绝演示默认值、过短的 TOKEN 与密码，启动直接失败，避免「以为改了其实没改」。

- 平板界面：`http://localhost:8099`，建议 1280×800 横屏或全屏。
- 局域网后台：`http://localhost:8090/admin`。
- 插件市场：`http://localhost:8091/market/list`。
- 健康检查：`http://localhost:8090/health`。

平板与电脑同一局域网时，在「设置 → 连接」把 WebSocket 改成
`ws://<电脑IP>:8899/ws?token=<启动时打印的 TOKEN>`。

### Android 安装包

```bash
# 构建产物路径（仓库不再跟踪二进制，需先执行 assembleRelease）
dist/ghost-assistant-0.3.3-release.apk    # 约 14.8 MB，含 Cubism Native 与缘模型
adb install -r dist/ghost-assistant-0.3.3-release.apk
```

模拟器联调（已验证）：

```bash
adb shell wm size 800x1280
adb shell wm density 160
adb shell settings put system accelerometer_rotation 0
adb shell settings put system user_rotation 1
adb reverse tcp:8899 tcp:8899
adb install -r dist/ghost-assistant-0.3.3-release.apk
adb shell am start -n com.ghost.assistant/.MainActivity
```

首次进入后在设置里把地址改成 `ws://127.0.0.1:8899/ws?token=<启动时打印的 TOKEN>`（走 adb reverse），真机填电脑局域网地址。

重新构建 APK（需 JDK 17+、SDK 36、NDK 27.2.12479018、CMake 3.22.1）：

```bash
cd android
./gradlew assembleDebug     # 调试包
./gradlew assembleRelease   # 已签名发布包（keystore/ghost-release.jks）
```

发布签名使用仓库内演示 keystore（口令 `ghost-release-demo`，别名 `ghost`），
正式发布请替换为自己的密钥并把口令放到环境变量/CI secret，不要沿用演示密钥。

## 2. 功能地图

| 模块 | 现在能做什么 |
| --- | --- |
| 对话 | 文本/语音输入 → `asr_result` → AstrBot（或内置规则）→ 逐句 `tts_speak` → 字幕 + 嘴型 + 动作 |
| 形象 | 默认「缘」，支持 **ZIP 运行时导入**（原生落盘 + 热重载，贴图自动降到 2048）；程序化待机摆头/呼吸/眨眼 |
| 语音 | Web Speech ASR/TTS；麦克风电平反馈、回声消除/降噪约束、AudioRouter（同一时刻一路占用麦克风） |
| 家居 | 设备开关/滑杆、场景、增删设备、离线校验、capabilities 校验、高风险二次确认、`risk_confirm` 回传 |
| 告警 | DSL 规则（`> < >= <= == != && || ! ()` + `for 120s`）、持续判定、冷却、severity、事件落库与播报 |
| 历史 | IndexedDB 时序点、1h/24h/7d/30d、raw/avg/max/min、SVG 折线/柱状、统计摘要、演示数据 |
| 插件 | ZIP 安装、路径穿越/文件数/50MB 限制、ECDSA P-256 验签、SHA-256 清单、**签名覆盖包内全部文件**、坏签名硬拒绝、official/self_signed/unsigned、权限范围、启停/卸载/权限撤销、崩溃 3 次自动禁用 |
| 插件页面 | uiSchema：text/card/group/switch/slider/button/input/select/colorpicker/table/chart，`state://` / `device://` / `history://`，`visibleWhen`，10Hz 刷新节流 |
| 插件执行 | WASM Worker 沙盒，16MB 内存上限、500ms 超时、`plugin_init` / `plugin_on_tool_call` |
| 市场 | 列表/详情/下载/吊销、官方签名校验、公钥 TOFU 导入、自定义源；市场包仅允许纯 UI 插件 |
| 后台 | Basic + 会话 Cookie + CSRF + Origin 校验、5 次失败锁 5 分钟；设备/插件/告警/记忆/审计/日志/配置/备份 |
| Agent | OpenAI 兼容 LLM、5 个工具、5 轮上限、3s/15s 超时、`role=tool` 续推、记忆注入、`tool_audit`、规则兜底 |
| 数据 | 30 天原始 → 1 年小时聚合、导出/恢复、清空、存储占用 |
| 系统 | 维护模式、开发者模式、前台服务常驻；麦克风/通知/联系人/电话/短信/定位/蓝牙/媒体/悬浮窗/所有文件等权限按需申请；设备所有者时 Kiosk Lock Task |
| 架构 | `npm run boundary` 检查分层矩阵、公共入口、循环依赖、未声明依赖与兼容壳，CI 必跑 |
| 配置 | `server/config.mjs` 是唯一环境变量入口；生产模式拒绝演示 TOKEN/密码 |

## 3. 规范映射

| 规范 | 落点 |
| --- | --- |
| 第二章 设备实体 | `web/src/core/protocol.js`、`core/home.js`（传感器实体也按标准上行） |
| 第三章 事件总线 | `core/bus.js` |
| 第四章 WebSocket | `core/client.js`、`main.js`、`server/bridge/index.mjs` |
| 4.4 风险规则 | `home.js execute()` → 屏幕确认 → `risk_confirm` |
| 第五章 Agent 工具 | `server/agent/index.mjs`（定义/执行/审计/记忆） |
| 第六章 模块 API | `core/{home,voice,avatar}.js`、`core/plugins/index.js` |
| 第七章 WASM ABI | `core/plugins/runtime.js` + `manager.js`（经 `core/plugins/index.js`） |
| 第八章 局域网后台 | `server/admin/index.mjs` + `admin-page.html` |
| 第九章 市场 API | `server/market/index.mjs` + `core/market.js` |
| 第十章 UI Schema | `core/ui-engine.js` |
| 第十一章 安全 | 验签硬失败 + 文件覆盖、权限范围、TLS-only 出站、CSRF、脱敏、高风险确认、生产默认值拒绝 |

逐步骤验收见 [docs/COVERAGE.md](docs/COVERAGE.md)，分层与模块契约见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)，
可执行的边界规则见 [docs/MODULES.md](docs/MODULES.md)。

## 4. 插件格式

```
manifest.json
ui/page.json          # ui_page 类型
plugin.wasm           # service / data_processor / 带工具时
```

```json
{
  "id": "demo.night",
  "name": "夜晚助眠",
  "version": "1.0.0",
  "apiVersion": 1,
  "type": "ui_page",
  "permissions": ["device:control:*", "device:state:*", "storage:read"],
  "entry": { "ui": "ui/page.json", "wasm": "plugin.wasm" },
  "files": {
    "ui/page.json": "sha256(ui/page.json)",
    "plugin.wasm": "sha256(plugin.wasm)"
  },
  "tools": [{ "name": "answer", "description": "示例工具", "parameters": {"type":"object","properties":{}} }],
  "keyId": "demo-official",
  "signature": "base64(ECDSA P-256 / SHA-256)"
}
```

- 签名对象是去掉 `signature` 后的规范化 JSON；市场包则签名 manifest 原始字节（后台自动转换 DER→P1363）。
- **已签名插件必须用 `files` 覆盖包内全部文件**（manifest 自身除外）。签名无效直接拒绝，不会降级成 `self_signed`。
- 信任等级：`official`（内置/市场公钥）、`self_signed`（用户导入公钥）、`unsigned`（仅开发者模式）。
- 自签名/未签名插件不得控制高风险设备、不得注册 high 风险工具；未签名不得申请 `network:connect`。
- 市场包只允许纯 UI 插件（`type=ui_page` 且无 `tools`），不作为代码执行通道。
- 示例包：`web/plugins/demo-night.zip`，生成脚本 `tools/wasm/make-sample.mjs`
  （先 `cd tools/wasm && npm install`，再用 wabt 编译 WAT 并签名）。

## 5. 服务端

```
node server/start.mjs
  ├─ config.mjs        唯一的环境变量入口：端口/TOKEN/密码/数据目录/LLM 校验
  ├─ app.mjs           组合根：创建资源、失败回滚、统一关闭
  ├─ kernel/           结构化日志
  ├─ devices/          设备目录、风险判定、名称解析
  ├─ store/            SQLite / JSON 双后端 + 按领域拆分的 repos
  ├─ agent/            LLM / tools / rules / text
  ├─ bridge/           WebSocket 桥 8899：协议、风险确认、插件工具转发、管理端 RPC
  ├─ admin/            局域网后台 8090：Basic/Cookie/CSRF/限流，静态页面 /admin
  └─ market/           插件市场 8091：列表/详情/下载/吊销/公钥
```

环境变量（全部由 `server/config.mjs` 读取）：

| 变量 | 说明 |
| --- | --- |
| `GHOST_ENV` | `development` / `test` / `production`；生产模式强制强 TOKEN 与密码 |
| `BRIDGE_PORT` / `ADMIN_PORT` / `MARKET_PORT` | 默认 8899 / 8090 / 8091，不能重复 |
| `TOKEN` | 平板端接入令牌；生产模式至少 16 位且不能是 `ghost-demo` |
| `ADMIN_PASSWORD` | 后台密码；生产模式至少 12 位且不能是 `ghost-admin` |
| `GHOST_DATA_DIR` / `GHOST_MARKET_DIR` | 数据与市场目录，默认 `server/data`、`market` |
| `LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL` | OpenAI 兼容服务；不配则规则兜底 |

LLM 未配置或不可达时走内置意图规则；配置后启用 Function Calling、记忆检索与审计。
服务端数据默认落在 `server/data/ghost.db`（SQLite，`node:sqlite`），Node < 22.5 会自动退化为 JSON；
市场密钥在 `market/keys/`（私钥仅本地，已 gitignore）。

验证（详细分层见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)）：

```bash
npm test                # 边界检查 + 单元/安全测试 + 36 项集成测试
npm run boundary        # 只跑模块边界
npm run test:unit       # 告警 DSL / ZIP / 协议 / 平台 / 插件验签 / 配置
npm run test:integration
node tools/e2e.mjs      # 端到端：连接→对话→告警→插件→历史→刷新恢复
node tools/smoke.mjs    # 界面冒烟：设置、7 个控制台标签、ui-engine 全节点
```

`e2e.mjs` / `smoke.mjs` 需要先启动 `npm run web` 与 `npm start`，且依赖本机 Edge（不属于 CI）。

## 6. 目录

```
web/                       平板界面（零构建 ESM）
  src/main.js              组合根：平台/存储/装配/启动
  src/app/                 settings / chat-log / speech / downlink / actions / admin-rpc /
                           alerts-engine / device-sync / trust-keys / voice-watch
  src/platform/            浏览器与 Android GhostShell 适配
  src/shared/              dom / host / time
  src/ui/                  首页壳层、设备面板、字幕、设置弹层、确认框、toast、插件示例
  src/pages/console/       控制台壳层 + 7 个标签页
  src/core/                protocol / bus / client / db（驱动拆分）/ home / alerts（parser+engine）/
                           voice / avatar / native-avatar / models / model-import / market /
                           ui-engine（format/address/table/chart）
  src/core/plugins/        index（公共入口）/ zip / verify / permissions / runtime / manager
  src/core/db/             index / schema / idb-driver / fallback-driver
  src/core/alerts/         parser / engine
server/                    进程入口 + 组合根 + 领域
  start.mjs                CLI（配置、信号、退出码）
  config.mjs               唯一 process.env 入口与校验
  app.mjs                  组合根（创建/回滚/关闭资源）
  kernel/                  结构化日志
  devices/                 设备目录、风险判定、名称解析
  store/                   schema / helpers / security / json-store / sqlite / repos / facade
  agent/                   llm / tools / rules / text
  bridge/                  createBridge 实例 + 单连接会话
  admin/                   http / auth / live2d / routes/*
  market/                  zip / keys / catalog / index
android/
  app/src/main/java/       MainActivity / ShellBridge / AppPermissions / KioskController /
                           SystemIntents / AudioVad / AssetServer / ImportedModels /
                           NativeStageRenderer / GhostService
  app/src/main/cpp/        Cubism Native 接入层（JNI、Delegate、Model、View、渲染）
  third_party/cubism/      Cubism SDK 5-r.5（Core / Framework / Common / shaders）
dist/                      APK
docs/                      截图、验收对照、ARCHITECTURE.md、MODULES.md、SECURITY.md
tools/                     boundary / unit.test / security.test / config.test / e2e / smoke /
                           check / 模型预处理 / 示例插件生成
.github/workflows/ci.yml   CI：边界 + 单元/安全 + 集成
```

## 7. 原生 Cubism 渲染层

- Android 活动层：`TextureView`（Cubism Native，OpenGL ES 2 + 自建 EGL）在下，`WebView` 透明 UI 在上；
  Web 侧通过 `?native=1` / `GhostShell.nativeAvatar()` 自动隐藏 Web 版形象，切到 `NativeAvatar` 桥。
- JNI 接口：`nativeSetSpeaking(bool)`、`nativeSetEmotion(int)`、`nativeSetParam(id, value)`、`nativeOnTouches*`。
  说话时由原生侧生成 `ParamMouthOpenY` 包络；情绪映射 `ParamMouthForm`；点击/悬停走 TouchManager。
- 构建依赖（本机已验证）：**NDK 27.2.12479018**、**CMake 3.22.1**；SDK 源码位于 `android/third_party/cubism`。
- 渲染载体用 **TextureView + 自建 EGL**，而不是 `GLSurfaceView`：后者在 MuMu 等模拟器上会被窗口层挡住，
  出现“UI 正常但人物不显示”；TextureView 与 WebView 在同一视图层级合成，跨设备稳定。
- 多模型：`web/live2d/<id>/<id>.model3.json`，原生 `ModelDir` 与 Web 共用；`GhostShell.setModel(dir)`
  会让原生销毁旧模型、加载新目录并按当前视口重设渲染尺寸，设置里的“当前形象”即时生效。
  「缘」的 8192 纹理已降到 2048，避免平板 GL 内存溢出。
- 浏览器端仍用 Cubism Web 运行时，两套渲染共享同一套业务/协议/UI 代码。
- 已知取舍：原生层背景是纯色（`#F6F4FB`），Web 的渐变/颗粒与 `backdrop-filter` 无法跨 Surface 合成，
  原生模式下提高了面板不透明度保证可读性。

### 7.1 本地安全上下文（重要）

APK 内不再用 `http://appassets...` 直接加载页面（非安全上下文，`crypto.subtle` / 麦克风会被禁用），
改为应用内 `AssetServer` 绑定 `127.0.0.1` 随机端口提供只读静态资源：

- `http://127.0.0.1:<port>/assets/web/index.html` 被 WebView 视为可信来源；
- 插件 ECDSA 验签、SHA-256、`getUserMedia` 均可正常工作；
- 页面仍是 `http`，可以继续连局域网的 `ws://`，不需要证书。

### 7.2 语音活动检测（VAD）

- 已申请 `RECORD_AUDIO` 并做运行时授权，WebChromeClient 只放行音频采集；
- 原生 `AudioVad` 用 `AudioRecord` 做能量 VAD，检测到一句话开始后**立即释放麦克风**，
  再交给 WebView 的 SpeechRecognition（避免两路抢麦）；
- 设置里的「持续聆听」开关控制是否常驻 VAD；TTS 播放期间自动暂停，播完恢复。
- 注意：这是语音活动检测，不是 Porcupine 唤醒词；WebView 不支持 ASR 时会提示改用输入框。

### 7.3 导入新模型（运行时 ZIP）

设置 → **导入模型 → 选择 ZIP**，平板端会直接解析并热加载，不需要重新打包：

1. 校验：ZIP 内必须有 `.model3.json`、`moc3` 文件头与版本（≤5）、文件数/总大小上限；
2. 分块（192KB base64）写入应用私有目录 `files/models/<id>/`，路径穿越会被拒绝；
3. 完成后自动把超过 2048 的 PNG/JPG 贴图在解码阶段缩小，避免 GL 内存溢出；
4. 调用原生 `setModelPath()` 销毁旧模型、从文件系统加载新模型，无需重启；
5. 模型 id/名称持久化，下次启动自动恢复；浏览器模式不支持文件写入，会回退内置模型。

内置模型仍放在 `web/live2d/<id>/`，随 APK 分发；「缘」作为内置示例，8192 贴图已降到 2048 并补了 `Idle` 动作。

### 7.4 权限、常驻与 Kiosk

设置 →「设备权限」里会显示每一项的实时状态，并可按需申请：

- **首次启动**只申请麦克风 + 通知，避免一上来弹十几个敏感权限；
- **运行时权限**（一键申请）：联系人、电话/通话记录、短信、定位、蓝牙/附近设备、媒体/文件、麦克风、通知；
- **特殊权限**单独跳系统页：悬浮窗（`SYSTEM_ALERT_WINDOW`）、所有文件（`MANAGE_EXTERNAL_STORAGE`）、后台定位、电池优化白名单；
- **常驻**：`GhostService` 前台服务保持后台在线（低优先级通知）；
- **Kiosk**：先用 `adb shell dpm set-device-owner com.ghost.assistant/.GhostDeviceAdmin` 设为设备所有者，再点「Kiosk 模式」进入 Lock Task。

短信、通话记录、联系人属于高敏感权限，仅在你主动点击时申请，应用内不会后台上传；如果上架应用商店，需要移除这些权限。

## 8. 生产部署检查清单

- [ ] `GHOST_ENV=production`；`TOKEN` ≥ 32 位随机值，`ADMIN_PASSWORD` ≥ 16 位，均放入 secret 管理，不写进仓库。
- [ ] 仅监听可信局域网；跨网访问必须前置 TLS 反向代理（`https/wss`），不要直接暴露 8899 / 8090 / 8091。
- [ ] 关闭开发者模式；卸载或禁用所有 `unsigned` 插件。
- [ ] 替换市场私钥（`market/keys/`，已 gitignore）并离线保存；官方公钥通过后台显式导入。
- [ ] 替换 APK 签名 keystore，口令走 CI secret，不沿用仓库内演示密钥。
- [ ] 备份 `server/data/ghost.db` 与 `market/`，并用后台导出/恢复做一次演练。
- [ ] 定期轮换 `TOKEN`（平板端同步修改）与后台密码；离职/设备丢失时立即更换。
- [ ] 确认 Live2D SDK 与角色模型素材的授权范围。

## 9. 已知限制

- **设备身份仍是单一共享 TOKEN**：桥不区分具体平板，先连上的客户端会被当作执行端。
  生产部署必须把 8899 限制在受信网段；「一机一 token + 可吊销」的配对流程是下一阶段目标。
- 服务端只提供 HTTP/WS，不内置 TLS 终止；生产需要反向代理或内网隔离。
- 唤醒词仍未接 Porcupine（当前是原生能量 VAD 触发识别）；真实 PCM 嘴型与本地 TTS/VITS 未接，
  WebView 中 TTS 通常不可用，会自动退化为按句长模拟播报。
- WASM 沙盒用 Worker + 超时终止实现资源限制，没有做指令级 fuel 计量；ABI 是规范 7.3 的实用子集。
- 真实 MQTT / Home Assistant / 串口适配器未接入，设备目录由内置 `ha_mqtt` 模拟。
- 后台的配置/信任公钥/记忆仍以服务端存储为准，与平板端本地数据尚未合并。
- 未签名插件与 `ws://` 仅适合家庭内网联调，生产需 `wss://` + 正式签名密钥。
- 发布签名使用仓库内演示 keystore，正式发布必须替换。
- 未提供 systemd / Docker / 安装包等部署制品，当前以 `npm start` 进程方式运行。
- 模型为「缘」（用户提供）；正式发布请确认素材授权，替换模型改 `web/src/core/models.js`。
- Cubism Native SDK 文件受 Live2D 授权约束，仅可在已获授权的范围内使用与分发。

---

模型素材版权归原作者；试用模型仅用于本地联调，请勿随产品分发。







