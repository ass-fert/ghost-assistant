import org.gradle.api.tasks.Sync

plugins {
    id("com.android.application")
}

/**
 * 内置 Node 服务端（方案 A）：`-PghostNode=on` 时把 libnode.so 与 server/ 打进 APK，
 * 平板启动即在本机回环起一套服务，界面不再需要填服务器地址。
 * libnode 由 .github/workflows/andnode.yml 构建，解压到 app/libs/libnode/（不入库）。
 */
val nodeEnabled = providers.gradleProperty("ghostNode").orNull == "on"

/** 只把真正存在 libnode.so 的 ABI 打进包：只下了 arm64 就只出 arm64，避免 x86_64 配置阶段直接失败。 */
val nodeAbis = listOf("arm64-v8a", "x86_64")
    .filter { file("libs/libnode/$it/libnode.so").isFile }
val baseAbis = if (nodeEnabled && nodeAbis.isNotEmpty()) nodeAbis else listOf("arm64-v8a", "x86_64")

/**
 * 发布包默认可以只带真机 ABI，减小体积：
 *   -PghostAbi=arm64-v8a   真机发布（推荐）
 *   -PghostAbi=x86_64      模拟器调试
 *   -PghostAbi=all         双 ABI（默认，包含两者）
 * Chaquopy 的 Python ABI 也跟随这个过滤。
 */
val requestedAbi = providers.gradleProperty("ghostAbi").orNull?.trim().orEmpty()
val enabledAbis = when (requestedAbi) {
    "", "all" -> baseAbis
    "arm64-v8a", "x86_64" -> {
        if (requestedAbi !in baseAbis) {
            throw GradleException("ghostAbi=$requestedAbi 不可用：libnode 只提供了 ${baseAbis.joinToString()}，缺 libs/libnode/$requestedAbi/libnode.so")
        }
        listOf(requestedAbi)
    }
    else -> throw GradleException("ghostAbi 只能是 arm64-v8a / x86_64 / all，当前：$requestedAbi")
}

