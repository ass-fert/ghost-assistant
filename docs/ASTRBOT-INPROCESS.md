# 进程内 AstrBot（M2 / Chaquopy）

目标：**不起子进程、不监听对外端口、不需要 Python 宿主机**，把 AstrBot 装进 APK，
APP 设置里直接配置 AstrBot，对话走进程内直连。

状态：**Node 侧已完成并有单测；Python 宿主 + Java 桥已实现但需要在真机/真 Chaquopy 环境验证。**
本文同时是验证清单与回滚说明。

---

## 1. 分层（严格模块化）

```
server/astrbot/
├─ host/                       「AstrBot 怎么跑」
│  ├─ index.mjs                工厂：process / inprocess 二选一
│  ├─ process-host.mjs         桌面：spawn python 子进程（原 supervisor）
│  └─ inprocess-host.mjs       进程内：编排平台层注入的 pythonHost
├─ transport/                  「主服务怎么跟 AstrBot 说话」
│  ├─ index.mjs                工厂：http / direct
│  ├─ http.mjs                 AstrBot OpenAPI（SSE）
│  └─ direct.mjs               调用 pythonHost.chat()，无端口、无 Key
├─ runtime.mjs                 门面：配置 / 安装 / 启停 / 对话 / 状态
└─ index.mjs                   唯一公共入口

android/app/src/main/python/ghost_astrbot/   Python 侧宿主
├─ contract.py                 启动参数 / 状态常量（与 JS 契约一一对应）
├─ bootstrap.py                应用私有 root：目录骨架 + 默认配置 + 关知识库
├─ config.py                   关知识库（纯函数）、provider 转换
├─ lifecycle.py                专用线程 + 事件循环，按 astrbot run 的序列启动
├─ chat.py                     直接调用 ChatService.build_chat_stream + SSE 聚合
└─ api.py                      Chaquopy 出口：JSON in / JSON out

android/app/src/astrbot/java/.../AstrBotHost.java    Java 桥（仅启用模块时编译）
android/app/src/main/java/.../AstrBotCheckReceiver.java  真机验收钩子（仅 debuggable 执行）
android/app/build.gradle.kts                          gated 块：-PghostAstrBot=on 才启用 Chaquopy
```

四条边界，任何一条破了都要在 review 里拦下：

1. **runtime 不认识端口/子进程/Chaquopy**：它只认 `host` 与 `transport` 两个接口；
2. **host 不认识对话**：只做启动、停止、状态、日志；
3. **transport 不认识生命周期**：只做 probe / chat / verifyApiKey；
4. **Python 侧不认识 Node**：只收发 JSON 字符串，契约见 `inprocess-host.mjs` 头注释。

## 2. pythonHost 契约（JS ↔ Python 的唯一接口）

```js
start({ rootDir, port, baseUrl, dataDir, knowledgeBase, config }) // => { pid? }
stop()                                                            // => void
status() => { status: 'stopped'|'starting'|'running'|'error', pid?, startedAt?, readyAt?, lastError? }
logs(limit) => [{ ts, level, message }]
chat?( { text, username, sessionId, timeoutMs } ) => { text, sessionId }
```

- `chat` 存在 → `transport/direct`（无 HTTP）；不存在 → `transport/http`（进程内 loopback，契约不变）；
- `knowledgeBase` 只接受 `false`，Python 侧 `contract.py` 会直接拒绝 `true`。

## 3. 启动序列（Python 侧）

与 `vendor/astrbot/astrbot/cli/commands/cmd_run.py` 相同，只去掉 `asyncio.run` 与命令行：

```python
LogBroker + LogManager.set_queue_handler(logger, broker)
loader = InitialLoader(db_helper, broker)
await loader.start()        # 核心 + 平台 + 插件 + Dashboard（进程内）
```

差异：
- 事件循环跑在专用线程（Android 主线程属于 UI）；
- 启动前用 `config.disable_knowledge_base()` 清空 persona 的 `kb_names`；
- `stop()` 通过 `call_soon_threadsafe(stop_event.set)` 优雅退出。

## 4. 知识库为什么必须关

- AstrBot 默认会在启动时初始化 `knowledge_base/kb.db`，并可能触发 embedding；
- 依赖 `faiss-cpu` **没有 Android 轮子**（faiss-wheels 只出 Linux/macOS/Windows），
  真机要么交叉编译 FAISS，要么不装；
- 本阶段只要对话可用，所以三重关闭：JS 契约传 `knowledgeBase: false` →
  Python `contract.py` 拒绝 `true` → 启动前清空 persona 绑定。

## 5. 构建（在本机/CI 上真正生成 APK）

