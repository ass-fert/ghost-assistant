# 幽灵 · AI 管家 v0.5 改造方案

> 状态：M0 止血、M1 可用、M2 面板契约已落地；触摸互动增强 / 技能层 / M3 待开工
> 基线：`v0.4.0`（commit `e450990` + 工作区未提交改动）
> 验证基线：`npm test` = 边界检查 + 58 项单元/安全 + 38 项集成，全部通过
> 关联文档：[ARCHITECTURE](ARCHITECTURE.md) · [MODULES](MODULES.md) · [SECURITY](SECURITY.md) · [COVERAGE](COVERAGE.md)
> 修订：2026-11-29 导航固定分工（右列面板 + 最右面板栏），见 D6/D7 与 §6.2

## 0. 一句话结论

v0.5 的主线是「把能演示的部分补到能交付」：修掉 3 个已复现缺陷、把设置从 29 项收敛到约 18 项并补上真正缺的配置、加一道开发者软锁。面板宿主与面板栏、触摸互动、技能脚本放在 v0.5.x 递进；市场分类与多协议接入放到 v0.6，因为它们是平台化改造，前提是先把三条扩展契约立住：**面板契约、设备适配契约、资源包契约**。

## 1. 背景

### 1.1 三条产品判断

1. **平板是家庭共享设备**，主人通过开发者锁做软隔离。锁的目标是防误触、防乱改，不是防入侵。
2. **产品最终形态是平台**：可扩展的面板、可交易的资源、可接入的设备、可脚本化的行为。
3. **v0.5 的首要产物是契约而不是功能**：功能可以少，契约不能歪。否则每个新诉求都会再长出一条一次性路径（现在风险等级已重复实现 4 次、导航已有 3 个入口）。

### 1.2 已定决策

| # | 状态 | 决策 | 含义 |
| --- | --- | --- | --- |
| D1 | 已定 | 共享平板 + 主人软隔离 | 开发者区需要口令；日常使用不要求任何身份 |
| D2 | 已定 | 口令 `admin123` 先只做客户端校验 | 不引入服务端 owner token；后续替换不改变 UI |
| D3 | 已定 | 安装模型 / 插件 / 市场包**不需要**解锁 | 安装入口保留在控制台与设置·外观，家人可用 |
| D4 | 已定 | 后台密码、TOKEN 明文永不经过平板 | 后台与桥的凭证不进入设置界面 |
| D5 | 默认执行 | 未签名插件开关（devmode）保持现状 | 仍在控制台·插件页，与安装能力一起开放；评审可改 |
| D6 | 已定 | 最右面板栏做「面板快捷」，家为自带面板 | 右列 352px 承载当前面板；家随包发布、可停用/启用、不可卸载、不进信任链与沙盒；对话保持左下，不随面板切换 |
| D7 | 已定 | 设置留顶栏，控制台入口进面板栏底部 | 顶栏只留连接与设置；控制台仍是全屏 7 标签，不把标签复制进栏 |
| D8 | 已定 | 插件分自带 / 下载，共用一条面板栏 | 两者都可停用 / 启用；自带不可删除，下载可卸载；停用只从栏隐藏，保留配置与数据 |

### 1.3 不在本方案范围

- TypeScript / 打包器迁移（等代码量或协作人数触发，见 §8）
- 服务端 owner 权限体系（D2 的后续演进）
- 远程访问、TLS 终止、跨网部署
- AstrBot 深度集成（保持「可托管子运行时」定位）

## 2. 已知缺陷与工程债

### 2.1 P0：已复现，建议 M0 立即修

| 缺陷 | 位置 | 现象 | 建议修法 |
| --- | --- | --- | --- |
| 插件工具失败路径抛 `ReferenceError` | `web/src/core/plugins/manager.js:356` | catch 块引用了不存在的 `id`，真实错误（Worker / wasm 崩溃）被覆盖，`throw err` 走不到 | 改为 `id: record.id` |
| 畸形 URL 打挂静态服务 | `server/serve.mjs:28` | `decodeURIComponent` 在 try 之外，`/%E0%A4%A` 一条请求即让进程退出 | 解析包 try/catch；路径包含性改用 `path.relative` |
| `net_open` 域名白名单永远不通过 | `web/src/core/plugins/manager.js:395` | 初检用 `args.host`，而调用方传的是 `args.url`；`manager.js:422` 的复核成为死代码 | 先 `new URL(args.url)` 再检查，并给 fetch 加超时与响应上限 |

### 2.2 P1：一致性

