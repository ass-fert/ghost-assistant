package com.ghost.assistant.astrbot;

import android.content.Context;

import com.chaquo.python.PyObject;
import com.chaquo.python.Python;
import com.chaquo.python.android.AndroidPlatform;

/**
 * 进程内 AstrBot 的 Java 桥（Chaquopy）。
 *
 * 只做三件事，任何业务判断都不在这里：
 *   1. 保证 Python 已启动（Chaquopy 要求先 Python.start 才能 getInstance）；
 *   2. 把 Java 调用转成 ghost_astrbot.api 的 Python 调用；
 *   3. 出错时回一个带 error/code 的 JSON，不吞异常。
 *
 * 这个类只在启用 Chaquopy 的构建里编译（见 docs/ASTRBOT-INPROCESS.md 与
 * android/app/build.gradle.kts 的 -PghostAstrBot=on 开关），默认构建不引用它。
 *
 * JS 侧（nodejs-mobile，M0 完成后）拿到的契约与
 * server/astrbot/host/inprocess-host.mjs 注释里的 pythonHost 完全一致：
 *   start(json) / stop() / status() / logs(n) / chat(json)，全部返回 JSON 字符串。
 */
public final class AstrBotHost {

    private static volatile AstrBotHost instance;

    private final Object lock = new Object();
    private PyObject module;

    private AstrBotHost() {}

    public static AstrBotHost get() {
        if (instance == null) {
            synchronized (AstrBotHost.class) {
                if (instance == null) instance = new AstrBotHost();
            }
        }
        return instance;
    }

    /** Chaquopy 是否已打进这个 APK（与是否已 start 无关）。 */
    public boolean isAvailable() {
        try {
            Class.forName("com.chaquo.python.Python");
            return true;
        } catch (ClassNotFoundException error) {
            return false;
        }
    }

    /** 幂等启动 Python 解释器；必须在调用任何 api 方法前执行。 */
    public static synchronized void ensureStarted(Context context) {
        if (!Python.isStarted()) {
            Python.start(new AndroidPlatform(context.getApplicationContext()));
        }
    }

    private PyObject api(Context context) {
        ensureStarted(context);
        synchronized (lock) {
            if (module == null) module = Python.getInstance().getModule("ghost_astrbot.api");
            return module;
        }
    }

    /** 启动；payload 是 server/astrbot/host/inprocess-host.mjs 里定义的 start 参数 JSON。 */
    public String start(Context context, String payloadJson) {
        return api(context).callAttr("start", payloadJson == null ? "" : payloadJson).toString();
    }

    public String stop(Context context) {
        return api(context).callAttr("stop").toString();
    }

    public String status(Context context) {
        return api(context).callAttr("status").toString();
    }

    /** Rust 原生轮子的冒烟检查（-PghostProbe=on 的验证构建用）。 */
    public String probe(Context context) {
        return api(context).callAttr("probe").toString();
    }

    public String logs(Context context, int limit) {
        return api(context).callAttr("logs", limit).toString();
    }

    /** 一轮对话；阻塞，必须在后台线程调用。 */
    public String chat(Context context, String payloadJson) {
        return api(context).callAttr("chat", payloadJson == null ? "" : payloadJson).toString();
    }
}
