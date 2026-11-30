# 模块边界（可执行规范）

模块化在本仓库不是「目录看起来整齐」，而是**由 `npm run boundary` 在 CI 中强制执行的依赖规则**。
违反规则的代码无法合入；新增模块必须先登记规则，再写实现。

```
npm run boundary          # 人类可读的违规列表，退出码非 0 即失败
node tools/boundary.mjs --verbose   # 打印完整依赖图
```

检查内容：

1. **分层矩阵**：`web` 与 `server` 各自一套「谁可以依赖谁」；
2. **公共入口**：跨模块只能引用模块的 `index`/公开文件，禁止深入实现目录；
3. **禁止目标**：组合根（`web/src/main.js`、`server/start.mjs`）、测试入口、兼容壳不可被业务代码依赖；
4. **依赖卫生**：相对路径必须可解析、裸依赖必须在根 `package.json` 声明、禁止循环依赖；
5. **兼容壳**：`server/{store,agent,bridge,admin,market}.mjs` 不允许重新出现。

---

## 1. Web 上下文

| 上下文 | 职责 | 允许依赖 |
| --- | --- | --- |
| `web/src/shared` | DOM/时间/服务地址等无状态工具 | 无 |
| `web/src/core` | 协议、存储、家居、语音、形象、触摸分区、告警、插件、市场、uiSchema 引擎 | `shared`、`core` 内部 |
| `web/src/platform` | 浏览器 / Android `GhostShell` / Windows 桌面壳适配（桌面壳多一个「内置服务」能力；含 `tts` 能力：系统 TTS 播报、音色列表与语音包管理） | `shared` |
| `web/src/app` | 设置、运行时预设、模型服务/在线语音配置、屏幕常亮、会话、播报、下行、RPC、告警接线等应用服务 | `core`、`shared` |
| `web/src/ui` | 首页壳层、面板宿主（`panel-host.js`）、设置弹层（`ui/settings/`）、视图组件 | `core`（只读模型/渲染器）、`shared` |
| `web/src/pages` | 控制台路由页 | `core`、`ui`、`shared` |
| `web/src/main.js` | **唯一组合根** | 全部 Web 上下文 |

规则补充：

- `core/` 不访问 DOM，`ui-engine` 是唯一例外（它本身就是渲染引擎）；
- `ui/`、`pages/` 通过构造参数拿依赖，不 import `main.js`，不反向依赖 `app`；
- `platform/` 不知道业务，只暴露能力接口；
- 控制台标签的异步渲染必须经 `pages/console/lifecycle.js`：新标签开始即回收旧标签，过期结果禁止再写 DOM；
- 「接口地址 + 模型 + 密钥」这类服务端配置必须复用 `ui/settings/service-config.js`，不允许在页面里复制绑定逻辑。

### Web 公共入口

| 模块 | 公共入口 | 私有实现 |
| --- | --- | --- |
| 插件 | `core/plugins/index.js` | `core/plugins/*` |
| 存储 | `core/db.js` | `core/db/*` |
| 告警 | `core/alerts.js` | `core/alerts/*` |
| uiSchema | `core/ui-engine.js` | `core/ui-engine/*` |
| 设置 | `ui/settings/index.js` | `ui/settings/*`（dev-lock / fields / service-config / 二级页 / log-view） |
| 面板 | `ui/panels/index.js` | `ui/panels/*`（home / downloaded / rail）；宿主 `ui/panel-host.js` 是公开文件 |
| 控制台 | `pages/console/index.js` | `pages/console/*`（tabs 登记表 / lifecycle / chart / format + 各标签页） |
| 平台 | `platform/index.js` | `platform/android.js`、`browser.js`、`desktop.js`（Windows 安装包的「内置服务」） |

`core/` 顶层文件（`home.js`、`voice.js`、`avatar.js`、`protocol.js`…）本身就是公共 API。

---

## 2. 服务端上下文

| 上下文 | 职责 | 允许依赖 |
| --- | --- | --- |
| `server/kernel` | 结构化日志等基础设施 | 无 |
| `server/devices` | 设备目录、风险判定、名称解析 | 无 |
| `server/store` | 持久化（SQLite/JSON）、repos、门面 | `kernel` |
| `server/agent` | LLM、工具、规则兜底、文本处理、本地意图判定、**确定性技能层（skills/：定义/匹配/执行/指标）**、模型服务配置与密钥掩码、**在线语音合成（OpenAI 兼容 /audio/speech）** | `devices`、`kernel`（`store` 由组合根注入） |
| `server/astrbot` | AstrBot 内置运行时：配置/安装/**宿主（process/inprocess/python-bridge）**/**传输（http/direct）**/OpenAPI 客户端 | `kernel`（`store` 与配置由组合根注入） |
| `server/bridge` | WebSocket 桥、单连接会话、风险确认、RPC、**设备配对（一机一令牌）**、触摸台词 | `devices`、`agent`、`kernel`（`store` 注入） |
| `server/admin` | 局域网后台、鉴权、按资源路由 | `store`、`bridge`、`kernel` |
| `server/market` | 市场 API、签名、吊销 | `store`、`kernel` |
| `server/app.mjs` | **组合根**：创建/回滚/关闭资源 | 全部服务端上下文 |
| `server/start.mjs` | CLI：配置、信号、退出码 | `config`、`app` |
| `server/desktop.mjs` | 桌面入口（Windows 安装包）：单进程起界面 + WS/后台/市场、注入「内置服务」连接（本机地址 + 令牌）、stdin 优雅退出 | `config`、`app`、`serve` |
| `server/selftest.mjs` | 集成测试入口 | 公共入口 |