| 问题 | 位置 | 影响 |
| --- | --- | --- |
| 风险等级 4 处实现，3 处用 `includes('lock')` | `server/bridge/index.mjs:110`、`server/bridge/session.mjs:166`、`server/devices/index.mjs:52`；权威实现 `server/devices/index.mjs:31` | `clock_living_01` 一类 id 会在客户端被判高风险、在 Agent 侧不会 |
| `sendRpc` 永远发给第一个在线会话 | `server/bridge/index.mjs:138` | 接第二台平板后，后台 RPC 会落到错误的设备 |
| 后台会话表只增不删 | `server/admin/auth.mjs:16`、`server/admin/auth.mjs:102` | `/api/csrf` 每次 Basic 登录新建一条会话；Basic 认证接受任意历史会话的 CSRF |
| 插件 host 能力未接线 | `web/src/core/plugins/runtime.js:40` | `host_call` 恒为 `() => 0`，`hostCall` 全仓无调用方；SECURITY.md 中的权限控制器目前空转 |
| 隐藏参数传递 | `server/agent/index.mjs:127`、`server/agent/index.mjs:148` | `_lastUserText` 用实例字段传参，当前无 `await` 间隙才安全，属易碎写法 |

### 2.3 工程基线

| 项 | 现状 | 建议 |
| --- | --- | --- |
| 静态检查 | 无；web 端零构建，`no-undef` 类问题只能靠运行期暴露 | 引入 ESLint（`no-undef` / `no-unused-vars`），CI 增加一步 |
| 单测发现 | `test:unit` 是硬编码文件清单（`package.json:16`） | 改为 `node --test "tools/*.test.mjs"`（已验证可跑满 58 项） |
| 插件测试 | 只覆盖 `verify.js`；`callTool` / `hostCall` 无用例 | 补错误路径、崩溃 3 次禁用、自签名高风险拒绝 |
| 浏览器 E2E | `tools/e2e.mjs:6` 硬编码 Windows Edge 路径，CI 跑不了 | 改 `BROWSER_PATH` 或引入 Playwright，把 smoke 纳入 CI |
| 文档数字 | ARCHITECTURE.md:109、COVERAGE.md:8、README.md:302 写「48 项」，实际 58 项 | 统一为 58，或改为自动生成 |
| 第三方源码 | `vendor/astrbot` 862 文件 / 26.6MB，`git status` 显示未跟踪，但 README 声称内嵌 | 入库（补 AGPL 声明）或改为 submodule / 下载脚本 |
| 运行时数据 | `server/data` 已 614MB（venv 为主），默认位于源码树 | 默认改到 `%LOCALAPPDATA%\Ghost` / `$XDG_DATA_HOME` |
| 令牌落盘 | `wsUrl` 含 token 并写入 localStorage（`web/src/app/settings.js:16`） | 拆成地址 + 令牌，令牌掩码显示 |

## 3. 角色与权限模型

| 层级 | 内容 |
| --- | --- |
| 开放（家人） | 聊天、设备控制、场景、语音、控制台全部标签、模型导入、插件/市场安装、devmode |
| 解锁（主人） | 开发者参数、调试工具（触发告警 / 重连 / 导出设置 / 恢复默认 / 清空数据）、运行日志 |
| 不在平板 | 服务端后台密码、TOKEN 明文、市场私钥 |

说明：

- 这道锁是**软锁**。它挡的是误触和乱改，挡不住能读客户端代码或直接连桥的人；文档与界面文案都应这样表述，避免给出错误的安全感。
- 已知的旁路：设置页的 `wsUrl` 明文包含 token，拿到平板即可绕过 UI。若要收紧，先做「地址与令牌分离 + 令牌掩码 + 重新配对」，再谈服务端 owner 权限。

## 4. 开发者锁规格

### 4.1 目标

把设置底部的 `<details id="dev-options">` 换成一道门；解锁后原地恢复完整开发者区。解锁状态只存在于内存，刷新页面或重启 App 即复位。

### 4.2 状态机

```
locked ──点「解锁」──> 输入中 ──密码对──> unlocked ──点「锁定」──> locked
   ↑                      │
   └──── 关闭/重开设置 ────┘（保持当前状态）
   刷新页面 / 重启 App ──> locked（无持久化）
```

- 连续错误 3 次 → 冷却 60 秒；冷却期间输入禁用、按钮显示剩余秒数；成功一次清零。
- 冷却状态存放在控制器内，跨「关闭设置再打开」保持，避免关掉重开绕过等待。
- 提供一个 `RELOCK_ON_CLOSE` 常量，默认 `false`；想要更严时一行改为 `true`。

### 4.3 界面

锁定时只渲染这一块（替换整个开发者区）：

