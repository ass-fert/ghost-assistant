package com.ghost.assistant;

import android.content.SharedPreferences;
import android.webkit.JavascriptInterface;

import com.live2d.demo.JniBridgeJava;

/**
 * WebView 的 GhostShell 桥：把 JS 调用分派给权限、Kiosk、系统设置、原生渲染与模型导入。
 * 只做转发与参数校验，具体能力由各控制器实现。
 */
public class ShellBridge {

    private final MainActivity host;
    private final AppPermissions permissions;
    private final KioskController kiosk;
    private final SystemIntents intents;

    ShellBridge(MainActivity host) {
        this.host = host;
        this.permissions = host.permissions();
        this.kiosk = host.kiosk();
        this.intents = new SystemIntents(host);
    }

    /* ---------------- 连接与版本 ---------------- */

    @JavascriptInterface
    public String defaultWsUrl() {
        SharedPreferences prefs = host.getSharedPreferences("ghost", MainActivity.MODE_PRIVATE);
        String saved = prefs.getString("ws_url", null);
        // 用户显式保存过的地址优先；没保存过才用内置服务，保证老安装的配置不被覆盖
        if (saved != null && !saved.isEmpty()) return saved;
        if (hasBuiltinServer()) return builtinWsUrl();
        return "ws://10.0.2.2:8899/ws?token=ghost-demo";
    }

    /** 是否有内置 Node 服务：需要 -PghostNode=on 构建，且 libnode 加载成功。 */
    @JavascriptInterface
    public boolean hasBuiltinServer() {
        return BuildConfig.GHOST_NODE && NodeRunner.isAvailable();
    }

    /** 内置服务的接入地址（令牌首次启动随机生成，保存在本机）。 */
    @JavascriptInterface
    public String builtinWsUrl() {
        if (!hasBuiltinServer()) return "";
        return "ws://127.0.0.1:8899/ws?token=" + NodeRunner.token(host);
    }

    @JavascriptInterface
    public String appVersion() {
        try {
            return host.getPackageManager().getPackageInfo(host.getPackageName(), 0).versionName;
        } catch (Exception error) {
            return "";
        }
    }

    @JavascriptInterface
    public String platform() {
        return "android-cubism-native";
    }

    @JavascriptInterface
    public boolean nativeAvatar() {
        return host.isNativeReady();
    }

    /* ---------------- 权限与系统设置 ---------------- */

    @JavascriptInterface
    public String permissionStatus() {
        return permissions.statusJson(kiosk.isDeviceOwner(), kiosk.isEnabled());
    }

    @JavascriptInterface
    public void requestAllPermissions() {
        permissions.requestAll();
    }

    @JavascriptInterface
    public void requestBackgroundLocation() {
        permissions.requestBackgroundLocation();
    }

    @JavascriptInterface
    public void openOverlaySettings() {
        intents.openOverlaySettings();
    }

    @JavascriptInterface
    public void openAllFilesSettings() {
        intents.openAllFilesSettings();
    }

    @JavascriptInterface
    public void requestBatteryExemption() {
        intents.requestBatteryExemption();
    }

    @JavascriptInterface
    public void openAppSettings() {
        intents.openAppSettings();
    }

    @JavascriptInterface
    public boolean enableKiosk() {
        return kiosk.start();
    }

    @JavascriptInterface
    public void disableKiosk() {
        kiosk.stop();
    }

    /* ---------------- 原生形象 ---------------- */

    @JavascriptInterface
    public void setSpeaking(final boolean speaking) {
        if (!host.isNativeReady()) return;
        host.stageRenderer().post(() -> JniBridgeJava.nativeSetSpeaking(speaking));
    }

    @JavascriptInterface
    public void setEmotion(final String emotion) {
        if (!host.isNativeReady()) return;
        final int value;
        switch (emotion == null ? "" : emotion) {
            case "happy": value = 1; break;
            case "worried": value = 2; break;
            case "alert": value = 3; break;
            default: value = 0;
        }
        host.stageRenderer().post(() -> JniBridgeJava.nativeSetEmotion(value));
    }

    @JavascriptInterface
    public void setParam(final String id, final float value) {
        if (!host.isNativeReady() || id == null || id.isEmpty()) return;
        host.stageRenderer().post(() -> JniBridgeJava.nativeSetParam(id, value));
    }

    @JavascriptInterface
    public void setModel(final String directory) {
        if (!host.isNativeReady() || directory == null || directory.isEmpty()) return;
        host.stageRenderer().post(() -> JniBridgeJava.nativeSetModel(directory));
    }