前提：**JDK 21**（AGP 8.13 + Gradle 8.14 不接受 JDK 25/26，Kotlin DSL 会直接抛
`IllegalArgumentException: 25.0.4`）、SDK 36、NDK 27.2.12479018、CMake 3.22.1；
构建机需要 **Python 3.12**（Chaquopy 用它在构建期编译/收集 pip 包，**不是**运行时）。
本机可用 `C:\Program Files\Java\jdk-21.0.12.1`，3.12 用 `GHOST_PYTHON312` 环境变量指定。

先跑一次**不带 Chaquopy** 的基线构建，确认工程本身没问题：

```text
cd android
gradlew.bat :app:assembleDebug        # JAVA_HOME 指向 JDK 21
```

再启用进程内模块（**已实测可打出 APK**）：

```text
1. android/build.gradle.kts 已含：
   classpath("com.chaquo.python:gradle:17.2.0")
2. 构建时打开开关（app/build.gradle.kts 里的 gated 块）：
   gradlew.bat :app:assembleDebug -PghostAstrBot=on
```

实测环境与坑（2026-11-29，本机）：

| 项 | 结论 |
|---|---|
| JDK | 必须 **21**（`C:\Program Files\Java\jdk-21.0.12.1`）；Android Studio 自带 JBR 是 25，Gradle 8.14.3 的 Kotlin DSL 直接崩 `IllegalArgumentException: 25.0.4` |
| Chaquopy 版本 | **17.2.0**；16.1.0 在 AGP 8.13 下不可用 |
| Python（构建期） | **3.12**（装在 `C:\Users\a3614\AppData\Local\Python\python312`，用 `GHOST_PYTHON` 指定）。3.14 缺 `pyyaml` 等轮子 |
| `buildPython` 语义 | 参数是**一条命令 + 参数**，不是候选列表；传多个路径会被当成脚本参数执行 |
| 产物 | `app-debug.apk` **74 MB**，内含 `astrbot/` 964 个 pyc、`ghost_astrbot/` 9 个模块、arm64-v8a + x86_64 的 `libpython3.12.so` |
| 切换开关 | 开/关 Python 模块后要 `gradlew clean`，否则 APK 里会残留旧的 zip 内容（文件大小与条目对不上） |

打开开关后的完整命令：

```text
$env:JAVA_HOME='C:\Program Files\Java\jdk-21.0.12.1'
$env:ANDROID_HOME='C:\Users\a3614\AppData\Local\Android\Sdk'
$env:GHOST_PYTHON='C:\Users\a3614\AppData\Local\Python\python312\python.exe'
cd android
gradlew.bat :app:assembleDebug -PghostAstrBot=on
```

冒烟构建（只装 `android/app/wheels/` 里手打的原生轮子，用来验证 Rust 轮子链路）：

```text
gradlew.bat :app:assembleDebug -PghostAstrBot=on -PghostProbe=on
adb shell am broadcast -n com.ghost.assistant/.AstrBotCheckReceiver \
  -a com.ghost.assistant.astrbot.OP --es op probe
```

`android/app/wheels/*.whl` 是冒烟用产物（`ghost_probe`，约 450 KB），
可用 7.1 里的命令重新生成；正式依赖应放到同一目录并用 `--find-links` 引用。

默认构建（不带 `-PghostAstrBot=on`）不受影响：不应用 Chaquopy、不编译 Java 桥、APK 仍约 14 MB。

## 6. 真机验证清单

APK 里没有 nodejs 宿主时，界面点不出 AstrBot；用内置的 **debug 验收钩子**
（`AstrBotCheckReceiver`，仅 `debuggable` 构建执行）走 adb：

```bash
# 0. 设备与安装
adb devices && adb install -r app/build/outputs/apk/debug/app-debug.apk

# 1. Chaquopy 是否进包
adb shell am broadcast -n com.ghost.assistant/.AstrBotCheckReceiver \
  -a com.ghost.assistant.astrbot.OP --es op available

# 2. 启动（rootDir 固定为应用私有 filesDir/astrbot）
adb shell am broadcast -n com.ghost.assistant/.AstrBotCheckReceiver \
  -a com.ghost.assistant.astrbot.OP --es op start --ei port 6185

# 3. 轮询状态 / 4. 看日志
adb shell am broadcast -n com.ghost.assistant/.AstrBotCheckReceiver -a com.ghost.assistant.astrbot.OP --es op status
adb shell am broadcast -n com.ghost.assistant/.AstrBotCheckReceiver -a com.ghost.assistant.astrbot.OP --es op logs --ei limit 40

# 5. 对话
adb shell am broadcast -n com.ghost.assistant/.AstrBotCheckReceiver \
  -a com.ghost.assistant.astrbot.OP --es op chat --es text 你好

# 8. 停止
adb shell am broadcast -n com.ghost.assistant/.AstrBotCheckReceiver -a com.ghost.assistant.astrbot.OP --es op stop

# 结果统一打在 logcat
adb logcat -s GhostAstrBotCheck
```