```html
<section class="dev-lock">
  <div class="dev-lock-row">
    <span class="dev-lock-icon">🔒</span>
    <div>
      <strong>开发者选项</strong>
      <small>参数、调试工具与运行日志需要密码</small>
    </div>
    <button class="btn" data-dev-unlock>解锁</button>
  </div>
  <form class="dev-lock-form" hidden>
    <input type="password" inputmode="text" autocomplete="new-password"
           placeholder="输入开发者密码" enterkeyhint="go" />
    <button class="btn" type="submit">进入</button>
  </form>
  <p class="dev-lock-error" hidden>密码错误，还可尝试 2 次</p>
</section>
```

解锁后：

```html
<div class="dev-banner">
  开发者模式已开启 · 刷新页面或点右侧「锁定」即关闭
  <button class="btn" data-dev-lock>锁定</button>
</div>
<details class="dev-options" open> …原有全部内容… </details>
```

### 4.4 交互细节

| 项 | 规则 |
| --- | --- |
| 展开 | 点「解锁」才出现密码框并自动聚焦，不一进设置就显示 |
| 提交 | `Enter` 提交；`trim()` 后比较，大小写敏感；空输入不计入失败次数 |
| 失败 | 输入框红边 + 300ms 抖动 + 文案「密码错误，还可尝试 N 次」 |
| 冷却 | 第 3 次失败后 60 秒倒计时，期间按钮禁用 |
| 成功 | 清空输入、原地替换 DOM（不整页重渲染，避免滚动跳动） |
| Esc | 密码框打开时先收起表单；表单关闭时 Esc 才关设置弹层 |
| 软键盘 | 表单展开后 `scrollIntoView({ block: 'center' })`，需真机验证 IME 遮挡 |
| 持久化 | 不写 localStorage、不写 settings、不打日志 |
| 密码来源 | 仅写入 README 的「开发者选项」小节，界面不留任何提示 |

### 4.5 代码形态

| 文件 | 改动 |
| --- | --- |
| `web/src/ui/dev-lock.js`（新增） | `DEV_PIN`、`lockedHtml()`、`bannerHtml()`、`createDevLock({ now })`；`verifyPin` / `recordFailure` / `cooldownLeft` 拆为纯函数，时钟可注入 |
| `web/src/ui/settings-sheet.js` | `render()` 按状态二选一；新增 `bindDevLock()`；`bindDeveloper()` 只在解锁后执行；开发者区 HTML 抽成纯函数 `developerSectionHtml(settings)` 供测试 |
| `web/styles.css` | `.dev-lock-row`、`.dev-lock-form`、`.dev-banner`、`dev-shake` 动画，约 20 行 |
| 不动 | `main.js`、`settings-schema.js`、`dev-controls.js`、服务端 |

> 落地说明（2026-11-29）：实际拆分为 `web/src/ui/settings/`（`index` / `dev-lock` / `fields` /
> `connection` / `assistant` / `appearance` / `advanced` / `developer` / `log-view` / `navigation`），
> 原 `settings-sheet.js` 与 `dev-controls.js` 已删除；字段统一用 `data-setting` 标记。

### 4.6 测试

- `verifyPin` / `recordFailure` / `cooldownLeft` 纯函数单测（注入时钟，不真等 60 秒）。
- 默认状态断言：渲染结果不含任何 `data-dev` 字段。
- 解锁后断言：字段数量与 `sectionsOf('developer')` 一致。
- 现有 `tools/settings-ui.test.mjs` 依赖「默认渲染包含开发者字段」，需同步改造为测试纯函数。

### 4.7 不做

- 不把 `admin123` 与服务端 `ADMIN_PASSWORD` 混用（生产模式校验会直接拒绝）。
- 不在平板显示、导出或记录口令。
- 不合并控制台的 devmode 开关（D5）。

## 5. 设置重构

### 5.1 诊断

| 问题 | 具体 |
| --- | --- |
| 分区混了导航 | 「控制台」区只是 3 个跳转按钮，而控制台有 7 个标签 |
| 分区混了系统页 | 「设备权限」是 7 个按钮的墙，浏览器下无意义 |
| 内容混进设置 | 形象切换 + ZIP 导入在「对话与形象」里，属于内容管理 |
| 开发者区是滑杆墙 | 24 项全平铺，其中 17 项是实现细节（心跳、沙盒超时、模拟播报毫秒数） |
| 该有的没有 | API key、音色/语速、字幕字号、免打扰、主题、关于/版本、AstrBot 状态 |

### 5.2 目标结构（29 项 → 约 18 项）

```
设置
├─ 连接        服务器地址 · 访问令牌(掩码) · 连接状态 · AstrBot 徽标
├─ 助手
│   ├─ 语音    唤醒方式 · 识别语言 · 麦克风灵敏度 · 音色 · 语速 · 音量
│   └─ 对话    自动播报 · 字幕 · 字幕字号 · 免打扰时段
├─ 外观        形象选择 · 导入模型 · 主题 · 屏幕常亮 · 维护模式
├─ 高级        网络(预设) · 数据保留 · 插件沙盒 · 清空/导出
└─ 开发者 🔒   形象微调 · 调试工具 · 运行日志
```

