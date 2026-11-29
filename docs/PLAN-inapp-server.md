# 方案 A：把 Node 服务端搬进 APK

> 状态：**M0/M1 已在模拟器上跑通**——CI 产出 16 KB `libnode.so`，APK 内 Node 线程启动、
> `[ghost] READY` 正常，WebView 零配置连接 `127.0.0.1:8899`，设置里可切换「内置 / 远程」。
> **M2 的 AstrBot 进程内桥也已打通**：Java 侧 `PythonBridgeServer` + Node 侧
> `host/python-bridge.mjs`，设备上 `AstrBot` 以 inprocess 宿主运行、直连对话可用。
> 桌面 `npm start` 模式不回归（boundary / lint / 201 单元 / 41 集成全绿）。

## 1. 一句话结论

能搬，但不能用现成产物：**官方 nodejs-mobile v18 与社区 v22 的 `libnode.so` 都是 4 KB 对齐**，
和本工程 targetSdk 36 的 16 KB 页要求冲突；必须自己构建一条 16 KB 对齐的 `libnode.so`，
其余（服务端代码、组合根、Web 协议）不需要改。

## 2. 为什么可行：依赖面很窄

`server/` 只有 **一个外部依赖 `ws`**，内置模块用量：

| 内置模块 | 次数 | 用途 | Android 可用性 |
| --- | --- | --- | --- |
| `node:path` / `node:url` | 15 / 7 | 路径与 URL | ✅ |
| `node:crypto` | 14 | scrypt 密码、HMAC CSRF、随机数、ECDSA 验签 | ✅（libnode 自带 OpenSSL） |
| `node:fs` | 13 | 数据、市场包、插件落盘 | ✅（仅限应用私有目录） |
| `node:http` + `ws` | 4 | 桥 / 后台 / 市场 / WS | ✅（只绑 127.0.0.1） |
| `node:os` | 3 | 网卡枚举、临时目录 | ✅ |
| `node:zlib` | 1 | 市场 ZIP | ✅ |
| `node:child_process` | 2 | 仅桌面「AstrBot 子进程」与 pip 安装 | ❌ 见 §6.3 |
| `node:sqlite` | 1 | 可选，缺失自动退化 JSON | ✅/⚠️ 见 §6.4 |

结论：没有原生插件、没有 `worker_threads`、没有 `dgram`/`dns` 依赖，属于 nodejs-mobile 的舒适区。

## 3. 实测数据（2026-11-29，本机）

| 产物 | Node 版本 | arm64 `libnode.so` | 是否 strip | LOAD 对齐 | 结论 |
| --- | --- | --- | --- | --- | --- |
| 官方 `nodejs-mobile` v18.20.4 | 18.20.4 | 62.5 MB | 否（含 `.symtab`） | `0x1000` | ❌ 4 KB |
| `OpenFlun` fork v22.23.2 | 22.23.2（full-icu） | 117.8 MB | 是 | `0x1000` | ❌ 4 KB |
| 现有 APK `libpython3.12.so`（Chaquopy） | — | 6.7 MB | 是 | `0x4000` | ✅ 16 KB |
| 现有 APK `libDemo.so`（Cubism，NDK 27） | — | 0.7 MB | 是 | `0x4000` | ✅ 16 KB |
| 现有 APK `libc++_shared.so` | — | 1.3 MB | 是 | `0x4000` | ✅ 16 KB |

**关键含义**：当前 APK 是 16 KB 干净的；塞进一个 4 KB 的 `libnode.so` 会让整包在 16 KB 页设备上
（以及 Google Play 的 16 KB 检查里）直接不合格 —— 这是**回归**，不是可接受的取舍。

`tools/` 里留了检查脚本思路：读 ELF Program Header，逐个 PT_LOAD 看 `p_align`；
NDK 27 对自家 `externalNativeBuild` 产物默认已给 `-z max-page-size=16384`，所以只有 `libnode.so` 需要额外处理。

## 4. 运行时决策

| 选项 | 体积 | 16 KB | 维护成本 | 结论 |
| --- | --- | --- | --- | --- |
| A1 官方 v18 预编译 | 62 MB | ❌ | 低 | 不可发布 |
| A2 社区 v22 预编译 | 118 MB | ❌ | 低 | 不可发布 |
| A3 **CI 自建 nodejs-mobile（Node 22 LTS，关/小 ICU）** | 预计 30–45 MB | ✅ | 中 | **推荐** |
| A4 本机 WSL2 自建 | 同上 | ✅ | 中 | 备选（本机当前无 WSL/Docker） |
| A5 用 Kotlin / Python 重写服务端 | — | ✅ | 高（7.9k 行 + 209 项测试重写） | 不推荐 |