| # | 验证 | 期望 |
|---|---|---|
| 1 | `op=available` | `true`（Chaquopy 已进 APK） |
| 2 | `op=start` | 返回 `status=starting` |
| 3 | `op=status` | 60s 内变 `running`，`readyAt` 非空 |
| 4 | `op=logs` | 有 `AstrBot started` / `进程内 AstrBot 就绪` / `已关闭知识库` |
| 5 | `op=chat` | 返回非空 `text` |
| 6 | 杀进程后重开再 `start` | `status` 回到 `stopped`，可再次启动 |
| 7 | 未配置模型时 `op=chat` | 返回 `未找到任何可用模型` 类文本，JS 侧回退本地 Agent |
| 8 | `op=stop` | 5s 内停止，无 ANR |

`rootDir` 由 receiver 固定为 `filesDir/astrbot`（首次启动会自动补齐
`.astrbot`、`data/{config,plugins,temp}` 与 `data/cmd_config.json`），
**不是**仓库里的 `server/data/astrbot`。

### 实测记录（2026-11-29，模拟器 Medium_Phone_API_37）

| # | 结果 |
|---|---|
| 0 | `adb uninstall` 旧包后安装成功（旧包签名不同） |
| 1 | `op=available` → **`true`**，Chaquopy + Python 3.12 进包 |
| 2 | `op=probe` → 自建轮子可导入：`pydantic_core 2.41.5` / `pydantic 2.12.5` 校验通过 |
| 3 | `op=start` → `starting`；约 **9s** 后 `status=running`（`readyAt` 非空） |
| 4 | `op=logs` → 有 `AstrBot started.`、`WebUI is ready`、`进程内 AstrBot 就绪` |
| 5 | `op=chat` → **拿到 AstrBot 的真实回复**：`LLM 请求失败：未找到任何可用的对话模型（提供商）…`（未配置模型时的预期文本，JS 层据此回退本地 Agent） |
| 6 | `op=stop` → `status=stopped`，无 ANR |
| 7 | `dashboard.host` → **`127.0.0.1`**、`port 6185`（启动时强制收回本机，不再监听 0.0.0.0） |

**M2 的链路目标已达成**：APK 内进程内启动 AstrBot、直连对话、优雅停止。
只差「配置一个模型提供商」就能产出真实回答（面板/接口均可，不影响打包）。

### 依赖排错记录（按出现顺序，均已解决）

| 现象 | 处理 |
|---|---|
| `No module named 'deprecated'` | 按 `astrbot.core` 的 import 闭包补齐纯 Python 依赖 |
| `rpds-py` 无 Android 轮子 | 用 `tools/android-wheel` 自建（`recipes/rpds-py.mjs`） |
| `jieba` 只有 sdist | 构建机 `pip wheel` 出 `py3-none-any` 放进 `wheels/` |
| `pydantic-core` 无 Android 轮子 | 自建非 abi3 轮子（`PYO3_CONFIG_FILE`） |
| `anthropic 0.2.2`（PyPI 回退到无 `types` 的远古版本） | 因 `jiter` 缺轮子导致解析回退；自建 `jiter` 轮子后钉 `anthropic==0.51.0`、`openai==1.78.0` |
| `python_ripgrep` 无 Android 二进制 | `android/app/src/main/python/python_ripgrep/` 显式失败 shim（computer use 默认关闭） |
| `dashscope` 等 Provider SDK 缺包 | 按 AstrBot 的启动 import 链补齐（见 gradle 清单） |
| `InitialLoader.start()` 永不返回 | 改为后台任务 + `dashboard_server` 出现 + 端口可连 判定就绪 |

## 7. 已知缺口（按优先级）

### 7.1 已验证：Rust 原生轮子能跑在 Android 上（2026-11-29）

为判定「能不能自己给 AstrBot 的 Rust 依赖打 Android 轮子」，先做了一个最小 PyO3 冒烟模块：

| 环节 | 结果 |
|---|---|
| Rust 交叉编译 | ✅ `cargo build --target x86_64-linux-android / aarch64-linux-android`，产物 574 KB / 615 KB |
| PyO3 配置 | `PYO3_NO_PYTHON=1` + `PYO3_CROSS=1` + `PYO3_CROSS_PYTHON_VERSION=3.12` + `PYO3_CROSS_PYTHON_IMPLEMENTATION=CPython` + `features=[extension-module, abi3-py312]` |
| 链接 | NDK 27.2 `x86_64-linux-android30-clang.cmd`，`-L` 指向 Chaquopy target 里的 `libpython3.12.so` |
| 轮子 | 手打 `ghost_probe-0.1.0-cp312-cp312-android_30_<abi>.whl`（Tag 见 Chaquopy `pip_install.py:250` 的 `android_{api}_{abi}`） |
| 安装 | gradle `pip { options("--find-links", "./wheels"); install("ghost-probe") }`，pip 每个 ABI 各选到匹配轮子 |
| 真机 | 模拟器 `op=probe` → **`{"ok": true, "message": "probe ok: x86_64 android"}`** |