### 5.3 现有字段处置

| 字段 | 处置 | 说明 |
| --- | --- | --- |
| `simulateCharMs` `simulateMinMs` `simulateMaxMs` | 删 | 兜底实现细节，改为固定策略（无 TTS 时按字数 × 80ms） |
| `maintenanceDamping` | 并 | 并入「维护模式」预设 |
| `avatarScale` | 并 | 改为「小 / 中 / 大」三档 |
| `alertsTickMs` | 删 | 固定 5s |
| `sensorIntervalMs` | 并 | 并入「演示传感器」开关 |
| `sandboxTimeoutMs` | 并 | 固定 800ms，或并入「插件性能」预设 |
| `reconnectBaseMs` `reconnectMaxMs` `heartbeatMs` `watchdogMs` | 并 | 收成「网络预设：稳健 / 快速 / 弱网」，仅保留 `connectTimeoutMs` |
| `lineGapMs` | 删 | 并入语速 |
| `micLevelThreshold` `asrLang` | 移 | 开发者 → 助手·语音 |
| `blink` `idleAmplitude` `mouthGain` | 移 | 留在开发者·形象微调 |
| `rawRetentionDays` `aggregateRetentionDays` `pruneOnStart` | 移 | 高级·数据 |
| `wsUrl` | 拆 | 「服务器地址」+「访问令牌」，令牌显示 `••••3f2a` |
| `autoSpeak` `subtitles` `voiceWatch` `maintenance` | 移 | 助手·对话 / 助手·语音 / 外观 |

结果：开发者区 24 项 → 约 8 项，其余进入「高级」或预设。

### 5.4 新增字段

| 优先级 | 字段 | 归属 | 说明 |
| --- | --- | --- | --- |
| P1 | `llmBaseUrl` `llmKey` `llmModel` | 助手 · 模型服务 | 含「测试连接」与状态提示（未配置 → 规则兜底） |
| P1 | 免打扰起止 | 助手 · 对话 | 默认 22:00–07:00，只留字幕不播报 |
| P1 | 日志页 | 开发者 | 环形缓冲 + 过滤 + 复制诊断包 |
| P2 | 音色 / 语速 / 音量 | 助手 · 语音 | 系统 TTS voice 列表 |
| P2 | 主题 / 字幕字号 / 屏幕常亮 | 外观 | 平板日常 |
| P3 | 关于 / 版本 / 第三方许可 | 底部 | AGPL 声明入口 |
| P3 | 服务端引擎、AstrBot 状态 | 连接 | 只读摘要 |

### 5.5 交互形态

- **列表 → 二级页**：一级 5 行（图标 + 标题 + 当前值摘要，如「语音 · 中文 · 1.0×」），点进二级页，顶部可返回。
- 每组标题下注明「立即生效 / 需重连 / 重启生效」。
- 危险操作（清空数据、恢复默认、退出开发者）固定在底部红色区。
- 权限从 7 个按钮改为状态卡（✔ 麦克风 ✔ 通知 ✖ 悬浮窗）+「管理全部权限」，仅 Android 显示。
- 「控制台」入口移出设置：M1 暂由顶栏图标承载，M2 面板栏就绪后固定到栏底（带未读告警角标）。

### 5.6 迁移

- `SETTINGS_VERSION` 2 → 3，用于标记结构变化；`normalizeSettings` 继续丢弃未知字段，老 localStorage 残留值无害。
- 被删除字段的旧值在读取时忽略，不报错；导出文件若带旧字段，导入时同样丢弃。
- 需要一次「字段 key 不变」的校验：`wsUrl` 拆分时新增 `wsToken`，`wsUrl` 保留但去掉 token 部分。

### 5.7 受影响的测试与文档

- `tools/settings-ui.test.mjs`：断言从「覆盖 schema 全部字段」改为「按新结构分组、开发者字段数」。
- `README.md` 的「8 个模块 24 项参数」、`docs/COVERAGE.md` 对应项、`settings-schema.js` 头部注释。
- 新增设置字段时同步 `defaultSettings` 测试（已有）。

## 6. 七条功能诉求评估