自建要点（写进 CI，不写进本机）：

```text
CFLAGS/LDFLAGS 追加 -Wl,-z,max-page-size=16384
configure 关掉不需要的：--without-intl（或 small-icu）、--without-npm
产出 libnode.so（arm64-v8a / x86_64）+ include/node，按 commit 缓存
构建后跑 check：所有 PT_LOAD p_align == 0x4000
```

体积预算：`--without-intl` 可把 118 MB 压到 30 MB 量级；**arm64 + x86_64 双 ABI 会让 APK 再涨一份**，
建议 release 只带 arm64，x86_64 仅 debug 模拟器。

## 5. 架构（设备内）

```
┌───────────────────── Android App 进程 ─────────────────────┐
│ MainActivity                                                │
│  ├─ TextureView（Cubism Native，已存在）                     │
│  ├─ WebView（透明 UI，AssetServer 提供 http://127.0.0.1）     │
│  │      └─ ws://127.0.0.1:8899/ws?token=…  ← 不再手填        │
│  ├─ NodeRunner（新）：独立线程 libnode，stdout→logcat        │
│  │      └─ server/android-main.mjs → config → createApp     │
│  │            ├─ store  → filesDir/ghost/ghost.db|store.json│
│  │            ├─ bridge → 127.0.0.1:8899                    │
│  │            ├─ admin  → 127.0.0.1:8090                    │
│  │            └─ market → 127.0.0.1:8091                    │
│  └─ Chaquopy（已存在）：AstrBot Python，经 pythonHost 注入    │
└─────────────────────────────────────────────────────────────┘
```

要点：

1. **进程内线程，不是子进程**：nodejs-mobile 的定位就是一个 App 里跑一个 Node 实例；
   Android 10+ 对应用目录 exec 有 W^X 限制，起子进程只会更难。
2. **只绑回环**：`BIND_HOST=127.0.0.1` 已通过 `config.bindHost` 贯通到 bridge/admin/market（本次改动）。
3. **令牌自举**：首次启动生成 48 hex，存 `SharedPreferences`；`ShellBridge.defaultWsUrl()` 返回
   `ws://127.0.0.1:8899/ws?token=…`，前端 `splitWsUrl` 自动拆成地址 + 掩码令牌，设置页不再需要输入。
4. **双模式并存**：设置 → 连接 增加「内置服务 / 远程服务」二选一；远程模式就是今天的局域网行为，
   既是回退路径，也保留「PC 当大脑」的用法。
5. **数据落点**：`filesDir/ghost`（禁止写外部存储）；市场目录 `filesDir/ghost/market`。

## 6. 必须处理的五个缺口

### 6.1 16 KB 对齐

见 §3/§4。验收命令（CI 与发版前都跑）：所有 `lib/**/libnode.so` 的 PT_LOAD `p_align` 必须为 `0x4000`。

### 6.2 ESM 与启动脚本

服务端是纯 ESM（`.mjs`，含顶层 await）。nodejs-mobile 支持 ESM，但入口必须是设备上的真实文件：
`assets/node/nodejs-project/` 里放 `server/` + `node_modules/ws`，启动参数指向 `server/android-main.mjs`。
不会走 `start.mjs`（那是桌面 CLI）。

### 6.3 `child_process` 不可用

nodejs-mobile FAQ 明确：`spawn`/`fork` 在移动端会撞权限。影响两处：

- `server/astrbot/host/process-host.mjs`（spawn Python）——设备上永不使用，改走 inprocess；
- `server/astrbot/installer.mjs` + `exec.mjs`（pip 安装）——设备上禁用。

处理：`ASTRBOT_ENABLED=0` 时 `runtime` 不会走到这两条路径；后台按钮在设备模式隐藏（§6.5）。
静态 `import 'node:child_process'` 本身可加载，不会在启动时炸。

### 6.4 `node:sqlite`

Node 22 的 `node:sqlite` 在部分小版本仍需 `--experimental-sqlite`。两种做法：

