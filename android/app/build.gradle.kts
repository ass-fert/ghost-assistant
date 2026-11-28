import org.gradle.api.tasks.Sync

plugins {
    id("com.android.application")
}

android {
    namespace = "com.ghost.assistant"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.ghost.assistant"
        minSdk = 30
        targetSdk = 36
        versionCode = 6
        versionName = "0.3.3"

        ndk {
            abiFilters += listOf("arm64-v8a", "x86_64")
        }
        externalNativeBuild {
            cmake {
                arguments += listOf("-DANDROID_STL=c++_shared")
            }
        }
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
            // 演示用发布密钥；正式发布请替换为自己的 keystore 并用环境变量注入口令
            storeFile = file("../keystore/ghost-release.jks")
            storePassword = "ghost-release-demo"
            keyAlias = "ghost"
            keyPassword = "ghost-release-demo"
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

tasks.named("preBuild") {
    dependsOn(syncWebAssets)
}



