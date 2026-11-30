# 25 步骤验收对照

状态说明：**✅ 已实现**（可运行、可验证） / **◐ 原型实现**（接口与闭环在，平台能力受限） /
**○ 未接入**（依赖原生 SDK、硬件或授权）。

> v0.4 产品化改造补充：模块边界由 `npm run boundary` 强制执行（见 [MODULES.md](MODULES.md)）；
> 服务端拆出 `config` / `app` / `kernel` / `devices` 并删除兼容壳；
> 验证命令统一为 `npm test`（边界 + ESLint + 236 项单元/安全 + 47 项集成）；
> 设备内闭环另跑 `npm run device:selftest`（桥鉴权 / AstrBot / 配对 / 插件 / 告警 / 市场 / 触摸 / 技能）。
>
> v0.5 M0/M1 补充：3 个 P0 缺陷已修；设置重构为一级 5 行 + 二级页（21 项日常 + 3 项开发者），
> 增加开发者软锁、平板内配置模型服务与在线语音（密钥只回尾号）、运行日志与脱敏诊断包。
>
> v0.5 M2 补充：最右面板栏（60px）+ 右列（352px）；「家」为 builtin 面板，下载插件经
> `ui.panel` / `ui:panel` 进栏；启停、空态、失败隔离、上次面板记忆；控制台入口收到栏底。
>
> v0.5 M3 补充：控制台标签收敛到 `lifecycle`（异步竞态隔离 / 清理回收），设置的服务端配置
> 面板收敛到 `service-config`；修复保留清理文案、备份恢复缺少校验、市场地址闭包、健康检查
> 跨源失败等缺陷。

| # | 指南步骤 | 状态 | 落点与说明 |
| --- | --- | --- | --- |
| 1 | 工程脚手架、运行环境与授权 | ✅ | Web 界面 + Android 外壳 + Node 服务端；Cubism Native SDK 已接入（NDK 27.2 + CMake 3.22.1），Porcupine / WasmEdge Android 等待对应产物 |
| 2 | WebSocket 通信协议与事件结构 | ✅ | `web/src/core/protocol.js`、`server/bridge/index.mjs`，上行 5 类 / 下行 5 类，含心跳与重连 |
| 3 | `:core-common` 公共基础 | ✅ | `protocol.js`、`bus.js`、`client.js`；事件实体与序列化 |
| 4 | `:core-bus` 事件总线 | ✅ | `core/bus.js`；UI/设备/插件共用 Store 与事件派发 |
| 5 | `:app-shell` 应用壳 | ✅ | Android 外壳：TextureView 原生渲染 + 透明 WebView、沉浸式、常亮、返回拦截、本地资源服务、JNI 桥；设备所有者可一键进入 Lock Task（需 adb 设置） |
| 6 | `:voice` 语音模块 | ◐ | 已加 RECORD_AUDIO 运行时授权与原生 AudioVad；说话后释放麦克风再走 ASR；无 Porcupine 唤醒词与真实 PCM |
| 7 | `:live2d` 虚拟形象 | ✅ | **Cubism Native SDK 5-r.5** 渲染（OpenGL ES），嘴型/情绪/参数/点击经 JNI；浏览器仍用 Web 运行时 |
| 8 | `:home` 智能家居 | ✅ | 设备目录、能力/在线校验、场景、增删设备、传感器实体上行、时序采样 |
| 9 | AstrBot `android_bridge` 适配器 | ✅ | `server/bridge/index.mjs`：协议、风险确认、插件工具转发、管理端 RPC、Agent 接入 |
| 10 | 原型端到端联调 | ✅ | `demo.night` / 市场包 / 告警 / 高风险确认均已跑通；截图见 `docs/screenshots` |
| 11 | `:core-storage` 持久化 | ◐ | IndexedDB 存储层（设备/对话/审计/时序/规则/插件/配置），含 schema 与迁移；Android 侧为 WebView 同源存储，非 SQLite |
| 12 | `:voice` 音频链路增强 | ◐ | 原生能量 VAD 端点检测、单路占用、电平反馈；本地系统 TTS（可跳系统语音设置装包、返回自动刷新音色）与在线音色（OpenAI 兼容合成）双链路，在线失败自动回退；双路 ASR 与真实 PCM 嘴型未接 |
| 13 | `:home` 时序、告警、高危确认 | ✅ | 时序聚合/保留、告警 DSL（for/冷却/级别）、高风险二次确认与 `risk_confirm` |
| 14 | `:ui-engine` 动态 UI 基础版 | ✅ | `core/ui-engine.js`，10Hz 节流、bind/action/history 解析、越权节点拒绝 |
| 15 | `:web-admin` 局域网后台 | ✅ | Basic + CSRF + Origin + 限流；设备/插件/告警读写；插件上传后经 WS base64 下发安装（已实测）；配置/信任公钥仍以服务端为准 |
| 16 | AstrBot Agent 能力补齐 | ✅ | `server/agent/index.mjs`：LLM 路由、Function Calling、5 轮/5s、记忆检索、`tool_audit`、规则兜底 |
| 17 | `:plugin-runtime` 运行时与签名 | ◐ | ZIP 解析、路径穿越/大小/文件数限制、ECDSA P-256 + SHA-256、版本与生命周期；WASM 用 Worker+超时，未做 fuel 计量 |
| 18 | 权限控制器与资源限制 | ✅ | 权限 scope/range、16MB 内存、500ms 超时、崩溃计数自动禁用、未签名限制 |
| 19 | `:ui-engine` 完善 | ✅ | table/chart/select/colorpicker/group/input、visibleWhen、滑块提交策略 |
| 20 | 插件市场客户端 | ✅ | `core/market.js`：列表/详情/下载/验签、公钥导入、自定义源 |
| 21 | 市场服务端 API | ✅ | `server/market/index.mjs`：签名包、吊销列表、公钥分发 |
| 22 | 出站白名单与隐私边界 | ◐ | 插件 `net_open` 仅 TLS + 域名范围；系统级出站代理与隐私脱敏策略未全覆盖 |
| 23 | 维护模式、功耗、数据保留 | ✅ | 维护模式降低动效、30 天原始→1 年聚合、导出/恢复/清空 |
| 24 | 审计、记忆管理、断连同步 | ✅ | 服务端审计/记忆接口、重连后设备快照、后台可查 |
| 25 | 全链路联调与压测 | ◐ | 服务端 `selftest.mjs` 47 项 PASS；浏览器 E2E（启动/对话/告警/插件/历史/重载持久化）通过；无 72h 长稳与压力测试 |
| 26 | 内嵌 AstrBot 运行时 | ✅ | `vendor/astrbot/` 内嵌 4.29.4 源码 + `server/astrbot/`：依赖安装/进程监管/崩溃重启/OpenAPI Key 托管/SSE 对话/后台配置；**平板内**经回环 Python 桥以进程内宿主运行（见 ASTRBOT-INPROCESS.md），设备控制仍走本地 Agent |

## 与规范第十一章的安全约定

- 高风险设备（门锁）任何来源都需要屏幕二次确认，Agent 无法绕过。
- 自签名/未签名插件不能控制高风险设备、不能注册 high 风险工具；未签名插件不能申请联网。
- 插件网络仅允许 TLS（https/wss）且域名在授权范围。
- 后台密码 scrypt 哈希、登录失败 5 次锁 5 分钟、CSRF 令牌 + Origin/Host 校验、会话 Cookie HttpOnly、配置敏感字段脱敏。
- 出站白名单：插件声明域名 + 用户配置的插件源/云服务，其余拒绝。