- 启动参数带上该 flag（若目标版本需要），失败则 `store/index.mjs` 自动退化 JSON；
- 或设备上直接 `engine: 'json'`：数据量在家庭场景足够，代价是并发写与统计性能。

建议：先用 JSON 落地，M2 再按真实数据量决定是否开 sqlite。

### 6.5 AstrBot 的 Python ↔ Node 桥

`createApp({ pythonHost })` 需要平台层注入一个对象（start/stop/status/logs/chat），
当前这个对象只在桌面 Node 侧存在。设备上要由 `NodeRunner` 注册一个 JNI 回调对象给 Node
（类似 rn-bridge 的 `registerChannel`），或用「Node 起 HTTP loopback，Java 侧转发到 Chaquopy」。

取舍：**M1 先关 AstrBot**（本地 LLM / 规则兜底仍可对话），M2 再决定是否值得做桥；
不做桥也能用「远程 AstrBot」模式。

## 7. 里程碑与验收

| 里程碑 | 内容 | 验收 |
| --- | --- | --- |
| **M0 运行时**（2–3 天） | CI 构建 16 KB `libnode.so`；`NodeRunner` + JNI launcher；Gradle `-PghostNode=on` 开关；logcat 输出 `process.versions` | debug APK 能起 Node 线程；`check_elf_alignment` 全绿；关掉开关时与今天完全一致 |
| **M1 内置服务**（3–5 天） | assets 打包 `server/` + `ws`；`android-main.mjs` 启动；READY 行；WebView 自动连回环；数据落 `filesDir` | 首次启动零输入即可对话（规则/LLM）；杀进程重启后数据仍在 |
| **M2 完整性**（3–4 天） | 设置页「内置/远程」切换；后台 8090 回环可用；插件安装与市场；崩溃自动重启；AstrBot 桥或明确降级 | 插件安装/卸载、告警、历史在设备内闭环；`pit` 内存与启动时间达标 |
| **M3 收口**（2–3 天） | 桌面零回归；体积/启动/内存预算；文档与生产清单；回退开关 | `npm test` + `e2e` 全绿；APK 体积增量可解释；断网可对话（规则） |

本次已完成的 M1 前置件：

- `server/config.mjs` 新增 `BIND_HOST`（默认 `0.0.0.0`，桌面行为不变）；
- `bridge` / `admin` / `market` 接受 `host`，由 `app.mjs` 注入并打印真实监听地址；
- `server/android-main.mjs`：JSON 启动参数 → 生产模式配置 → `createApp`，输出单行 `[ghost] READY {...}`；
- `tools/android-boot.test.mjs`：4 项测试，真起一套回环服务（健康检查、桥鉴权、非法参数）；
- `tools/boundary.mjs`：把 `android-main.mjs` 登记为 `server:entry`。

已完成的 M0 前置件：

- `.github/workflows/andnode.yml`：`workflow_dispatch` 构建 16 KB `libnode.so`，
  产物含 `BUILD-INFO.txt` 与 `SHA256SUMS.txt`，**strip 前后各跑一次对齐门禁**；
- `tools/elf-align.mjs` + `tools/elf-align.test.mjs`（5 项）：读 ELF 程序头判 `p_align`，
  规则与 Google `check_elf_alignment.sh` 一致，`npm run elf-align` 可本地复检；
- 用它复检现状：APK 内 `libpython3.12.so` / `libDemo.so` 均为 `0x4000`，
  两个候选 `libnode.so` 均为 `0x1000`（结论与 §3 一致）。

M0 剩余（需要在 CI 产物落地后做，避免对着假二进制写代码）：

1. ~~`android/app/src/main/cpp/node/node_launcher.cpp`~~：已完成——JNI 入口 + 8 MB 栈线程调
   `node::Start`，stdout/stderr 经 pipe 转到 logcat；只声明导出的 `node::Start`，不 include
   完整的 V8 头文件树（artifact 只带扁平头，绕开 `cppgc/`、`libplatform/` 依赖）；
2. ~~`NodeRunner.java`~~：已完成——首次启动把 `assets/node/` 拷到 `filesDir/nodejs-project`，
   令牌/后台密码随机生成并持久化，构造 argv 与 env；
3. ~~Gradle `-PghostNode=on` 门禁~~：已完成——jniLibs、CMake target、assets 同步、`BuildConfig.GHOST_NODE`；
   ABI 按实际存在的 `libnode.so` 收窄，只有 arm64 时不会去配 x86_64；
