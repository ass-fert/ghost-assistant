# Android wheel 构建工具

给 Android（arm64-v8a / x86_64）交叉编译 **Rust / 原生 Python 扩展**，并打成 Chaquopy 能安装的 wheel。

不引入新依赖：zip 写入、wheel 命名、RECORD 生成都是本目录里的纯函数，
单测在 `tools/android-wheel.test.mjs`（`npm run test:unit` 会跑）。

## 分层

| 文件 | 职责 |
|---|---|
| `cargo.mjs` | 只跑 `cargo build --release --target <rust-target>`，A BI → Rust target 的映射 |
| `pyo3.mjs` | 只生成 PyO3 交叉配置（`PYO3_CONFIG_FILE`）与对应环境变量 |
| `wheel.mjs` | 只做命名/标签/METADATA/WHEEL/RECORD（纯函数，便于单测） |
| `zip.mjs` | 只写 zip（DEFLATE + CRC32，最小实现） |
| `index.mjs` | 编排：编译 → 收集 .so 与包源码 → 打包 |
| `cli.mjs` | 命令行入口：`--recipe <名字> --crate <目录> --out <输出目录>` |
| `recipes/*.mjs` | 每个依赖一份配方（版本、so 名、安装路径、源码目录） |

## 用法

```bash
# 前提：cargo/rustup、目标 target、NDK、Chaquopy target 的 libpython（见 docs/ASTRBOT-INPROCESS.md 7.1）
node tools/android-wheel/cli.mjs \
  --recipe pydantic-core \
  --crate /path/to/pydantic_core-2.41.5 \
  --out android/app/wheels
```

产物：`pydantic_core-2.41.5-cp312-cp312-android_30_arm64_v8a.whl` 与 `..._x86_64.whl`。

Gradle 侧用 `--find-links` 让 pip 按 ABI 各选一份：

```kotlin
pip {
    options("--find-links", "./wheels")
    install("pydantic==2.12.5")   // 会解析到 wheels/ 里的 pydantic-core
}
```

## 已经验证过的产物

| 包 | 版本 | 真机结果 |
|---|---|---|
| `ghost_probe`（PyO3 冒烟） | 0.1.0 | `import` 成功，返回 `probe ok: x86_64 android` |
| `pydantic-core` | 2.41.5 | `import pydantic_core` → `2.41.5`；`pydantic` 2.12.5 建模型并校验通过 |
| `rpds-py` | 2026.9.1 | 进包（jsonschema 依赖） |
| `watchfiles` | 1.3.0 | 进包（abi3 构建，配方里 `abi3: true`） |
| `jiter` | 0.19.0 | 进包（workspace 工程，配方支持 `manifest`） |

## 配方一览

| 配方 | 说明 |
|---|---|
| `recipes/pydantic-core.mjs` | 非 abi3，`python/pydantic_core` 源码目录一起打包 |
| `recipes/rpds-py.mjs` | 顶层模块 `rpds`，无 Python 源码 |
| `recipes/watchfiles.mjs` | abi3 + `watchfiles/` 包源码 |
| `recipes/jiter.mjs` | workspace：`manifest: crates/jiter-python/Cargo.toml`，lib 名与模块名不同 |

## 加新依赖的步骤

1. 复制 `recipes/pydantic-core.mjs` 改成新包（`packageName/version/soName/soDest/moduleSources`）；
2. 下载 sdist、解压，确认 `Cargo.toml` 的 lib 名（`soName`）与 Python 包目录；
3. 跑 CLI，把两个 wheel 放进 `android/app/wheels/`；
4. 在 gradle 的 pip 列表里加对应版本，构建后用 `AstrBotCheckReceiver` 的 `op=probe` 验证导入。