| # | 诉求 | 现状 | 判断 | 版本 | 粗略工作量 |
| --- | --- | --- | --- | --- | --- |
| 1 | 右侧栏 + 设备管理作为自带插件 | 右侧「家」卡 338px、左下 dock、全屏控制台 7 标签、插件全屏页；无面板栏 | 最右面板栏做导航、右列做面板宿主；家改为第一个 `builtin` 面板；下载面板同契约、独立加载路径 | v0.5.x（M2） | 4–5 人日 |
| 2 | 界面输入 API key | 仅环境变量（`server/config.mjs:75`） | 开箱可用最大卡点，优先级最高；key 只进服务端，平板只显示尾号 | v0.5 | 1–2 人日 |
| 3 | 市场分类（模型/声音/动作/功能） | 市场只收纯 UI 插件（`manager.js:209`）；列表项无 `type`/`category`（`catalog.mjs:178`） | 不是加分类，是加包格式；声音与动作现实上不可行 | v0.6 | 5–8 人日 |
| 4 | 触摸互动 | `live2d_tap` 已有基础回路（`session.mjs:189`）+ 原生 pointerdown | 应本地先行；价值在分区命中与记忆，不在多接协议 | v0.5.x | 1–2 人日 |
| 5 | WiFi / 蓝牙多协议 | 设备目录硬编码；依赖只有 `ws`；Android 只有蓝牙权限声明，无 BLE API | 唯一改架构项；先做一个 adapter（MQTT/HA），蓝牙单列 | v0.6 | 5–10 人日/协议 |
| 6 | 脚本提流畅度、省 token | 已有 `agent/intent.mjs` + `runRules` 兜底 | 应做成可解析的技能层，不是 if-else 墙；需度量 LLM 跳过率 | v0.5.x | 3–5 人日 |
| 7 | 开发者运行日志 | `createLogger` 无人调用；后台 300 条环形缓冲；平板无日志 | 先统一事件 schema 与出口，再加页面；「复制诊断包」价值最高 | v0.5 | 1–2 人日 |

### 6.1 需要展开的四条

**面板栏（1）**
导航不再靠「多加一个入口」解决，而是固定分工：**最右 60px 面板栏**负责常驻快捷，**右列 352px** 承载当前面板，**左下对话**保持原位、不随面板切换，**全屏控制台**继续负责深度管理。控制台只把入口固定到栏底（带告警角标），不把 7 个标签复制进栏；设置留顶栏。

「家」改为第一个 `builtin` 面板：随包发布、可停用/启用、不可卸载、不进信任链与 WASM 沙盒；下载面板同样可停用/启用，也可卸载。两者共用同一条面板栏，只有删除能力不同；停用只是从栏隐藏，配置与数据保留。下载面板通过 manifest 的 `ui.panel` 元数据（`ui` 下的 `panel`）与 `ui:panel` 权限进栏，渲染走 ui-engine。两者共用 host、ctx、权限口径与生命周期，但**不统一渲染实现**——家保留现有命令式 DOM（`device-panel.js`），下载用 JSON schema，避免为契约推倒已调好的增量同步。1280 下 60 + 352 + 18 间距，舞台保留 ≥ 850；≤1100 收成浮层开关 + 覆盖式 320 面板，不压缩舞台。契约与验收见 §6.2；布局示意见 [16-panel-rail-1280.png](screenshots/16-panel-rail-1280.png)（源：[nav-panel.html](mockups/nav-panel.html)）。

**市场分类（3）**
manifest v2 增加 `kind: plugin | model | voice | motion`，每种有自己的校验与安装路径。功能插件沿用现有 WASM 流程；人物模型是资产（体积、原生加载、版权）；**声音**在 WebView 架构下无落点（系统 TTS 装不了包），除非引入本地 TTS 运行时；**动作**与模型骨骼绑定，跨模型基本不可通用，更适合做内置动作库。建议 v0.6 只做 `plugin` + `model` 两类验证契约；市场必须带 `license` 字段与下架机制。

**多协议（5）**
分层固定为 `adapter → device registry → command bus → agent`，AI 只看到统一能力（on/off/brightness/temperature/lock）。WiFi 类（MQTT / HA REST）在 Node 侧；蓝牙必须在 Android 原生侧实现，需要扩 `ShellBridge`。真正的工作量在发现、配对、凭据、离线判定，约为协议层的 3–5 倍。安全上要重新决定：服务端直连 BLE 后，「一切命令经平板确认」的假设不再成立。

**技能脚本（6）**
定义为「确定性技能层」：意图 → 槽位 → 计划 → 执行，未命中才交给 LLM。技能描述需可解析（触发词 / 槽位 / 步骤 / 风险），参照告警 DSL 的 parser + 单测模式。必须加「LLM 调用被跳过次数/占比」指标，否则「省 token」只是感觉。脚本不得绕过高风险确认，失败要能回退 LLM（现有 `handleUtterance` 已是该结构）。

### 6.2 面板契约与面板栏规格（v0.5.x / M2）

#### 6.2.1 三层结构

