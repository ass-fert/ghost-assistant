package com.ghost.assistant;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.os.Build;
import android.util.Log;

import java.io.File;

/**
 * 真机验收钩子（仅 debuggable 构建生效）：用 adb 触发进程内 AstrBot 的启动/对话/停止。
 *
 * 为什么需要它：M2 阶段 APK 里还没有 nodejs-mobile，Web UI 连不到 JS 宿主，
 * 没法从界面点出 AstrBot。这个 receiver 把 AstrBotHost 的五个方法暴露成
 * adb 命令，配合 logcat 就能逐条跑 docs/ASTRBOT-INPROCESS.md 的验证清单。
 *
 * 安全：只有 android:debuggable=true 的包才会执行；release 包收到广播直接返回。
 *
 * 用法：
 *   adb shell am broadcast -n com.ghost.assistant/.AstrBotCheckReceiver \
 *     -a com.ghost.assistant.astrbot.OP --es op start --ei port 6185
 *   adb shell am broadcast -n com.ghost.assistant/.AstrBotCheckReceiver \
 *     -a com.ghost.assistant.astrbot.OP --es op chat --es text 你好
 *   adb shell am broadcast -n com.ghost.assistant/.AstrBotCheckReceiver -a com.ghost.assistant.astrbot.OP --es op status
 *   adb logcat -s GhostAstrBotCheck
 */
public final class AstrBotCheckReceiver extends BroadcastReceiver {

    private static final String TAG = "GhostAstrBotCheck";
    private static final String ACTION = "com.ghost.assistant.astrbot.OP";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || !ACTION.equals(intent.getAction())) return;
        if (!isDebuggable(context)) {
            Log.w(TAG, "忽略：非 debuggable 构建");
            return;
        }
        final PendingResult pending = goAsync();
        final String op = String.valueOf(intent.getStringExtra("op")).trim().toLowerCase();
        final File root = new File(context.getFilesDir(), "astrbot");
        final int port = intent.getIntExtra("port", 6185);
        final String text = intent.getStringExtra("text");
        final String username = intent.getStringExtra("username");
        final String session = intent.getStringExtra("session");
        final int limit = intent.getIntExtra("limit", 40);

        new Thread(() -> {
            try {
                Log.i(TAG, "op=" + op + " root=" + root.getAbsolutePath() + " port=" + port);
                String result = dispatch(context.getApplicationContext(), op, root, port, text, username, session, limit);
                Log.i(TAG, "result=" + result);
            } catch (Throwable error) {
                Log.e(TAG, "failed: " + error, error);
            } finally {
                pending.finish();
            }
        }, "ghost-astrbot-check").start();
    }

    private static boolean isDebuggable(Context context) {
        return (context.getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
    }

    private String dispatch(Context context, String op, File root, int port, String text, String username,
                            String session, int limit) throws Exception {
        Class<?> hostClass = Class.forName("com.ghost.assistant.astrbot.AstrBotHost");
        Object host = hostClass.getMethod("get").invoke(null);

        if ("available".equals(op)) {
            return String.valueOf(hostClass.getMethod("isAvailable").invoke(host));
        }
        switch (op) {
            case "start": {
                String payload = "{\"rootDir\":" + quote(root.getAbsolutePath())
                        + ",\"port\":" + port
                        + ",\"knowledgeBase\":false}";
                return (String) hostClass.getMethod("start", Context.class, String.class).invoke(host, context, payload);
            }
            case "stop":
                return (String) hostClass.getMethod("stop", Context.class).invoke(host, context);
            case "status":
                return (String) hostClass.getMethod("status", Context.class).invoke(host, context);
            case "logs":
                return (String) hostClass.getMethod("logs", Context.class, int.class).invoke(host, context, limit);
            case "probe":
                return (String) hostClass.getMethod("probe", Context.class).invoke(host, context);
            case "chat": {
                String payload = "{\"text\":" + quote(text == null ? "" : text)
                        + ",\"username\":" + quote(username == null ? "ghost" : username)
                        + ",\"sessionId\":" + quote(session == null ? "ghost-main" : session) + "}";
                return (String) hostClass.getMethod("chat", Context.class, String.class).invoke(host, context, payload);
            }
            default:
                return "未知 op：" + op + "（可用 available/start/status/logs/chat/stop）";
        }
    }

    private static String quote(String value) {
        if (value == null) return "null";
        return "\"" + value.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", " ") + "\"";
    }

    /** 仅用于提示：Android 版本过低时 Chaquopy 也没有对应 ABI。 */
    public static boolean supportedAbi() {
        return Build.VERSION.SDK_INT >= 30;
    }
}
