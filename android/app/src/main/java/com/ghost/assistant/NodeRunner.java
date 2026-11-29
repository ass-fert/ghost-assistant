package com.ghost.assistant;

import android.content.Context;
import android.content.SharedPreferences;
import android.content.res.AssetManager;
import android.util.Log;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.security.SecureRandom;

/**
 * 内置 Node 服务端的启动器。
 *
 * 只在 `-PghostNode=on` 构建里可用：libghostnode.so 与 libnode.so 一起进包。
 * 默认构建不加载任何东西，`isAvailable()` 返回 false，界面走原来的「手填服务器地址」。
 *
 * 约定：
 *   - assets/node/ 是 Node 工程（server/ + node_modules/ws），首次启动复制到 filesDir/nodejs-project；
 *   - 数据目录是 filesDir/ghost，与桌面版的 server/data 同级概念；
 *   - 令牌与后台密码首次启动随机生成，存 SharedPreferences，界面通过 defaultWsUrl 拿到带令牌的地址。
 */
public final class NodeRunner {

    private static final String TAG = "GhostNode";
    private static final String PREFS = "ghost";
    private static final String KEY_TOKEN = "node_token";
    private static final String KEY_ADMIN_PASSWORD = "node_admin_password";
    /** 与 Node 的 WS token 分开：Python 桥只给同进程的 Node 用，不随界面地址外泄。 */
    private static final String KEY_PYTHON_TOKEN = "python_bridge_token";
    private static final String KEY_PROJECT_VERSION = "node_project_version";
    private static final String PROJECT_DIR = "nodejs-project";

    private static boolean librariesLoaded = false;
    private static volatile boolean started = false;

    static {
        try {
            System.loadLibrary("node");
            System.loadLibrary("ghostnode");
            librariesLoaded = true;
        } catch (Throwable error) {
            // 默认构建里没有这两个 .so，属于预期情况，不打 ERROR 噪音
            Log.i(TAG, "内置 Node 运行时不可用：" + error.getMessage());
        }
    }

    private NodeRunner() {}

    public static boolean isAvailable() {
        return librariesLoaded;
    }

    public static boolean isStarted() {
        return started;
    }

    private static native int nativeStart(String[] argv, String[] env);

    /** 访问令牌：首次生成 48 位 hex，之后固定。 */
    public static String token(Context context) {
        return ensureSecret(context, KEY_TOKEN, 24);
    }

    /** 后台密码：只在设备本机回环可访问，仍用随机值。 */
    public static String adminPassword(Context context) {
        return ensureSecret(context, KEY_ADMIN_PASSWORD, 24);
    }