android {
    namespace = "com.ghost.assistant"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.ghost.assistant"
        minSdk = 30
        targetSdk = 36
        versionCode = 7
        versionName = "0.5.0"

        buildConfigField("boolean", "GHOST_NODE", nodeEnabled.toString())

        ndk {
            abiFilters += enabledAbis
        }
        externalNativeBuild {
            cmake {
                arguments += listOf("-DANDROID_STL=c++_shared")
                if (nodeEnabled) arguments += "-DGHOST_NODE_ENABLED=ON"
            }
        }
    }

    buildFeatures {
        buildConfig = true
    }

    ndkVersion = "27.2.12479018"

    externalNativeBuild {
        cmake {
            path = file("src/main/cpp/CMakeLists.txt")
            version = "3.22.1"
        }
    }

    signingConfigs {
        create("release") {
            // 正式发布从环境变量注入；本机联调回退到仓库外的演示 keystore。
            //   GHOST_KEYSTORE / GHOST_KEYSTORE_PASSWORD / GHOST_KEY_ALIAS / GHOST_KEY_PASSWORD
            val keystorePath = providers.environmentVariable("GHOST_KEYSTORE").orNull
            val storePass = providers.environmentVariable("GHOST_KEYSTORE_PASSWORD").orNull
            val aliasName = providers.environmentVariable("GHOST_KEY_ALIAS").orNull ?: "ghost"
            val keyPass = providers.environmentVariable("GHOST_KEY_PASSWORD").orNull
            storeFile = keystorePath?.let { file(it) } ?: file("../keystore/ghost-release.jks")
            storePassword = storePass ?: "ghost-release-demo"
            keyAlias = aliasName
            keyPassword = keyPass ?: storePass ?: "ghost-release-demo"
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("release")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    packaging {
        resources.excludes += setOf("META-INF/*.kotlin_module")
    }
}

dependencies {
    implementation("androidx.webkit:webkit:1.12.1")
}

if (providers.environmentVariable("GHOST_KEYSTORE").orNull == null) {
    logger.warn("release 正在使用仓库内演示 keystore；正式发布请设置 GHOST_KEYSTORE / GHOST_KEYSTORE_PASSWORD / GHOST_KEY_PASSWORD")
}

// 对齐本机 Gradle 缓存中的版本，离线也能构建
configurations.all {
    resolutionStrategy {
        force("androidx.core:core:1.13.0")
        force("androidx.profileinstaller:profileinstaller:1.3.1")
        force("androidx.collection:collection:1.5.0")
        force("androidx.collection:collection-jvm:1.5.0")
        force("androidx.annotation:annotation:1.9.1")
        force("androidx.annotation:annotation-jvm:1.9.1")
        force("org.jetbrains.kotlin:kotlin-stdlib:1.8.22")
        force("org.jetbrains.kotlin:kotlin-stdlib-jdk7:1.8.22")
        force("org.jetbrains.kotlin:kotlin-stdlib-jdk8:1.8.22")
    }
}

/** 单一来源：直接把根目录的 web/ 同步进 assets，避免两份界面漂移。 */
val syncWebAssets = tasks.register<Sync>("syncWebAssets") {
    from(rootProject.file("../web"))
    into(layout.projectDirectory.dir("src/main/assets/web"))
}

/**
 * 内置 Node 服务端的工程目录：server/ 与唯一的运行依赖 ws。
 * 只在 -PghostNode=on 时打进 assets；生成目录已 gitignore。
 */
val syncNodeAssets = tasks.register<Sync>("syncNodeAssets") {
    from(rootProject.file("../server")) {
        into("server")
        exclude("data/**", "node_modules/**")
    }
    from(rootProject.file("../node_modules/ws")) {
        into("node_modules/ws")
    }
    into(layout.projectDirectory.dir("src/main/assets/node"))
}

if (nodeEnabled) {
    // libs/libnode/<abi>/libnode.so，由 android-node workflow 产出
    android.sourceSets.getByName("main").jniLibs.srcDir(layout.projectDirectory.dir("libs/libnode"))
}

tasks.named("preBuild") {
    dependsOn(syncWebAssets)
    if (nodeEnabled) dependsOn(syncNodeAssets)
}

/**
 * GHOST-ASTRBOT-OPTIONAL（默认关闭）：只有 `-PghostAstrBot=on` 时才把 Python 运行时
 * 与内嵌 AstrBot 打进 APK。默认构建不需要 Python 3.12，也不应用 Chaquopy。
 * 说明与真机验证清单见 docs/ASTRBOT-INPROCESS.md。
 */
val astrBotEnabled = providers.gradleProperty("ghostAstrBot").orNull == "on"
// 冒烟构建：只装手打的 Android 原生轮子（ghost_probe），用于验证 Rust → 真机导入链路，
// 不尝试装 AstrBot 的完整依赖。用法：-PghostAstrBot=on -PghostProbe=on
val astrBotProbeOnly = providers.gradleProperty("ghostProbe").orNull == "on"
if (astrBotEnabled) {
    apply(plugin = "com.chaquo.python")
    android.sourceSets.getByName("main").java.srcDir("src/astrbot/java")
    configure<com.chaquo.python.ChaquopyExtension> {
        defaultConfig {
            // AstrBot 4.29 的依赖在 3.12 上有最完整的 Chaquopy 轮子；Chaquopy 17 也支持 3.12。
            // buildPython 的参数是「一条命令 + 它的参数」，不是候选列表；
            // 构建机上的 3.12 用 GHOST_PYTHON 指定。
            version = "3.12"
            buildPython(
                providers.environmentVariable("GHOST_PYTHON").orNull
                    ?: "C:/Users/a3614/AppData/Local/Python/python312/python.exe",
            )
            pip {
                // 手打的 Android 原生轮子（pydantic-core / rpds-py / watchfiles / jieba）
                // 都放在 wheels/，两个分支共用。
                options("--find-links", "./wheels")
                if (astrBotProbeOnly) {
                    // 冒烟构建：只装冒烟模块 + pydantic（core 由 wheels/ 提供）。
                    install("ghost-probe")
                    install("pydantic==2.12.5")
                } else {
                // 只跑对话链路的依赖；知识库在 ghost_astrbot/config.py 里被显式关闭。
                // 这份清单是按「astrbot.core 的 import 闭包」实测出来的（见 docs），
                // 不含 faiss-cpu / 各聊天平台 SDK 等真机上拿不到轮子的项。
                listOf(
                    "pyyaml",
                    "pydantic==2.12.5",
                    "pydantic-settings==2.5.2",
                    "aiohttp",
                    "aiofiles",
                    "aiohappyeyeballs",
                    "aiosignal",
                    "frozenlist",
                    "multidict",
                    "yarl",
                    "propcache",
                    "async-timeout",
                    "httpx",
                    "httpcore",
                    "h11",
                    "h2",
                    "hpack",
                    "hyperframe",
                    "anyio",
                    "sniffio",
                    "idna",
                    "certifi",
                    "openai==1.78.0",
                    "anthropic==0.51.0",
                    "jiter==0.19.0",
                    "google-genai",
                    "deprecated",
                    "wrapt",
                    "python-dotenv",
                    "pyjwt",
                    "cryptography",
                    "cffi",
                    "pycparser",
                    "aiosqlite",
                    "sqlalchemy",
                    "sqlmodel",
                    "greenlet",
                    "loguru",
                    "apscheduler",
                    "watchfiles==1.3.0",
                    "fastapi",
                    "starlette",
                    "uvicorn",
                    "sse-starlette",
                    "hypercorn",
                    "priority",
                    "wsproto",
                    "websockets",
                    "jinja2",
                    "markupsafe",
                    "python-multipart",
                    "jsonschema",
                    "rpds-py==2026.9.1",
                    "rich",
                    "pygments",
                    "mcp",
                    "tenacity",
                    "pypdf",
                    "pyotp",
                    "jieba",
                    "pycryptodome",
                    "pydub",
                    "python-socks",
                    "pysocks",
                    // AstrBot 的 agent runner / 平台 SDK 在启动时被 eagerly import：
                    // 缺任何一个都会让 core 初始化失败（见 docs 的排错记录）。
                    "dashscope",
                    "websocket-client",
                    "lark-oapi",
                    "dingtalk-stream",
                    "qrcode",
                    "rank-bm25",
                    "slack-sdk",
                    "wechatpy",
                    "qq-botpy",
                    "py-cord",
                    "python-telegram-bot",
                    "xinference-client",
                    "aiodocker",
                    "shipyard-python-sdk",
                    "shipyard-neo-sdk",
                    "telegramify-markdown",
                    "openpyxl",
                    "python-docx",
                    "xlrd",
                    "docstring-parser",
                    "opentelemetry-api",
                    "opentelemetry-sdk",
                    "packaging",
                    "typing-extensions",
                    "typing-inspection",
                    "annotated-types",
                    "psutil",
                    "filelock",
                    "tzlocal",
                    "tzdata",
                    "pillow",
                ).forEach { install(it) }
                }
            }
        }
        // src/main/python 是 ghost_astrbot 包；这里再挂上内嵌 AstrBot 源码目录。
        sourceSets.matching { it.name == "main" }.configureEach {
            srcDir("../../vendor/astrbot")
        }
    }
}