    @JavascriptInterface
    public void setModelPath(final String absoluteDirectory) {
        if (!host.isNativeReady() || absoluteDirectory == null || absoluteDirectory.isEmpty()) return;
        host.stageRenderer().post(() -> JniBridgeJava.nativeSetModelPath(absoluteDirectory));
    }

    @JavascriptInterface
    public void tap(final float x, final float y) {
        if (!host.isNativeReady()) return;
        final float px = x * host.stageWidth();
        final float py = y * host.stageHeight();
        host.stageRenderer().requestTap(px, py);
    }

    /* ---------------- 运行时模型导入 ---------------- */

    @JavascriptInterface
    public boolean beginModelImport(String id) {
        return ImportedModels.begin(host, id);
    }

    @JavascriptInterface
    public boolean writeModelChunk(String id, String relative, String base64, boolean append) {
        return ImportedModels.writeChunk(host, id, relative, base64, append);
    }

    @JavascriptInterface
    public String finishModelImport(String id) {
        String path = ImportedModels.finish(host, id);
        if (!path.isEmpty() && host.isNativeReady()) {
            host.stageRenderer().post(() -> JniBridgeJava.nativeSetModelPath(path));
        }
        return path;
    }

    @JavascriptInterface
    public String importedModelPath(String id) {
        return ImportedModels.path(host, id);
    }

    @JavascriptInterface
    public boolean deleteImportedModel(String id) {
        return ImportedModels.delete(host, id);
    }

    /* ---------------- 原生 VAD ---------------- */

    @JavascriptInterface
    public boolean startVoiceWatch() {
        if (!permissions.has(android.Manifest.permission.RECORD_AUDIO)) {
            permissions.requestMicrophone();
            return false;
        }
        AudioVad vad = host.audioVad();
        if (vad.isRunning()) return true;
        return vad.start(new AudioVad.Listener() {
            @Override
            public void onLevel(float level) {
                host.evaluateJsInPage("window.__ghostVoiceLevel&&window.__ghostVoiceLevel(" + level + ")");
            }

            @Override
            public void onSpeechStart() {
                host.evaluateJsInPage("window.__ghostVoice&&window.__ghostVoice('start')");
                host.runOnUiThread(vad::stop);
            }

            @Override
            public void onSpeechEnd() {
                host.evaluateJsInPage("window.__ghostVoice&&window.__ghostVoice('end')");
            }
        });
    }

    @JavascriptInterface
    public void stopVoiceWatch() {
        host.audioVad().stop();
    }

    /* ---------------- 系统 TTS（播报出声） ---------------- */

    /** 系统中文语音包是否可用；不可用时前端会退回「按句长模拟」。 */
    @JavascriptInterface
    public boolean ttsAvailable() {
        TtsEngine engine = host.ttsEngine();
        return engine != null && engine.isReady();
    }

    /** 设备已装的中文音色（JSON [{value,label}]）；设置面板的「音色」下拉框直接用。 */
    @JavascriptInterface
    public String ttsVoices() {
        TtsEngine engine = host.ttsEngine();
        return engine == null ? "[]" : engine.voicesJson();
    }

    /** 语音包安装/切换后重读音色列表；返回中文语音是否可用。 */
    @JavascriptInterface
    public boolean ttsReloadVoices() {
        TtsEngine engine = host.ttsEngine();
        return engine != null && engine.reloadVoices();
    }

    /** 当前系统 TTS 引擎（JSON {name,label}），给设置面板显示语音包来源。 */
    @JavascriptInterface
    public String ttsEngine() {
        TtsEngine engine = host.ttsEngine();
        return engine == null ? "{}" : engine.engineInfoJson();
    }

    /** 打开系统语音包管理（安装语音数据 / TTS 设置），装完回到 App 会自动刷新。 */
    @JavascriptInterface
    public boolean openTtsVoiceData() {
        intents.openTtsVoiceData();
        return true;
    }

    /**
     * voice 为空字符串表示跟随系统默认中文音色；WebView 不支持同名方法重载，
     * 所以这里只保留三参版本，由 JS 侧固定传满三个参数。
     */
    @JavascriptInterface
    public boolean ttsSpeak(String text, float rate, String voice) {
        TtsEngine engine = host.ttsEngine();
        if (engine == null || !engine.isReady()) return false;
        return engine.speak(text, rate, voice);
    }

    @JavascriptInterface
    public void ttsStop() {
        TtsEngine engine = host.ttsEngine();
        if (engine != null) engine.stop();
    }
}
