# 幽灵 · AI 管家（产品化开发线 v0.5 · Android 0.5.0 / Windows 桌面版 0.5.0）

[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

依据《Live2D AI 管家平板端 · 模块化开发步骤指南》与《API 规范》实现。
v0.4 进入产品化改造，重点不在加功能，而在把「能演示」变成「能交付」：

- **模块边界可执行**：分层矩阵、公共入口、循环依赖由 `npm run boundary` 检查，CI 必跑；
- **AstrBot 源码内嵌**：`vendor/astrbot/` 直接携带 AstrBot 4.29.4 源码，随服务启停，
  后台可安装依赖/配置/看日志，未就绪或未配置模型时自动回退本地 Agent；
- **服务端有组合根**：`config.mjs` 收口环境变量，`app.mjs` 负责创建/回滚/关闭资源，领域模块不再各自建 store；
- **安全默认值收口**：生产模式拒绝演示 TOKEN/密码；插件验签失败硬拒绝；已签名插件必须覆盖包内全部文件；
- **工程基线**：根 `package.json` + 锁文件 + GitHub Actions，单元/安全/集成测试一条命令跑完。

Android 端沿用 0.3.x 起的 **Cubism Native SDK（C++ / OpenGL ES）** 渲染：TextureView 渲染角色，WebView 透明叠加 UI，嘴型/情绪/点击通过 JNI 桥接。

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

平板与电脑同一局域网时，在「设置 → 连接」把**服务器地址**填成
`ws://<电脑IP>:8899/ws`，把**访问令牌**填成启动时打印的 TOKEN（两者分开保存，界面只显示令牌尾号）。

### Android 安装包

下载：[Releases · Android 0.5.0](https://github.com/ass-fert/ghost-assistant/releases/tag/v0.5.0-android)（APK + SHA-256）。

同一 Release 里有两个包，按需选：

| 包 | 大小 | 说明 |
| --- | --- | --- |
| `ghost-assistant-0.5.0-release.apk` | 约 15 MB | **客户端版**：连电脑/局域网里的服务端（Windows 服务或 `npm start`） |
| `ghost-assistant-0.5.0-inapp-astrbot-release.apk` | 约 332 MB | **完全体**：自带 Node 服务 + 进程内 AstrBot（Python 3.12），平板独立运行、不需要电脑 |

```bash
# 构建产物路径（仓库不再跟踪二进制，需先执行 assembleRelease）
dist/ghost-assistant-0.5.0-release.apk    # 约 15.1 MB，含 Cubism Native 与缘模型
adb install -r dist/ghost-assistant-0.5.0-release.apk
```

模拟器联调（已验证）：

```bash
adb shell wm size 800x1280
adb shell wm density 160
adb shell settings put system accelerometer_rotation 0
adb shell settings put system user_rotation 1
adb reverse tcp:8899 tcp:8899
adb install -r dist/ghost-assistant-0.5.0-release.apk
adb shell am start -n com.ghost.assistant/.MainActivity
```

首次进入后在「设置 → 连接」把地址改成 `ws://127.0.0.1:8899/ws`（走 adb reverse），令牌填启动时打印的 TOKEN；真机填电脑局域网地址。

重新构建 APK（需 JDK 17–24、SDK 36、NDK 27.2.12479018、CMake 3.22.1）：

```bash
cd android
./gradlew assembleDebug     # 调试包
./gradlew assembleRelease   # 已签名发布包（keystore/ghost-release.jks）
```

Gradle 8.14 不支持过新的 JDK；若 `java -version` 是 25/26，先指定 21：

```powershell
$env:JAVA_HOME="C:\Program Files\Java\jdk-21.0.12.1"
$env:Path="$env:JAVA_HOME\bin;$env:Path"
.\gradlew.bat assembleRelease
```

本次构建产物：`dist/ghost-assistant-0.5.0-release.apk`（versionCode 7 / versionName 0.5.0，
约 15.1 MB，arm64-v8a + x86_64）。WebView 资源在 `preBuild` 阶段由 `syncWebAssets`
从根目录 `web/` 同步，改完前端直接重新打包即可。

发布签名使用仓库内演示 keystore（口令 `ghost-release-demo`，别名 `ghost`），
正式发布请替换为自己的密钥并把口令放到环境变量/CI secret，不要沿用演示密钥。

#### 平板内自包含运行（Node + 进程内 AstrBot）

默认 APK 只是客户端。要让平板自己跑服务端（不需要电脑），用两个开关构建：

```powershell
$env:JAVA_HOME="C:\Program Files\Java\jdk-21.0.12.1"
$env:ANDROID_HOME="$env:LOCALAPPDATA\Android\Sdk"
$env:GHOST_PYTHON="C:\Users\<你>\AppData\Local\Python\python312\python.exe"
cd android
.\gradlew.bat :app:assembleDebug -PghostNode=on -PghostAstrBot=on
```

- `-PghostNode=on`：把 16 KB 对齐的 `libnode.so`（CI 产物，放 `app/libs/libnode/<abi>/`）
  与 `server/` 打进 APK，启动即在 `127.0.0.1:8899` 起 WebSocket 桥，界面零输入自动连接；
- `-PghostAstrBot=on`：把 Chaquopy + Python 3.12 + 内嵌 AstrBot 打进 APK；
  `NodeRunner` 会先起一个只监听回环的 Python 桥，Node 通过它拉起进程内 AstrBot 并直连对话
  （协议与验收见 [docs/ASTRBOT-INPROCESS.md](docs/ASTRBOT-INPROCESS.md)）；
- `-PghostAbi=arm64-v8a`：只打真机 ABI（推荐发布，体积约减半）；模拟器调试用
  `-PghostAbi=x86_64`；不传则双 ABI 都打；
- 不带开关的构建约 15 MB；只带 Node（arm64）约 93 MB；Node + AstrBot 双 ABI 约 332 MB；
  只打真机再传 `-PghostAbi=arm64-v8a` 可进一步减小体积。

`logcat -s GhostNode GhostPythonBridge` 可看到 `[ghost] READY {"astrbotHost":"inprocess",…}`。

### Windows 安装包（本机服务）

下载：[Releases · Windows 0.5.0](https://github.com/ass-fert/ghost-assistant/releases/tag/v0.5.0-win)（setup.exe + SHA-256）。

```powershell
npm run build:win
# 产物：dist\ghost-assistant-0.5.0-win-x64-setup.exe（约 32 MB，安装后约 130 MB）
```

- 自带 Node 24 运行时与本地服务，**不需要另外装 Node**；界面用 WebView2 窗口承载，
  系统没有 WebView2 时自动回退 Edge 应用窗口；
- 默认把服务注册成 **Windows 服务**（`GhostAssistant`，LocalSystem，开机自启、崩溃自动重启，
  Node 掉线由服务看门狗拉起）：**不用登录电脑，平板就能连**；托盘程序只是可选的界面客户端，
  退出托盘不影响服务；
- 界面里的连接是 **内置服务**（服务端把本机 ws 地址与令牌注入页面，写进 localStorage），
  设置 → 连接显示「内置服务 · 已托管」，用户不需要填地址或令牌；
- 装到 `C:\Program Files\GhostAssistant`，服务数据/令牌/日志在 `%PROGRAMDATA%\GhostAssistant`，
  托盘缓存与自检日志在 `%LOCALAPPDATA%\GhostAssistant`；
- 托盘可复制**平板连接地址**、**后台密码**与**接入令牌**、打开数据目录/日志、重启系统服务、退出；
- 安装器可选：Windows 服务常驻、桌面快捷方式、登录自启、防火墙放行（平板接入需要）；
  卸载会先停服务再删文件/注册表/防火墙规则，默认保留数据；
- 静默安装 `setup.exe /S`、静默卸载 `uninstall.exe /S`，适合批量部署。

| 桌面窗口 | 设置 · 内置服务 |
| --- | --- |
| ![Windows 桌面版](docs/screenshots/25-windows-desktop.png) | ![内置服务](docs/screenshots/26-windows-builtin-service.png) |

系统要求、服务管理、目录结构、平板连接与构建/验证细节见 [docs/WINDOWS.md](docs/WINDOWS.md)。

### 内嵌 AstrBot

服务端把 AstrBot 源码内嵌在 `vendor/astrbot/`，并作为**可托管的子运行时**与主服务一起启停：
默认监听 `127.0.0.1:6185` 的 Dashboard/OpenAPI，由后台页面统一配置，不需要单独部署一套。

```text
npm start
  ├─ vendor/astrbot/           AstrBot 4.29.4 源码（第三方，内嵌，AGPL，Python）
  │    ├─ astrbot/              Python 包 + Dashboard 静态资源
  │    ├─ requirements.txt      从 wheel Requires-Dist 生成
  │    └─ VERSION / LICENSE / SOURCE.json
  └─ server/astrbot/           内置运行时（模块公共入口 index.mjs）
       ├─ settings.mjs         配置白名单/校验/脱敏
       ├─ vendor.mjs           内嵌源码路径与完整性检查
       ├─ astrbot-config.mjs   读写 AstrBot cmd_config.json（BOM、provider、监听地址）
       ├─ installer.mjs        venv + 安装内嵌源码依赖 + astrbot init
       ├─ supervisor.mjs       进程启动、就绪探测、日志、崩溃重启、优雅停止
       ├─ client.mjs           Dashboard 登录、OpenAPI Key、SSE 对话
       └─ runtime.mjs          配置持久化、安装/启停、Key 托管、对话门面
```

AstrBot 源码已经随仓库内嵌在 `vendor/astrbot/`，运行和初始化都通过
`PYTHONPATH=vendor/astrbot` 从仓库加载，不会 pip 安装 `astrbot` 包。

首次使用（二选一）：

1. **后台安装依赖**：`http://<主机>:8090/admin` → **AstrBot** → 「安装依赖」，进度与日志实时显示；
2. **启动时自动安装**：`ASTRBOT_AUTO_INSTALL=1 npm start`。

安装要求本机有 **Python 3.12+**（可用 `ASTRBOT_PYTHON` 指定解释器）；AstrBot 源码已内嵌，
只有其 Python 依赖需要装到 `server/data/astrbot/venv`，不会污染系统 Python。安装完成后会自动
`astrbot init`、生成强随机 Dashboard 密码、登录并创建 OpenAPI Key，然后启动 AstrBot。
如果主服务已配置 `LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL`，启动前会同步成 AstrBot 的
`ghost-openai` provider，开箱即可对话；否则在 AstrBot 面板里自行配置模型。
Dashboard 密码由服务端自动生成并托管，需要登录面板时点「重置密码」设置一个自己记得的强密码即可。

后台可配置：运行模式（本地内置 / 远程）、端口、监听地址、安装目录、Python 路径、用户名、
会话 ID、pip 镜像、是否随软件启动、是否自动安装，并可启动/停止/重启/测试连接/打开面板。
Dashboard 默认只监听 `127.0.0.1`；需要从其它设备打开时改成 `0.0.0.0` 并确保局域网可信。
密钥字段在接口里脱敏为 `******`，留空表示保持原值。

运行时按「宿主 × 传输」两个维度拆分（`server/astrbot/host/`、`server/astrbot/transport/`）：

| 宿主 | 传输 | 适用 |
| --- | --- | --- |
| `process`（默认） | `http`（OpenAPI/SSE） | 桌面 / 小主机，Python 装在本机 venv |
| `inprocess`（Android + Chaquopy） | `direct`（进程内调用） | 平板一体化，无端口、无 API Key |

传入 `pythonHost`（平台层注入）即自动切到 `inprocess` + `direct`；没传就是 `process`。
搭建方式、契约与真机验证清单见 [docs/ASTRBOT-INPROCESS.md](docs/ASTRBOT-INPROCESS.md)。

后台接口（都需要管理员登录与 CSRF）：

```
GET  /api/astrbot/status      运行状态、安装信息、脱敏配置、日志
POST /api/astrbot/config      保存配置（热切换/重启）
POST /api/astrbot/start|stop|restart
POST /api/astrbot/install     后台安装内嵌源码的 Python 依赖（异步，轮询 status 看进度）
POST /api/astrbot/test        连通性与 API Key 校验
POST /api/astrbot/password    重置 AstrBot Dashboard 密码
```

对话路由规则：

- 「打开客厅灯」「晚安」「客厅温度」等**设备/场景/传感器**意图仍由幽灵本地 Agent 执行，
  保证风险确认与设备权限不旁路；
- 其余开放对话优先交给 AstrBot；AstrBot 未就绪、未配置模型或调用失败时自动回退本地 LLM/规则，
  不阻断对话。

AstrBot 的模型提供商、插件、知识库等仍在其自身面板里配置（后台「打开 AstrBot 面板」）。
内置运行时只负责托管进程与调用 OpenAPI；两个进程都只监听受信网络，生产环境请按第 8 节收口。

> AstrBot 是独立的开源项目（AGPL-3.0-or-later，<https://github.com/AstrBotDevs/AstrBot>），
> 其 4.29.4 源码内嵌在 `vendor/astrbot/`，许可证与来源见 `vendor/astrbot/README.md`。
> 分发或商用前请自行确认 AGPL 源码提供、许可证与修改声明等义务。

## 2. 功能地图

| 模块 | 现在能做什么 |
| --- | --- |
| 对话 | 文本/语音输入 → `asr_result` → **技能层命中则直接执行（不调模型）** → 否则内置 AstrBot（未就绪回退本地 LLM/规则）→ 逐句 `tts_speak` → 字幕 + 嘴型 + 动作 |
| 技能 | 8 条确定性技能（晚安/回家/观影/离家/温湿度/报时/日期/设备清单）；命中即执行、跳过 LLM；命中数与跳过率落 store 并打日志；高风险步骤仍强制屏幕确认 |
| AstrBot | 源码内嵌的 Python AstrBot：桌面托管子进程，**平板内通过回环 Python 桥以进程内宿主运行**；自动安装依赖、启停/重启、Dashboard 登录与 OpenAPI Key 签发、崩溃重启、日志、后台可视化配置与远程模式 |
| 形象 | 默认「缘」，支持 **ZIP 运行时导入**（原生落盘 + 热重载，贴图自动降到 2048）；程序化待机摆头/呼吸/眨眼；触摸按「头 / 身 / 舞台」分区，本地动作与表情同帧反馈，台词由服务端按记忆挑选 |
| 语音 | ASR 走 Web Speech；**播报支持本地系统 TTS（Android 原生，设置里可跳到系统语音设置下载/管理语音包，装完回来自动刷新音色）与在线音色（服务端 OpenAI 兼容 `/v1/audio/speech` 合成 mp3 回传，失败自动回退本地）**；麦克风电平反馈、回声消除/降噪约束、AudioRouter（同一时刻一路占用麦克风） |
| 家居 | 设备开关/滑杆、场景、增删设备、离线校验、capabilities 校验、高风险二次确认、`risk_confirm` 回传 |
| 告警 | DSL 规则（`> < >= <= == != && || ! ()` + `for 120s`）、持续判定、冷却、severity、事件落库与播报 |
| 历史 | IndexedDB 时序点、1h/24h/7d/30d、raw/avg/max/min、SVG 折线/柱状、统计摘要、演示数据 |
| 插件 | ZIP 安装、路径穿越/文件数/50MB 限制、ECDSA P-256 验签、SHA-256 清单、**签名覆盖包内全部文件**、坏签名硬拒绝、official/self_signed/unsigned、权限范围、启停/卸载/权限撤销、崩溃 3 次自动禁用 |
| 插件页面 | uiSchema：text/card/group/switch/slider/button/input/select/colorpicker/table/chart，`state://` / `device://` / `history://`，`visibleWhen`，10Hz 刷新节流 |
| 插件执行 | WASM Worker 沙盒，16MB 内存上限、800ms 超时（固定）、`plugin_init` / `plugin_on_tool_call` |
| 市场 | 列表/详情/下载/吊销、官方签名校验、公钥 TOFU 导入、自定义源；市场包仅允许纯 UI 插件 |
| 后台 | Basic + 会话 Cookie + CSRF + Origin 校验、5 次失败锁 5 分钟；设备/插件/告警/记忆/审计/日志/配置/备份 |
| 设备身份 | 一机一令牌：后台「配对」页生成 5 分钟一次性码，平板输入后换专属令牌；服务端只存 sha256，撤销后 HTTP 与 WS 同时失效 |
| Agent | OpenAI 兼容 LLM、5 个工具、5 轮上限、3s/15s 超时、`role=tool` 续推、记忆注入、`tool_audit`、规则兜底 |
| 数据 | 30 天原始 → 1 年小时聚合、导出/恢复、清空、存储占用 |
| 系统 | 维护模式、开发者模式、前台服务常驻；麦克风/通知/联系人/电话/短信/定位/蓝牙/媒体/悬浮窗/所有文件等权限按需申请；设备所有者时 Kiosk Lock Task |
| 架构 | `npm run boundary` 检查分层矩阵、公共入口、循环依赖、未声明依赖与兼容壳，CI 必跑 |
| 配置 | `server/config.mjs` 是唯一环境变量入口；生产模式拒绝演示 TOKEN/密码 |
| 面板 | 最右 60px 面板栏 + 352px 右列；「家」是自带面板，下载插件经 `ui.panel` + `ui:panel` 进栏；关闭 / 使用 / 卸载、空态恢复、单面板失败隔离与上次面板记忆 |
| 设置 | 一级 5 行（连接 / 助手 / 外观 / 高级 / 开发者），二级页承载 21 项日常参数；服务来源可在「内置服务 / 远程服务」间切换；远程连接支持 6 位配对码换一机一令牌；模型服务与在线语音都可在平板填 Key 并测连通；开发者区由软锁保护，内置运行日志与脱敏诊断包 |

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
- **下载面板**：`ui_page` 插件在 manifest 里声明 `ui.panel` 并申请 `ui:panel` 权限后，
  安装即进入最右面板栏；`ui:panel` 只决定“能否进栏”，`device://` 动作仍按插件的
  `device:control` / `device:state` 范围判定。`ui.panel.title` / `icon` ≤ 8 字符。
- 示例包：`web/plugins/demo-night.zip`（`demo.night`，含 `ui.panel`）。
  - 更新内容并重签名：`node tools/make-demo-plugin.mjs`（复用 `tools/wasm/demo-private.pem`，不轮换密钥）；
  - 从零生成（WAT→WASM + 重新生成演示密钥对）：`tools/wasm/make-sample.mjs`
    （先 `cd tools/wasm && npm install`；会轮换 `demo-official` 密钥，仅限开发）。

## 5. 服务端

```
node server/start.mjs
  ├─ config.mjs        唯一的环境变量入口：端口/TOKEN/密码/数据目录/LLM 校验
  ├─ app.mjs           组合根：创建资源、失败回滚、统一关闭
  ├─ kernel/           结构化日志
  ├─ devices/          设备目录、风险判定、名称解析
  ├─ store/            SQLite / JSON 双后端 + 按领域拆分的 repos
  ├─ agent/            LLM / tools / rules / text / intent（本地设备意图）
  ├─ astrbot/          AstrBot 内置运行时：settings / installer / supervisor / client / runtime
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
| `TTS_BASE_URL` / `TTS_API_KEY` / `TTS_MODEL` | 在线音色（OpenAI 兼容 `/v1/audio/speech`）默认配置；不配则只用本地音色 |
| `ASTRBOT_ENABLED` | 是否启用内置 AstrBot，默认 `1`；`0` 完全关闭 |
| `ASTRBOT_MODE` | `local`（托管 Python 进程，默认）或 `remote`（连接已有 AstrBot） |
| `ASTRBOT_PORT` | AstrBot Dashboard/OpenAPI 端口，默认 6185，不能与其它端口重复 |
| `ASTRBOT_DASHBOARD_HOST` | Dashboard 监听地址，默认 `127.0.0.1`（仅本机）；`0.0.0.0` 才允许局域网访问 |
| `ASTRBOT_HOME` | AstrBot 根目录与 venv，默认 `server/data/astrbot` |
| `ASTRBOT_PYTHON` | Python 3.12+ 解释器路径，留空自动探测 |
| `ASTRBOT_AUTO_START` | 是否随主服务启动，默认 `1` |
| `ASTRBOT_AUTO_INSTALL` | 首次启动自动安装内嵌源码的 Python 依赖，默认 `0`（建议先手动点一次） |
| `ASTRBOT_BASE_URL` | 远程模式地址，例如 `http://192.168.1.10:6185` |
| `ASTRBOT_API_KEY` | 远程模式的 OpenAPI Key（`abk_...`） |
| `ASTRBOT_DASHBOARD_PASSWORD` | 本地实例的 Dashboard 密码；留空自动生成 |
| `ASTRBOT_USERNAME` / `ASTRBOT_SESSION` | 调用 OpenAPI 的用户名与会话 ID，默认 `ghost` / `ghost-main` |
| `ASTRBOT_PIP_INDEX` | pip 镜像，例如清华源，安装慢时使用 |

LLM 未配置或不可达时走内置意图规则；配置后启用 Function Calling、记忆检索与审计。
服务端数据默认落在 `server/data/ghost.db`（SQLite，`node:sqlite`），Node < 22.5 会自动退化为 JSON；
市场密钥在 `market/keys/`（私钥仅本地，已 gitignore）。

### 5.1 在平板上配置模型服务（v0.5）

设置 → 助手 → **模型服务**：填接口地址（OpenAI 兼容，到 `/v1` 即可）、模型与 API Key，
点「测试连接」确认连通后再保存。

- Key **只发送到服务端**并持久化到 store；平板界面、设置导出与运行日志都只显示尾号，不保留明文；
- 平板保存的配置优先于 `LLM_BASE_URL` 等环境变量；未配置时继续走规则兜底；
- 接口地址只接受 `http/https`，保存前会做 URL 校验。

**在线音色**与模型服务同页配置：设置 → 助手 →「语音」把播报音色切到「在线（OpenAI 兼容）」，
在「在线语音合成」里填接口地址、模型与 Key，音色名（如 `alloy` / `nova` / `longxiaochun`）在「在线音色」里选择或手填。

- 服务端 POST `<baseUrl>/audio/speech` 合成 mp3，以 base64 经 WebSocket 回给平板播放，音频不落盘；
- 合成失败（未配置、超时、上游报错、音频过大）自动回退本地系统 TTS，不中断对话；
- 在线 Key 同样只存服务端、只回尾号；`TTS_BASE_URL` / `TTS_API_KEY` / `TTS_MODEL` 可作默认值。

**本地语音包**在「语音」下方：显示当前系统 TTS 引擎，点「下载 / 管理语音包」跳到系统语音设置，
安装或切换语音包后回到 App 会自动重读音色，也可以点「刷新音色」立即更新「本地音色」下拉框。

### 5.2 开发者选项（软锁）

设置 → 开发者默认锁定，口令 **`admin123`**（仅客户端校验，不进入任何日志或导出）。

- 连续输错 3 次冷却 60 秒；刷新页面或重启 App 即回到锁定；关闭设置再打开保持当前状态；
- 解锁后才有形象微调、调试工具与运行日志；「复制诊断包」会自动隐藏令牌与 API Key；
- 这是**软锁**：挡误触和乱改，挡不住能读客户端代码或直接连桥的人。服务端后台密码与 TOKEN
  明文永远不会进入设置界面；生产模式请使用独立强口令的 `ADMIN_PASSWORD`，`admin123`
  会因长度不足被直接拒绝。

界面：一级列表见 [17-settings-v3.png](docs/screenshots/17-settings-v3.png)，
解锁后的开发者区（含运行日志）见 [18-settings-developer.png](docs/screenshots/18-settings-developer.png)。

验证（详细分层见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)）：

```bash
npm test                # 边界检查 + ESLint + 222 项单元/安全测试 + 46 项集成测试
npm run boundary        # 只跑模块边界
npm run lint            # no-undef / no-unused-vars（CI 必跑）
npm run test:unit       # 告警 DSL / 设置 / 插件 / AstrBot / Python 桥 / 触摸 / 技能 / 配对
npm run test:integration
node tools/e2e.mjs      # 端到端：连接→对话→告警→插件→历史→刷新恢复
node tools/smoke.mjs    # 界面冒烟：设置、7 个控制台标签、ui-engine 全节点
npm run device:selftest # 真机/模拟器闭环：桥鉴权 / AstrBot / 配对 / 插件 / 告警 / 市场 / 触摸 / 技能
```

`e2e.mjs` / `smoke.mjs` 需要先启动 `npm run web` 与 `npm start`；
浏览器默认探测本机 Edge / Chrome，也可用 `BROWSER_PATH` 指定可执行文件（不属于 CI）。
`device:selftest` 需要 debuggable 构建已安装并启动（用 `adb` 读设备凭据，跑完自动撤销测试设备）。

## 6. 目录

```
web/                       平板界面（零构建 ESM）
  src/main.js              组合根：平台/存储/装配/启动
  src/app/                 settings / runtime-presets / llm-config / keep-awake / chat-log /
                           speech / downlink / actions / admin-rpc / alerts-engine /
                           device-sync / trust-keys / voice-watch
  src/platform/            浏览器与 Android GhostShell 适配
  src/shared/              dom / host / time（含免打扰判定）
  src/ui/                  首页壳层、面板宿主、设备面板、字幕、确认框、toast、插件示例
  src/ui/panels/           自带面板注册表（home）+ 下载面板适配（ui-engine）+ 面板栏 HTML
  src/ui/settings/         设置二级页（connection / assistant / appearance / advanced /
                           developer）、dev-lock、字段渲染、运行日志
  src/pages/console/       控制台壳层 + 7 个标签页
  src/core/                protocol / bus / client / db（驱动拆分）/ home / alerts（parser+engine）/
                           voice / avatar / native-avatar / touch（触摸分区）/ models / model-import /
                           market / settings-schema（设置模型）/ log-buffer（运行日志）/
                           ws-url（地址与令牌）/ ui-engine（format/address/table/chart）
  src/core/plugins/        index（公共入口）/ zip / verify / permissions / runtime / manager
  src/core/db/             index / schema / idb-driver / fallback-driver
  src/core/alerts/         parser / engine
server/                    进程入口 + 组合根 + 领域
  start.mjs                CLI（配置、信号、退出码）
  desktop.mjs              桌面入口（Windows 安装包）：单进程起界面 + WS/后台/市场，
                           注入「内置服务」连接（本机地址 + 令牌），stdin 优雅退出
  config.mjs               唯一 process.env 入口与校验
  app.mjs                  组合根（创建/回滚/关闭资源）
  kernel/                  结构化日志
  devices/                 设备目录、风险判定、名称解析
  store/                   schema / helpers / security / json-store / sqlite / repos / facade
  agent/                   llm / tools / rules / text / intent / skills（定义·匹配·执行·指标）
  astrbot/                 settings / vendor / astrbot-config / installer / supervisor / client / runtime
                           / host（process·inprocess·python-bridge）/ transport（http·direct）
                           （公共入口 index.mjs）
  bridge/                  createBridge 实例 + 单连接会话 + pairing（一机一令牌）+ touch（触摸台词）
  admin/                   http / auth / live2d / routes/*
  market/                  zip / keys / catalog / index
vendor/astrbot/            AstrBot 4.29.4 内嵌源码（第三方，AGPL）+ requirements/LICENSE/SOURCE.json
android/
  app/src/main/java/       MainActivity / ShellBridge / AppPermissions / KioskController /
                           SystemIntents / AudioVad / TtsEngine / AssetServer / ImportedModels /
                           NativeStageRenderer / GhostService / NodeRunner
  app/src/astrbot/java/    AstrBotHost（Chaquopy 桥）+ PythonBridgeServer（回环 line-JSON 服务）
  app/src/main/python/     ghost_astrbot（进程内 AstrBot 宿主）
  app/src/main/cpp/        Cubism Native 接入层（JNI、Delegate、Model、View、渲染）
  third_party/cubism/      Cubism SDK 5-r.5（Core / Framework / Common / shaders）
deploy/                    systemd unit + 生产环境变量模板
desktop/                   Windows 桌面壳：launcher（C#：WebView2 + 托盘 + Windows 服务宿主）/
                           installer.nsi（NSIS 安装器：服务注册/防火墙/快捷方式/卸载）/ assets（图标与安装向导图）
dist/                      APK 与 Windows setup.exe
docs/                      截图、WINDOWS.md、ARCHITECTURE.md、MODULES.md、SECURITY.md
tools/                     boundary / 单元测试（含 desktop / python-bridge / touch / skills / tts / online-tts / pairing）/
                           device-selftest（真机闭环）/ e2e / smoke / build-win（Windows 安装包）/
                           make-win-assets（图标与品牌图）/ 模型预处理 / 示例插件生成
.github/workflows/ci.yml   CI：边界 + 单元/安全 + 集成
.github/workflows/release.yml  发布：签名密钥注入 + libnode 产物 + 对齐校验
.github/workflows/windows.yml  Windows 安装包：构建 + 静默安装自检 + 产物上传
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

设置 → 外观 → **导入模型 → 选择 ZIP**，平板端会直接解析并热加载，不需要重新打包：

1. 校验：ZIP 内必须有 `.model3.json`、`moc3` 文件头与版本（≤5）、文件数/总大小上限；
2. 分块（192KB base64）写入应用私有目录 `files/models/<id>/`，路径穿越会被拒绝；
3. 完成后自动把超过 2048 的 PNG/JPG 贴图在解码阶段缩小，避免 GL 内存溢出；
4. 调用原生 `setModelPath()` 销毁旧模型、从文件系统加载新模型，无需重启；
5. 模型 id/名称持久化，下次启动自动恢复；浏览器模式不支持文件写入，会回退内置模型。

内置模型仍放在 `web/live2d/<id>/`，随 APK 分发；「缘」作为内置示例，8192 贴图已降到 2048 并补了 `Idle` 动作。

### 7.4 权限、常驻与 Kiosk

设置 → 高级 →「系统权限」会显示麦克风、通知、悬浮窗的实时状态，并可一键打开系统设置管理全部权限：

- **首次启动**只申请麦克风 + 通知，避免一上来弹十几个敏感权限；
- **运行时权限**（一键申请）：联系人、电话/通话记录、短信、定位、蓝牙/附近设备、媒体/文件、麦克风、通知；
- **特殊权限**单独跳系统页：悬浮窗（`SYSTEM_ALERT_WINDOW`）、所有文件（`MANAGE_EXTERNAL_STORAGE`）、后台定位、电池优化白名单；
- **常驻**：`GhostService` 前台服务保持后台在线（低优先级通知）；
- **Kiosk**：先用 `adb shell dpm set-device-owner com.ghost.assistant/.GhostDeviceAdmin` 设为设备所有者，再点「Kiosk 模式」进入 Lock Task。

短信、通话记录、联系人属于高敏感权限，仅在你主动点击时申请，应用内不会后台上传；如果上架应用商店，需要移除这些权限。

### 7.5 面板栏与下载面板

导航固定为三块，不再靠「多加一个入口」解决（见 [PLAN §6.2](docs/PLAN-v0.5.md)）：

- **最右 60px 面板栏**常驻：自带在前、下载在后；底部固定「控制台」并显示未读告警数，顶栏只留连接与设置；
- **右列 352px** 承载当前面板：切面板只替换内容区，舞台、顶栏与左下对话不重建；
- **全屏控制台**继续负责 7 个标签的深度管理，栏内不复制标签。

行为：

- 「家」是 `builtin` 面板：随包发布、可关闭 / 使用、不可卸载，不进信任链、不跑 WASM；
  关闭只从栏隐藏，配置与数据保留；全部关闭时右列显示空态 +「打开面板管理」；
- 下载面板：`ui.panel` + `ui:panel` 进栏，同样可关闭 / 使用，并额外可卸载；与自带共用一条栏；
- 管理入口统一在 **控制台 → 插件 → 面板管理**：自带只有「使用 / 关闭」，下载另有「卸载」；
- 单个面板 `mount()` 抛错只显示错误卡（可重试），栏位保留，舞台与对话不受影响；
- 布局：1280 下 `60 + 18 + 352`，舞台保留 850；≤1100 栏收成浮层开关 + 320px 覆盖面板，
  不压缩舞台。

![面板栏（1280）](docs/screenshots/19-panel-rail-home.png)
![下载面板](docs/screenshots/20-panel-downloaded.png)
![窄屏浮层](docs/screenshots/21-panel-narrow.png)

## 8. 生产部署检查清单

- [ ] `GHOST_ENV=production`；`TOKEN` ≥ 32 位随机值，`ADMIN_PASSWORD` ≥ 16 位，均放入 secret 管理，不写进仓库。
- [ ] 平板用「设置 → 连接 → 设备配对」输入后台生成的一次性配对码；主 `TOKEN` 只留给后台与应急。
- [ ] 在后台「配对」页确认设备清单，离职/设备丢失时立即撤销对应令牌（不是只换主令牌）。
- [ ] 仅监听可信局域网；跨网访问必须前置 TLS 反向代理（`https/wss`），不要直接暴露 8899 / 8090 / 8091。
- [ ] 关闭开发者模式；卸载或禁用所有 `unsigned` 插件。
- [ ] 替换市场私钥（`market/keys/`，已 gitignore）并离线保存；官方公钥通过后台显式导入。
- [ ] 发布包用 `release-apk` workflow 构建：`GHOST_KEYSTORE_BASE64` / `GHOST_KEYSTORE_PASSWORD` /
      `GHOST_KEY_ALIAS` / `GHOST_KEY_PASSWORD` 走 CI secret，不沿用仓库内演示 keystore。
- [ ] 备份 `server/data/ghost.db` 与 `market/`，并用后台导出/恢复做一次演练。
- [ ] 定期轮换 `TOKEN`、后台密码与配对设备；离职/设备丢失时立即撤销。
- [ ] 确认 Live2D SDK 与角色模型素材的授权范围。

### 8.1 Linux 服务器（systemd）

仓库带一份最小 unit 与 env 模板：

```bash
sudo useradd -r -s /usr/sbin/nologin ghost
sudo mkdir -p /opt/ghost /etc/ghost /var/lib/ghost /var/lib/ghost-market
sudo rsync -a --exclude node_modules --exclude server/data ./ /opt/ghost/
cd /opt/ghost && sudo -u ghost npm ci --omit=dev
sudo cp deploy/ghost.env.example /etc/ghost/ghost.env   # 改掉所有 CHANGE_ME
sudo cp deploy/ghost.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now ghost
journalctl -u ghost -f
```

unit 只允许写 `/var/lib/ghost` 与 `/var/lib/ghost-market`，其余走 `ProtectSystem=strict`；
跨网访问仍必须在前置反代上终止 TLS。

## 9. 已知限制

- **主令牌仍是共享凭据**：配对已实现（一机一令牌、可单独撤销），但主 `TOKEN` 仍然存在，
  供后台与应急使用；未迁移的老设备仍共用它。生产请只发配对码。
- 服务端只提供 HTTP/WS，不内置 TLS 终止；生产需要反向代理或内网隔离。
- 唤醒词仍未接 Porcupine（当前是原生能量 VAD 触发识别）；真实 PCM 嘴型与本地 TTS/VITS 未接。
  播报在平板上默认走系统 TTS（需要系统中文语音包，缺失时静音模拟）；设置 →「本地语音包」可跳到
  系统语音设置安装/切换语音包，回到 App 会自动刷新音色列表，「本地音色」里选中后立即生效。
  也可切到在线音色（服务端 OpenAI 兼容合成），但需要联网与 API Key，且每句播报多一次合成往返。
  浏览器仍用 Web Speech 音色列表，语音包由浏览器/系统管理。
- WASM 沙盒用 Worker + 超时终止实现资源限制，没有做指令级 fuel 计量；ABI 是规范 7.3 的实用子集。
- 真实 MQTT / Home Assistant / 串口适配器未接入，设备目录由内置 `ha_mqtt` 模拟。
- 后台的配置/信任公钥/记忆仍以服务端存储为准，与平板端本地数据尚未合并。
- 未签名插件与 `ws://` 仅适合家庭内网联调，生产需 `wss://` + 正式签名密钥。
- AstrBot 源码已内嵌：桌面首次安装仍需 Python 3.12+ 与网络来装 Python 依赖（约数百 MB），
  离线部署可预先准备 `server/data/astrbot/venv`；平板构建（`-PghostAstrBot=on`）则把依赖
  直接打进 APK，但首次仍需在 AstrBot 面板里配置一个模型提供商（应用内 LLM 配置不会自动同步）。
- AstrBot 采用 AGPL-3.0-or-later，分发/商用前请自行确认其许可证义务。
- 发布签名使用仓库内演示 keystore，正式发布必须替换。
- 已提供 systemd unit 与 env 模板（`deploy/`）与 Windows 安装包（`npm run build:win`，见
  [docs/WINDOWS.md](docs/WINDOWS.md)）；未提供 Docker 镜像与 macOS/Linux 桌面安装包。
- Windows 服务以 `LocalSystem` 运行（免密开机自启的代价），服务数据在 `%PROGRAMDATA%\GhostAssistant`，
  本机用户可读；只适合可信的单人/家庭电脑，不适合多人共用的公用机。
- 模型为「缘」（用户提供）；正式发布请确认素材授权，替换模型改 `web/src/core/models.js`。
- Cubism Native SDK 文件受 Live2D 授权约束，仅可在已获授权的范围内使用与分发。

## 10. 许可证

本项目**自有代码**（`web/`、`server/`、`desktop/`、`tools/`、`docs/`，以及根目录脚本与构建配置）
采用 **Apache License 2.0**，见 [LICENSE](LICENSE)；第三方组件保留各自许可证，完整归属见 [NOTICE](NOTICE)。

| 组件 | 位置 | 许可证 |
| --- | --- | --- |
| 本项目自有代码 | `web/` `server/` `desktop/` `tools/` `docs/` | Apache-2.0 |
| AstrBot 4.29.4 | `vendor/astrbot/`（源码内嵌） | AGPL-3.0-or-later |
| Live2D Cubism SDK / Web 运行时 | `android/third_party/cubism/`、`web/vendor/{core5,live2dcubismcore,cubism4}.min.js` | Live2D 专有许可（非开源） |
| PixiJS 6.5.10 | `web/vendor/pixi.min.js` | MIT |
| ws | `node_modules/ws`（npm 安装） | MIT |
| WebView2 SDK | 构建时下载，随安装包分发 Runtime DLL | Microsoft 许可 |
| 角色模型素材 / 截图 / 示例插件 | `web/live2d/`、`docs/screenshots/`、`market/packages/` | 作者提供，不在 Apache-2.0 范围内 |

要注意的边界：

- **AstrBot 是 AGPL**：分发包含 `vendor/astrbot/` 的二进制或镜像时，需要同时满足 AGPL 的源码提供与许可证保留义务；
- **Live2D SDK 与角色模型不是开源素材**：`android/third_party/cubism/`、`web/vendor/` 里的 Live2D 文件与 `web/live2d/` 的「缘」都受各自授权约束，对外分发/商用前请自行确认；
- 如果只想以 Apache-2.0 复用本项目代码，可以移除 `vendor/astrbot/`、`android/third_party/cubism/`、`web/live2d/`
  与 `web/vendor/` 中的第三方文件后再分发（此时 AstrBot 能力与内置形象不可用）；
- 欢迎贡献：开发、测试与提交约定见 [CONTRIBUTING.md](CONTRIBUTING.md)。

---

模型素材版权归原作者；试用模型仅用于本地联调，请勿随产品分发。