    private static String ensureSecret(Context context, String key, int bytes) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String value = prefs.getString(key, null);
        if (value != null && value.length() >= 16) return value;
        byte[] raw = new byte[bytes];
        new SecureRandom().nextBytes(raw);
        StringBuilder hex = new StringBuilder(bytes * 2);
        for (byte b : raw) hex.append(String.format("%02x", b));
        value = hex.toString();
        prefs.edit().putString(key, value).apply();
        return value;
    }

    /**
     * 在后台线程启动内置服务；重复调用无副作用。
     * @return 是否真正发起了启动
     */
    public static boolean startAsync(Context context) {
        if (!librariesLoaded || started) return false;
        started = true;
        final Context app = context.getApplicationContext();
        new Thread(() -> {
            try {
                start(app);
            } catch (Throwable error) {
                started = false;
                Log.e(TAG, "内置 Node 服务启动失败", error);
            }
        }, "ghost-node-start").start();
        return true;
    }

    private static void start(Context context) throws IOException {
        File projectDir = new File(context.getFilesDir(), PROJECT_DIR);
        copyAssets(context, "node", projectDir);

        File dataDir = new File(context.getFilesDir(), "ghost");
        //noinspection ResultOfMethodCallIgnored
        dataDir.mkdirs();

        String script = new File(projectDir, "server/android-main.mjs").getAbsolutePath();
        int pythonBridgePort = startPythonBridge(context);
        String launch = launchJson(context, dataDir.getAbsolutePath(), pythonBridgePort);
        String[] argv = {"node", script, launch};
        String[] env = {
                "HOME=" + dataDir.getAbsolutePath(),
                "TMPDIR=" + context.getCacheDir().getAbsolutePath(),
                "NODE_OPTIONS=",
        };
        Log.i(TAG, "启动内置 Node：" + script);
        int code = nativeStart(argv, env);
        if (code != 0) throw new IOException("nativeStart 返回 " + code);
    }

    /**
     * 启动进程内 AstrBot 的 Python 桥（仅 `-PghostAstrBot=on` 的构建里有这个类）。
     *
     * 用反射而不是直接 new：默认构建不编译 `src/astrbot/java`，这里不能有硬依赖。
     * 返回 0 表示这个 APK 没有 Python 运行时，Node 侧据此把 AstrBot 保持为关闭。
     */
    private static int startPythonBridge(Context context) {
        try {
            Class<?> server = Class.forName("com.ghost.assistant.astrbot.PythonBridgeServer");
            java.lang.reflect.Method start = server.getMethod("start", Context.class, String.class);
            String token = ensureSecret(context, KEY_PYTHON_TOKEN, 24);
            int port = (Integer) start.invoke(null, context.getApplicationContext(), token);
            Log.i(TAG, "Python 桥端口 " + port);
            return port;
        } catch (ClassNotFoundException error) {
            Log.i(TAG, "未启用进程内 AstrBot（缺少 PythonBridgeServer）");
            return 0;
        } catch (Throwable error) {
            Log.e(TAG, "Python 桥启动失败，AstrBot 将保持关闭", error);
            return 0;
        }
    }

    private static String launchJson(Context context, String dataDir, int pythonBridgePort) {
        String token = token(context);
        String password = adminPassword(context);
        String marketDir = new File(dataDir, "market").getAbsolutePath();
        StringBuilder json = new StringBuilder("{")
                .append("\"dataDir\":\"").append(escape(dataDir)).append("\",")
                .append("\"marketDir\":\"").append(escape(marketDir)).append("\",")
                .append("\"token\":\"").append(token).append("\",")
                .append("\"adminPassword\":\"").append(password).append("\"");
        if (pythonBridgePort > 0) {
            json.append(",\"pythonBridge\":{")
                    .append("\"port\":").append(pythonBridgePort).append(',')
                    .append("\"token\":\"").append(ensureSecret(context, KEY_PYTHON_TOKEN, 24)).append("\"}")
                    .append(",\"astrbot\":true");
        }
        return json.append('}').toString();
    }

    private static String escape(String value) {
        return value.replace("\\", "\\\\").replace("\"", "\\\"");
    }

    /**
     * 把 assets 下的一个目录复制到私有目录；版本变化时才重拷，避免每次启动都写盘。
     * 失败会抛 IOException，由调用方记录（服务起不来时界面仍可用，只是连不上）。
     */
    private static void copyAssets(Context context, String assetDir, File targetDir) throws IOException {
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String wantVersion = versionStamp(context);
        boolean upToDate = targetDir.isDirectory()
                && wantVersion.equals(prefs.getString(KEY_PROJECT_VERSION, null));
        if (upToDate) return;

        Log.i(TAG, "同步 Node 工程到 " + targetDir.getAbsolutePath());
        deleteRecursively(targetDir);
        AssetManager assets = context.getAssets();
        copyAssetTree(assets, assetDir, targetDir);
        prefs.edit().putString(KEY_PROJECT_VERSION, wantVersion).apply();
    }

    /**
     * 版本戳：包名版本 + 安装时间。
     * 只用 versionName 不够——用 `adb install -r` 覆盖安装（版本号不变）时不会重新同步 assets，
     * 设备上会继续跑旧的服务端代码。
     */
    private static String versionStamp(Context context) {
        try {
            android.content.pm.PackageInfo info =
                    context.getPackageManager().getPackageInfo(context.getPackageName(), 0);
            return info.versionName + "/" + info.getLongVersionCode() + "/" + info.lastUpdateTime;
        } catch (Exception error) {
            return "unknown";
        }
    }

    private static void copyAssetTree(AssetManager assets, String assetPath, File targetDir) throws IOException {
        String[] children = assets.list(assetPath);
        if (children == null || children.length == 0) {
            copyAssetFile(assets, assetPath, targetDir);
            return;
        }
        if (!targetDir.isDirectory() && !targetDir.mkdirs()) {
            throw new IOException("无法创建目录：" + targetDir);
        }
        for (String child : children) {
            copyAssetTree(assets, assetPath + "/" + child, new File(targetDir, child));
        }
    }

    private static void copyAssetFile(AssetManager assets, String assetPath, File target) throws IOException {
        File parent = target.getParentFile();
        if (parent != null && !parent.isDirectory() && !parent.mkdirs()) {
            throw new IOException("无法创建目录：" + parent);
        }
        try (InputStream input = assets.open(assetPath);
             OutputStream output = new FileOutputStream(target)) {
            byte[] buffer = new byte[64 * 1024];
            int read;
            while ((read = input.read(buffer)) > 0) output.write(buffer, 0, read);
        }
    }

    private static void deleteRecursively(File target) {
        if (target == null || !target.exists()) return;
        File[] children = target.listFiles();
        if (children != null) {
            for (File child : children) deleteRecursively(child);
        }
        //noinspection ResultOfMethodCallIgnored
        target.delete();
    }
}
