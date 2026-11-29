buildscript {
    repositories {
        google()
        mavenCentral()
    }
    dependencies {
        classpath("com.android.tools.build:gradle:8.13.2")
        // GHOST-ASTRBOT-OPTIONAL: 浠呭惎鐢ㄨ繘绋嬪唴 AstrBot 鏃堕渶瑕侊紱瑙?docs/ASTRBOT-INPROCESS.md
        classpath("com.chaquo.python:gradle:17.2.0")
    }
}