4. ~~`MainActivity` 启动 Node 线程~~：已完成；`ShellBridge.defaultWsUrl()` 在没保存过地址时
   直接返回 `ws://127.0.0.1:8899/ws?token=…`。

实测结果（2026-11-29，本机）：

| 项 | 结果 |
| --- | --- |
| `android-node` workflow | success（`libnode-arm64-v22.23.2` 24.1 MB / `libnode-x86_64-v22.23.2` 25.3 MB） |
| `libnode.so` | Node 22.23.2、`--with-intl=none`、p_align 全部 `0x4000` |
| `libghostnode.so` | 链接 `libnode.so`，导出 `Java_com_ghost_assistant_NodeRunner_nativeStart`，`0x4000` |
| `assembleDebug -PghostNode=on` | success，双 ABI APK 170.1 MB |
| `zipalign -c -P 16` | Verification succesful |
| **模拟器运行（API 37 / x86_64）** | `[ghost] READY {"store":"sqlite","node":"v22.23.2","intl":"no"}`，`[bridge] client connected (1)`，界面「已连接」 |
| 健康检查（adb forward） | `{"ok":true,"clients":1,"devices":7}` |
| 设置 → 连接 | 服务来源 = 内置服务，地址 `127.0.0.1:8899`，令牌「已托管」，无需输入 |
| `npm test` | 179 单元 / 41 集成 / boundary 0 循环 |

![内置服务连接页](screenshots/23-inapp-builtin.png)

两个设备期才暴露的坑，已修：

1. **入口判断**：`pathToFileURL(argv[1]) === import.meta.url` 在设备上不成立，`main()` 根本没执行，
   Node 静默退出（code 0、无日志）。改成按文件名判断，并在原生侧打印完整 argv。
2. **assets 不更新**：`NodeRunner` 只用 versionName 判断是否重拷，`adb install -r` 同版本覆盖时
   设备上继续跑旧代码。版本戳补上 `lastUpdateTime`。

已知限制：workflow 打包头文件时只拷了 `*.h`，缺 `cppgc/`、`libplatform/` 子目录；
当前启动器不需要它们，若以后要用 `node.h` 的完整 API，需要把打包改成 `cp -r` 并重跑。
另：`--with-intl=none` 让 `Intl` 不可用（READY 里 `intl:"no"`），服务端两处 locale 调用
（后台时间戳、市场排序）实测未抛错，排序退化为码位序。 

## 8. 风险

| 风险 | 影响 | 处理 |
| --- | --- | --- |
| 自建链维护 | Node 升级要重编，CI 时间 +1h | 按 commit 缓存产物；只在 Node 大版本时重编 |
| 体积 | APK 已 170 MB（含 Python） | `--without-intl`、只带 arm64、strip |
| 双运行时内存 | Python + Node 常驻 | Node `--max-old-space-size=256`；后台常驻观察 RSS |
| AstrBot 桥复杂度 | M2 可能延期 | M1 明确关掉；远程 AstrBot 兜底 |
| 同机其它 App 访问回环 | 端口可被同设备应用探测 | 随机 token + 不写日志 + 只绑 127.0.0.1 |
| 供应链 | 第三方 libnode 不可信 | 产物在 CI 自建，附 checksum 与 LICENSE 说明 |

## 9. 已决与待决

已决（2026-11-29）：

- **构建环境：GitHub Actions**。产物可复现、可缓存、不污染本机；本机不再装 WSL2/Docker。
- **对齐门禁：硬性**。CI 在 strip 前后各跑一次 `tools/elf-align.mjs`，不通过即失败。
- **桌面不回归**：`BIND_HOST` 默认 `0.0.0.0`，`npm test` / `e2e` 仍按原样跑。
- **AstrBot 桥：做进程内**，用回环 line-JSON（`PythonBridgeServer` ↔ `host/python-bridge.mjs`），
  不做 JNI 反向调用；依赖随 APK 分发，平台层注入 installation/vendor 自检。

待决：

1. **Node 版本**：workflow 默认 `OpenFlun/nodejs-mobile@v22.23.2`（与 `engines` 一致、有 `node:sqlite`）；
   若首次构建在 NDK 27 上失败，可回退官方 `nodejs-mobile` v18.20.4（更成熟但已 EOL）。
2. **打样策略**：是否接受在 CI 产物出来前，先用 4 KB 预编译产物在**模拟器**上跑通链路（仅 debug）？