| 层 | 内容 | 约束 |
| --- | --- | --- |
| 全局层 | 舞台、顶栏、左下对话、确认框 / toast | 面板切换不重建；对话永远可用 |
| 面板层 | 右列 352px 全高，当前面板 | 只换内容区不换外框；单面板失败隔离 |
| 导航层 | 最右 60px 面板栏 | 常驻；自带在前、下载在后；按启停过滤，可滚动 |

尺寸：1280×800 → 栏 60 + 列 352 + 间距 18，舞台约 850；≤1100 → 栏收成浮层开关，面板 320 覆盖，舞台不压缩。触控目标 46×54，栏内文字 2–3 字，不旋转 90°。

栏放最右而不是左侧：控制台已有左侧标签列，两条竖向导航分居两侧，空间语义不打架；右手持握时也离拇指更近。窄屏不保留常驻栏，避免和面板抢宽度。

布局示意：[16-panel-rail-1280.png](screenshots/16-panel-rail-1280.png)；源文件 [nav-panel.html](mockups/nav-panel.html)。图里的场景 / 能耗 / 安防是目标态，M2 只落「家」与 1 个下载 demo（§6.2.6）。

#### 6.2.2 面板接口

```js
{ id, title, icon, order, source: 'builtin' | 'downloaded',
  async mount(ctx) -> { el, update?, destroy? }, badge?(ctx) }
```

- `builtin`：随包发布（家，后续场景 / 能耗 / 安防），可停用 / 启用、不可卸载，非沙盒；放在 `web/src/ui/panels/*.js`，通过 `ctx` 使用 `store` / `home` / `actions`，不直接 import app 层。
- `downloaded`（下载 / 市场安装）：`ui_page` 插件，可停用 / 启用 / 卸载；manifest 增加 `ui.panel` 元数据（`icon` / `order`）与权限 `ui:panel`；`mount()` 内部是 `renderUiPage(await manager.getUiSchema(id), uiCtx)`。schema 按 352 宽设计，`renderUiPage` 不假定整页宽度；全屏只是展开态。
- 未声明 `ui.panel` 的 `ui_page` 仍走全屏页，不进栏；避免所有插件都来抢栏位。
- 启停状态由 host 管理（下载面板复用 `record.enabled`，自带面板另存 config），不写进面板定义；停用只是从栏隐藏，不销毁数据。
- 自带面板不进安装 / 信任链，但与下载面板共用 `Panel` 视图、栏位与启停逻辑；管理页同列一张表，只差删除按钮。
- `ctx` 由 host 统一注入 `{ store, home, actions, toast, can }`；下载面板适配器再转成 ui-engine 的 `uiCtx = { getDevice, listDevices, can, onAction, history, toast }`。
- 下载面板只通过 `onAction(address)` / `can(address)` 访问能力，不把 `store` / `home` 对象交给 schema；`ui:panel` 只决定能否进栏，不替代 `device:control` 等数据权限。
- `mount` 抛错只影响本面板：host 捕获后渲染错误卡，栏位保留、可停用或重试。

#### 6.2.3 面板栏规则

- **一条栏**：自带在前、下载在后，用分隔线分组；点按切换、停用后隐藏的交互完全一致，不出现第二套导航。区别只有删除：自带不可删，下载可卸载。
- 排序：builtin 按 `order`，下载面板按安装序；下载面板上限 6，超出进「更多」。
- 启停：所有面板都可停用 / 启用；停用即从栏隐藏，配置与数据保留，重新启用回到原顺序；未签名插件仅 devmode 出现并带角标。
- 兜底：记住上次面板；若被停用则切到下一个可用；全部停用时右列显示空态 +「打开面板管理」，栏底控制台始终可达。
- 停用与恢复入口统一放在控制台·插件页；M2 不做栏内长按编辑与拖拽排序。
- 底部固定「控制台」入口并显示未读告警数；设置留顶栏（D7）。
- 文案：对家人说「关闭 / 使用」（内部状态 `enabled`），不说「插件」；「插件」留给安装与市场语境。

#### 6.2.4 与现有入口的边界

| 现有 | 处置 |
| --- | --- |
| 右列「家」卡 | 迁为 builtin 面板，DOM 与增量同步保留，视觉基本不变；可关闭 / 使用 |
| 左下 dock | 保持原位；切面板不隐藏；控制台打开时沿用现有覆盖行为 |
| 控制台 7 标签 | 保持全屏；「设备」只做配对 / 风险 / 重命名，日常开关归「家」 |
| 插件全屏页 | 改为面板的「展开」模式；M2 可先保留旧入口兼容 |
| 顶栏控制台图标 | 移除，改栏底入口 |
| 面板开关 | 控制台·插件页统一列出「自带 / 已下载」；停用的也在列表里，可恢复；自带只有「关闭 / 使用」，下载另有「卸载」 |
| 设置 | 留顶栏，不进栏 |