结论：**「Rust → Android wheel → Chaquopy → 真机导入」这条链路成立**，
`pydantic-core` / `rpds-py` / `watchfiles` 在技术上可解，代价是工程化。

### 7.2 已验证：pydantic-core 的 Android 轮子（2026-11-29）

用 `tools/android-wheel/`（新增的模块化构建工具，7 项单测）交叉编译了 **pydantic-core 2.41.5**：

| 环节 | 结果 |
|---|---|
| 非 abi3 配置 | `PYO3_CONFIG_FILE`（implementation/version/abi3=false/lib_name/pointer_width），无需目标解释器 |
| 编译 | x86_64 1m45s / arm64 1m22s，产物 5.0 MB / 4.4 MB |
| 打包 | `pydantic_core-2.41.5-cp312-cp312-android_30_{arm64_v8a,x86_64}.whl`（1.9 / 2.0 MB） |
| 安装 | `options("--find-links", "./wheels")` + `install("pydantic==2.12.5")` |
| 真机 | **`{"rust": "probe ok: x86_64 android", "pydantic_core": "2.41.5", "pydantic": "2.12.5", "validated": 1, "ok": true}`** |

即：**pydantic v2 依赖栈在 Android 上已经能跑**，之前判定为硬阻塞的那一环已解除。

构建命令（可复现）：

```text
cargo/rustup 就绪后：
node tools/android-wheel/cli.mjs --recipe pydantic-core \
  --crate <pydantic_core-2.41.5 解压目录> --out android/app/wheels
```

### 7.3 依赖清单现状

| 包 | 方式 | 状态 |
|---|---|---|
| `pydantic-core` 2.41.5 | 自建 Rust 轮子 | ✅ 真机可用 |
| `rpds-py` 2026.9.1 | 自建 Rust 轮子 | ✅ 进包 |
| `watchfiles` 1.3.0 | 自建 Rust 轮子（abi3） | ✅ 进包 |
| `jiter` 0.19.0 | 自建 Rust 轮子（workspace: `crates/jiter-python`） | ✅ 进包 |
| `jieba` 0.42.1 | 构建机打 universal wheel | ✅ 进包 |
| `anthropic` 0.51.0 / `openai` 1.78.0 | PyPI 纯 Python wheel 放进 `wheels/` | ✅ 钉版本 |
| `python_ripgrep` | Android shim（显式失败） | ⚠️ 仅 computer use 受影响 |
| `aiocqhttp` | 无 Android 轮子，已移出清单 | ⚠️ QQ 平台不可用（不影响对话） |
| `faiss-cpu` | 不装 | ⚠️ 知识库三重关闭 |

仍未覆盖：真实模型回答需要配置 provider（面板/`LLM_*` 同步）；`nodejs-mobile`（M0）
接入后 JS 宿主才能与 `AstrBotHost` 桥接；APK 体积（带 Python 约 74 MB）。

### 7.4 其余缺口

- **ChatService 发现方式随版本变化**：默认探测 `loader.dashboard/app.state.services.chat`；
  取不到就用 `set_chat_service_resolver()` 注入。
- **nodejs-mobile（M0）尚未接入**：M0 完成后把 `AstrBotHost` 包装成 `pythonHost` 注入
  `createAstrBotRuntime({ pythonHost })`，Node 侧不用再改。
- **包体**：带 Python 的 debug APK 实测 **62–74 MB**（arm64 + x86_64 双 ABI）。
- **构建机副作用**：为验证装了 Python 3.12、Rust 1.100、maturin 1.16（都可随时卸载）。

## 8. 回滚

- 构建时去掉 `-PghostAstrBot=on`（并 `gradlew clean`）→ 回到纯客户端 APK；
- `createAstrBotRuntime({ pythonHost: null })` → 回到 process 宿主；
- `ASTRBOT_MODE=remote` + `ASTRBOT_BASE_URL` → 回到远端 AstrBot（不改代码）。

## 9. 测试

```bash
node --test tools/astrbot.test.mjs                                  # 21 项，含宿主/传输/直连对话
python -m unittest discover -s android/app/src/main/python/tests -v  # 13 项，纯逻辑
npm run boundary && npm run lint                                    # 模块边界与风格
```