硬约束：

- 领域模块**不读 `process.env`**；配置只能来自 `server/config.mjs`，由组合根注入；
- 领域模块**不创建其它领域**（例如 `startAdmin` 不再自己 `openStore`）；
- 资源生命周期只归 `createApp()` 管：启动失败回滚、Ctrl+C 统一关闭；
- `server/{store,agent,bridge,admin,market}.mjs` 兼容壳已删除，公共入口就是目录的 `index.mjs`。

### 服务端公共入口

```
server/store/index.mjs     server/agent/index.mjs     server/astrbot/index.mjs
server/bridge/index.mjs    server/admin/index.mjs     server/market/index.mjs
server/devices/index.mjs   server/kernel/index.mjs
```

### 第三方源码边界

`vendor/astrbot/` 是内嵌的 AstrBot 4.29.4 源码（AGPL），**不属于** `web` / `server`
模块矩阵，也不受 `npm run boundary` 约束：

- 不要在这里写业务代码，不要从 `web` / `server` 直接 import 其 Python 文件；
- 唯一集成点是 `server/astrbot/`：`vendor.mjs` 负责路径与完整性检查，`installer` /
  `supervisor` 通过 `PYTHONPATH=vendor/astrbot` 启动它；
- 升级时整目录替换，并同步 `requirements.txt` / `VERSION` / `SOURCE.json`，见
  `vendor/astrbot/README.md`；
- 许可证独立：本项目自有代码是 Apache-2.0（根目录 `LICENSE`），`vendor/astrbot/` 仍是
  AGPL-3.0-or-later，Live2D SDK 与角色模型素材保留各自授权；完整归属见 `NOTICE`。

跨模块引用示例：

```js
// 正确：admin 通过公共入口使用 store 的脱敏工具
import { maskConfigObject } from '../store/index.mjs';

// 错误：深入 store 实现
import { maskConfigObject } from '../store/security.mjs';
```

---

## 3. 组合与配置

```
server/start.mjs        进程入口（只做 CLI）
  └─ server/config.mjs  唯一的 process.env 读取与校验
  └─ server/app.mjs     组合根
       ├─ openStore({ dataDir })
       ├─ createAstrBotRuntime({ store, defaults, dataDir })
       ├─ new Agent({ store, llm, astrbot })
       ├─ createBridge({ port, token, store, agent }) -> start()
       ├─ startAdmin({ port, store, password, bridge, astrbot, marketUrl })
       └─ startMarket({ port, marketDir, store })

server/desktop.mjs      桌面入口（Windows 安装包）
  └─ config.mjs / app.mjs 与 CLI 共用组合根
  └─ serve.mjs           只多一个 transformHtml：向页面注入本机 ws 地址与令牌
```

桌面壳（`desktop/`）不是 JS 模块，不受分层矩阵约束，但必须守住同样的边界：

- `desktop/launcher/*.cs` 只做进程与窗口管理：`GhostAssistantService.exe` 是 Windows 服务宿主，
  `GhostAssistant.exe` 是托盘/WebView2 客户端（服务在跑就只连服务）；不复制任何业务逻辑，
  服务端配置只通过环境变量注入；
- 服务数据在 `%PROGRAMDATA%\GhostAssistant`，托盘缓存/自检日志在 `%LOCALAPPDATA%\GhostAssistant`，
  两处都不放业务代码；
- `desktop/installer.nsi` 只负责文件/快捷方式/注册表/防火墙/卸载，不写死在源码里；
- 真正的「桌面行为」都在 `server/desktop.mjs`，它必须继续走 `config.mjs` + `app.mjs`，
  不允许在 C# 或 NSIS 里另起一套端口/令牌逻辑。

配置规则：

- `GHOST_ENV=production` 时必须显式提供 `TOKEN` 与 `ADMIN_PASSWORD`，且拒绝演示默认值；
- 端口重复、非法端口、非法模式启动即失败；
- 开发模式允许演示默认值，但启动时输出告警；
- LLM 只由 `LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL` 注入，未配置时走规则兜底；
- AstrBot 的环境默认值由 `ASTRBOT_*` 注入 `config.mjs`，用户可在后台覆盖并持久化到
  `store` 的 `astrbot.config`；运行时自身不读 `process.env`。

---

## 4. 测试分层

| 命令 | 层级 | 覆盖 |
| --- | --- | --- |
| `npm run boundary` | 架构 | 分层、公共入口、循环、未声明依赖、兼容壳 |
| `npm run lint` | 静态 | `no-undef` / `no-unused-vars`（零预设） |
| `npm run test:unit` | 单元/安全 | 告警 DSL、ZIP、协议、平台、模型目录、插件验签与运行时、静态服务（含桌面注入钩子）、设置模型/预设、开发者锁、日志脱敏、模型服务配置、面板契约与权限、配置、AstrBot、**桌面入口（单进程起界面 + 注入 + 优雅退出）**、**Python 桥协议与 Android 入口**、**触摸分区与技能层** |
| `npm run test:integration` | 集成 | store 双后端、bridge、admin 鉴权/CSRF/RPC、market、agent、模型服务通道 |
| `npm test` | 全部 | 以上四项，CI 必跑 |

新增模块的 Definition of Done：

1. 放在正确层，提供 `index.js/mjs` 公共入口；
2. 在 `tools/boundary.mjs` 的 `ALLOWED` / `PRIVATE_DIRS` 登记；
3. 依赖由组合根注入，不读环境变量、不创建其它领域；
4. 有对应层级的测试（纯逻辑走单测，跨进程走 selftest）；
5. `npm test` 全绿。