#### 6.2.5 改动文件

| 文件 | 改动 |
| --- | --- |
| `web/src/ui/panel-host.js`（新增） | 栏 + 列容器、面板注册表、切换、启停、空态、失败隔离、last panel 持久化 |
| `web/src/ui/panels/index.js`（新增） | builtin 面板注册表（id / icon / order / 默认 enabled），不含下载面板 |
| `web/src/ui/panels/home.js`（新增） | 承接原 `home-panel` 的 header / device-list / scene-row，包装成 builtin 面板 |
| `web/src/ui/index.js` | 装配 host；移除 home-panel 直连 |
| `web/src/main.js` | `createUI` 传入 `plugins` 与 `db`，供 host 读下载面板、持久化启停 |
| `web/index.html` | 右列容器 + 面板栏骨架；移除固定定位的 `home-panel` 区块 |
| `web/src/core/plugins/manager.js` | 校验 `ui.panel` 元数据；提供 `listPanels()` |
| `web/src/core/plugins/permissions.js` | `SCOPES` 增加 `ui:panel` |
| `web/src/pages/console/plugins.js` | 「自带 / 已下载」两组；自带只有关闭 / 使用，下载另有卸载；全屏页保留为展开 |
| `web/styles.css` | 面板栏 / 列布局、≤1100 覆盖式、错误卡 |
| `docs/MODULES.md`、`docs/ARCHITECTURE.md`、`tools/boundary.mjs` | 新模块的分层声明与边界检查 |
| `tools/*.test.mjs`、`tools/smoke.mjs` | host 单测、manifest 校验、失败隔离、布局 smoke |

> 落地说明（2026-11-29）：实际新增 `ui/panel-host.js`、`ui/panels/{index,home,downloaded,rail}.js`、
> `ui/plugin-actions.js`、`pages/console/panels.js`；`ui/device-panel.js` 改为接收 root，供 home
> 面板复用。下载 demo 复用 `web/plugins/demo-night.zip`（`ui.panel` + `ui:panel`），
> 重签名脚本 `tools/make-demo-plugin.mjs`。

#### 6.2.6 M2 范围

只做：host + 家（builtin）+ 1 个下载 demo + 面板栏；自带 / 下载的关闭、使用、空态与恢复入口；同时移除顶栏控制台图标，入口收到栏底。场景 / 能耗 / 安防面板、拖拽排序、多面板并排、面板内 tab 均不做，留到 M3 之后；原「插件全屏页」先保留，避免一次改两条路径。

## 7. 里程碑

| 里程碑 | 内容 | 依赖 | 验收 |
| --- | --- | --- | --- |
| **M0 止血**（约 1 天） | 3 个 P0；ESLint；`test:unit` 改 glob；补 `callTool` 测试 | 无 | `npm test` 全绿 + 新增用例通过；`eslint` 0 error |
| **M1 可用**（约 3–4 天） | 开发者锁；设置 IA 重排；API key；运行日志页 | M0；§5.2–5.6 | 新用户不碰环境变量即可配好 key 并对话；家人无法修改开发者参数 |
| **M2 扩展**（约 8–12 天） | 面板宿主 + 面板栏（家 builtin、下载面板）；触摸互动增强；技能层 | M1；§6.2 面板契约 | 面板栏可切换面板且对话不断；下载面板可进栏；技能命中率与 LLM 跳过率有数据 |
| **M3 生态**（v0.6） | manifest v2（先 plugin + model）；设备 adapter（先 MQTT/HA） | M2；契约评审 | 安装一个外部模型包；一台真实设备可被 AI 控制并确认 |

### 7.1 验收清单

**M0**
- [x] `web/src/core/plugins/manager.js` 错误路径抛真实错误，且有单测覆盖
- [x] 畸形 URL 不再导致进程退出，且有单测或 smoke 覆盖
- [x] `net_open` 域名权限按实际 URL 校验
- [x] `npm run test:unit` 用 glob 跑满 58 项以上
- [x] ESLint 在 CI 中执行

**M1**
- [x] 设置默认锁定；输错 3 次进入 60 秒冷却；刷新后重新锁定
- [x] 开发者区字段数 = `sectionsOf('developer')`；`developerSectionHtml` 有单测
- [x] 设置一级页 ≤ 5 行；无「控制台」与「设备权限」墙
- [x] API key 可在平板填写、状态可见、未配置时提示规则兜底
- [x] 日志页可过滤、可复制诊断包（脱敏）
- [x] `npm test`、`node tools/smoke.mjs` 通过

**M2**
- [x] 面板栏 60px 常驻，可切换面板；切面板时左下对话与舞台不重建
- [x] 「家」以 builtin 面板运行，设备字段与现有面板一致，可关闭 / 使用、不可卸载
- [x] 下载面板经 `ui:panel` 权限进栏，关闭 / 使用 / 卸载即时增删；自带与下载共用一栏
- [x] 全部面板关闭时右列显示空态，可从控制台恢复，控制台入口始终可达
- [x] 面板 mount 抛错显示错误卡，栏与舞台不受影响
- [x] 1280 舞台 ≥ 850；≤1100 面板 320 覆盖、栏收浮层
- [x] 控制台仍全屏 7 标签，栏内不复制标签；顶栏图标移除后栏底入口等效可达
- [x] 触摸反馈本地响应 < 100ms，服务端只负责有记忆的台词
- [x] 技能命中时无 LLM 调用，指标可在日志中看到

## 8. 风险与暂缓

| 事项 | 处理 |
| --- | --- |
| 声音市场 | 暂缓。WebView 的 TTS 是系统能力，装不了声音包；除非引入本地 TTS 运行时 |
| 动作市场 | 暂缓。motion3 与模型骨骼绑定，改用「内置动作库 + 参数」 |
| 多协议一次接三种 | 不做。先一个 adapter 跑通 seam，再叠加 |
| 服务端 owner 权限 | 暂缓（D2）。等出现远程访问或多主人需求再启动 |
| TypeScript / 打包迁移 | 暂缓。触发条件：代码量再涨约 30%，或出现第二位长期维护者 |
| `vendor/astrbot` 入库 | 需明确：入库并补 AGPL 声明，或改 submodule + 校验和 |
| 文档计数漂移 | 本次一并修正；长期建议由测试生成数字 |
| 停用全部面板后首屏空白 | 右列空态 +「打开面板管理」；控制台入口常驻；启动回退上次可用面板 |
| 下载面板渲染崩溃拖垮首屏 | host 错误卡隔离；栏位保留、可关闭；舞台不受影响 |
| 面板栏 / 右列挤压舞台 | 1280 预算 60 + 352，舞台 ≥ 850；≤1100 覆盖式，不压缩舞台 |

## 9. 待决问题

1. **API key 放哪**：建议放「助手 · 模型服务」，不解锁；若放开发者区，它成为第一项。
2. **devmode 开关位置**：建议保持控制台·插件页（D5）；若挪进开发者区，签名包仍开放、未签名包需解锁。
3. **主题与免打扰**：建议免打扰进 M1，主题进 M2；若两者都要进 M1，M1 工期 +1 天。
4. **第一个设备协议**：建议 MQTT / Home Assistant REST；蓝牙作为独立里程碑。
5. **`admin123` 是否写进默认文档**：建议只写 README 的开发者小节，并在生产检查中拒绝该值。
6. **自带面板范围**：M2 产品界面先只放「家」与 1 个下载 demo；场景 / 能耗 / 安防是否各占栏位，建议 M3 再定。
7. **下载面板进栏策略**：建议默认进栏、上限 6；若担心家人误装，可默认收进「更多」。

## 10. 变更记录

| 日期 | 变更 |
| --- | --- |
| 2026-11-28 | 初稿：综合代码走查、七条功能诉求、开发者锁与设置重构讨论 |
| 2026-11-29 | 导航固定分工：右列面板（家 = builtin）+ 最右常驻面板栏；对话保持左下；控制台保持全屏、入口进栏底；新增 §6.2 面板契约与 M2 验收 |
| 2026-11-29 | 插件模型定稿：自带 / 下载共用一条面板栏；两者都可关闭 / 使用，自带不可删除、下载可卸载；停用保留配置并补空态恢复 |
| 2026-11-29 | M0/M1 落地：3 个 P0 与 ESLint/glob 单测；设置 v3（一级 5 行、18 项日常 + 3 项开发者）；开发者软锁；平板内配置模型服务（密钥只回尾号）；运行日志与脱敏诊断包；`npm test` = 边界 + ESLint + 135 单元 + 41 集成 |
| 2026-11-29 | M2 面板契约落地：panel-host + 最右 60px 面板栏 + 352 右列；家（builtin）+ 1 个下载 demo；启停 / 空态 / 失败隔离 / 上次面板记忆；控制台入口收到栏底；`npm test` = 153 单元 + 41 集成，smoke 覆盖 1280 与 ≤1100 布局 |
| 2026-11-29 | M2 收口：触摸分区（`web/src/core/touch.js`）+ 本地动作/表情同帧反馈，服务端记忆台词（`server/bridge/touch.mjs`，首次/久别/连戳/分区）；技能层（`server/agent/skills/`：8 条确定性技能、槽位、风险确认、指标与跳过率）；`npm test` = 195 单元 + 41 集成 |
