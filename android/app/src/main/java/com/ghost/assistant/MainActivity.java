package com.ghost.assistant;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.admin.DevicePolicyManager;
import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.PowerManager;
import android.provider.Settings;
import android.util.Log;
import android.view.TextureView;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.FrameLayout;
import android.widget.Toast;

import androidx.webkit.WebViewClientCompat;

import com.live2d.demo.JniBridgeJava;

import org.json.JSONObject;

import java.io.IOException;
import java.util.ArrayList;
import java.util.List;

/**
 * 平板端外壳：原生 Cubism 渲染层 + 透明 WebView UI 层。
 * - TextureView 负责 Live2D 原生渲染（Cubism Native SDK）
 * - WebView 只负责 UI，背景透明、隐藏 Web 版形象
 * - ShellBridge 把语速/嘴型/情绪/点击从 JS 转发给原生渲染器
 */
public class MainActivity extends Activity {

    private static final String BASE_URL = "http://appassets.androidplatform.net/assets/web/index.html";

    private WebView webView;
    private TextureView stageView;
    private NativeStageRenderer stageRenderer;
    private AssetServer assetServer;
    private boolean nativeReady = false;
    private final AudioVad audioVad = new AudioVad();
    private long lastBackPressedAt = 0L;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        getWindow().setBackgroundDrawableResource(android.R.color.transparent);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(0xFFF6F4FB);

        stageView = new TextureView(this);
        stageView.setOpaque(false);
        stageRenderer = new NativeStageRenderer(stageView);
        stageView.setSurfaceTextureListener(stageRenderer);
        root.addView(stageView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));

        webView = new WebView(this);
        if ((getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
            WebView.setWebContentsDebuggingEnabled(true);
        }
        webView.setBackgroundColor(Color.TRANSPARENT);
        webView.setLayerType(View.LAYER_TYPE_HARDWARE, null);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        settings.setTextZoom(100);
        settings.setSupportZoom(false);

        requestCorePermissions();

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(() -> {
                    for (String resource : request.getResources()) {
                        if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) {
                            request.grant(new String[]{resource});
                            return;
                        }
                    }
                    request.deny();
                });
            }
        });

        webView.setWebViewClient(new WebViewClientCompat() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !"127.0.0.1".equals(request.getUrl().getHost());
            }
        });

        webView.addJavascriptInterface(new ShellBridge(), "GhostShell");
        root.addView(webView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(root);
        enterImmersiveMode();

        try {
            JniBridgeJava.SetContext(this);
            JniBridgeJava.SetActivityInstance(this);
            JniBridgeJava.nativeOnStart();
            stageRenderer.markNativeStarted();
            nativeReady = true;
        } catch (Throwable error) {
            nativeReady = false;
            stageView.setVisibility(View.GONE);
            Toast.makeText(this, "原生渲染不可用，已回退 Web 形象", Toast.LENGTH_LONG).show();
        }

        startRuntimeService();
        if (isDeviceOwner() && kioskEnabled()) startKiosk();

        String startUrl;
        try {
            assetServer = new AssetServer(this);
            int assetsPort = assetServer.start(47123);
            startUrl = "http://127.0.0.1:" + assetsPort + "/assets/web/index.html";
        } catch (IOException error) {
            startUrl = BASE_URL;
            Log.w("GhostShell", "本地资源服务启动失败，回退 appassets", error);
        }
        webView.loadUrl(startUrl + (nativeReady ? "?native=1" : "?native=0"));
    }

    private void enterImmersiveMode() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            getWindow().setDecorFitsSystemWindows(false);
            WindowInsetsController controller = getWindow().getDecorView().getWindowInsetsController();
            if (controller != null) {
                controller.hide(WindowInsets.Type.systemBars());
                controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            }
        } else {
            getWindow().getDecorView().setSystemUiVisibility(
                    View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                            | View.SYSTEM_UI_FLAG_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                            | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) enterImmersiveMode();
    }

    @Override
    protected void onResume() {
        super.onResume();
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (nativeReady) JniBridgeJava.nativeOnPause();
    }

    @Override
    public void onBackPressed() {
        long now = System.currentTimeMillis();
        if (now - lastBackPressedAt < 2000L) {
            super.onBackPressed();
            return;
        }
        lastBackPressedAt = now;
        Toast.makeText(this, "再按一次返回退出管家", Toast.LENGTH_SHORT).show();
    }

    @Override
    protected void onDestroy() {
        audioVad.stop();
        if (stageRenderer != null) stageRenderer.stop();
        if (assetServer != null) {
            assetServer.close();
            assetServer = null;
        }
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        if (nativeReady) {
            try {
                JniBridgeJava.nativeOnStop();
                JniBridgeJava.nativeOnDestroy();
            } catch (Throwable ignored) {
                /* 已回退 */
            }
        }
        super.onDestroy();
    }

    /* ---------------- 权限 / 常驻 / Kiosk ---------------- */

    private boolean granted(String permission) {
        return checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED;
    }

    private List<String> runtimePermissions() {
        List<String> list = new ArrayList<>();
        list.add(Manifest.permission.RECORD_AUDIO);
        list.add(Manifest.permission.READ_CONTACTS);
        list.add(Manifest.permission.READ_PHONE_STATE);
        list.add(Manifest.permission.CALL_PHONE);
        list.add(Manifest.permission.READ_CALL_LOG);
        list.add(Manifest.permission.READ_SMS);
        list.add(Manifest.permission.SEND_SMS);
        list.add(Manifest.permission.RECEIVE_SMS);
        list.add(Manifest.permission.ACCESS_FINE_LOCATION);
        list.add(Manifest.permission.ACCESS_COARSE_LOCATION);
        if (Build.VERSION.SDK_INT >= 26) list.add(Manifest.permission.ANSWER_PHONE_CALLS);
        if (Build.VERSION.SDK_INT >= 33) {
            list.add(Manifest.permission.READ_MEDIA_IMAGES);
            list.add(Manifest.permission.READ_MEDIA_VIDEO);
            list.add(Manifest.permission.READ_MEDIA_AUDIO);
            list.add(Manifest.permission.POST_NOTIFICATIONS);
            list.add(Manifest.permission.NEARBY_WIFI_DEVICES);
        } else {
            list.add(Manifest.permission.READ_EXTERNAL_STORAGE);
        }
        if (Build.VERSION.SDK_INT >= 31) {
            list.add(Manifest.permission.BLUETOOTH_SCAN);
            list.add(Manifest.permission.BLUETOOTH_CONNECT);
        } else {
            list.add(Manifest.permission.BLUETOOTH);
            list.add(Manifest.permission.BLUETOOTH_ADMIN);
        }
        return list;
    }

    private void requestMissing(List<String> permissions, int code) {
        List<String> missing = new ArrayList<>();
        for (String permission : permissions) {
            if (!granted(permission)) missing.add(permission);
        }
        if (!missing.isEmpty()) {
            requestPermissions(missing.toArray(new String[0]), code);
        }
    }

    /** 首次启动只申请麦克风与通知，避免一上来弹十几个敏感权限。 */
    private void requestCorePermissions() {
        List<String> core = new ArrayList<>();
        core.add(Manifest.permission.RECORD_AUDIO);
        if (Build.VERSION.SDK_INT >= 33) core.add(Manifest.permission.POST_NOTIFICATIONS);
        requestMissing(core, 1001);
    }

    private void startRuntimeService() {
        try {
            Intent intent = new Intent(this, GhostService.class);
            if (Build.VERSION.SDK_INT >= 26) startForegroundService(intent);
            else startService(intent);
        } catch (Throwable error) {
            Log.w("GhostShell", "前台服务启动失败", error);
        }
    }

    private boolean isDeviceOwner() {
        DevicePolicyManager manager = getSystemService(DevicePolicyManager.class);
        return manager != null && manager.isDeviceOwnerApp(getPackageName());
    }

    private boolean kioskEnabled() {
        return getSharedPreferences("ghost", MODE_PRIVATE).getBoolean("kiosk", false);
    }

    private boolean startKiosk() {
        if (!isDeviceOwner()) return false;
        DevicePolicyManager manager = getSystemService(DevicePolicyManager.class);
        ComponentName admin = new ComponentName(this, GhostDeviceAdmin.class);
        try {
            manager.setLockTaskPackages(admin, new String[]{getPackageName()});
            startLockTask();
            getSharedPreferences("ghost", MODE_PRIVATE).edit().putBoolean("kiosk", true).apply();
            return true;
        } catch (Throwable error) {
            Log.w("GhostShell", "LockTask 启动失败", error);
            return false;
        }
    }

    private void stopKiosk() {
        try {
            stopLockTask();
        } catch (Throwable ignored) {
            /* 未处于锁定任务 */
        }
        getSharedPreferences("ghost", MODE_PRIVATE).edit().putBoolean("kiosk", false).apply();
    }

    private String permissionStatus() {
        JSONObject status = new JSONObject();
        try {
            status.put("mic", granted(Manifest.permission.RECORD_AUDIO));
            status.put("notifications", Build.VERSION.SDK_INT < 33 || granted(Manifest.permission.POST_NOTIFICATIONS));
            status.put("contacts", granted(Manifest.permission.READ_CONTACTS));
            status.put("phone", granted(Manifest.permission.READ_PHONE_STATE) && granted(Manifest.permission.CALL_PHONE));
            status.put("sms", granted(Manifest.permission.READ_SMS) && granted(Manifest.permission.SEND_SMS));
            status.put("location", granted(Manifest.permission.ACCESS_FINE_LOCATION));
            status.put("backgroundLocation", Build.VERSION.SDK_INT < 29 || granted(Manifest.permission.ACCESS_BACKGROUND_LOCATION));
            boolean bluetooth = Build.VERSION.SDK_INT >= 31
                    ? granted(Manifest.permission.BLUETOOTH_SCAN) && granted(Manifest.permission.BLUETOOTH_CONNECT)
                    : granted(Manifest.permission.BLUETOOTH);
            status.put("bluetooth", bluetooth);
            status.put("media", Build.VERSION.SDK_INT >= 33
                    ? granted(Manifest.permission.READ_MEDIA_IMAGES)
                    : granted(Manifest.permission.READ_EXTERNAL_STORAGE));
            status.put("allFiles", Build.VERSION.SDK_INT >= 30 && Environment.isExternalStorageManager());
            status.put("overlay", Settings.canDrawOverlays(this));
            PowerManager power = getSystemService(PowerManager.class);
            status.put("battery", power != null && power.isIgnoringBatteryOptimizations(getPackageName()));
            status.put("owner", isDeviceOwner());
            status.put("kiosk", kioskEnabled());
        } catch (Exception error) {
            Log.w("GhostShell", "权限状态序列化失败", error);
        }
        return status.toString();
    }

    /** JS ↔ 原生 Cubism 的桥接。 */
    public class ShellBridge {        @JavascriptInterface
        public String defaultWsUrl() {
            return getSharedPreferences("ghost", MODE_PRIVATE)
                    .getString("ws_url", "ws://10.0.2.2:8899/ws?token=ghost-demo");
        }

        @JavascriptInterface
        public String appVersion() {
            try {
                return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
            } catch (Exception error) {
                return "";
            }
        }

        @JavascriptInterface
        public String permissionStatus() {
            return MainActivity.this.permissionStatus();
        }

        @JavascriptInterface
        public void requestAllPermissions() {
            runOnUiThread(() -> requestMissing(runtimePermissions(), 1002));
        }

        @JavascriptInterface
        public void requestBackgroundLocation() {
            if (Build.VERSION.SDK_INT < 29) return;
            runOnUiThread(() -> requestPermissions(
                    new String[]{Manifest.permission.ACCESS_BACKGROUND_LOCATION}, 1003));
        }

        @JavascriptInterface
        public void openOverlaySettings() {
            runOnUiThread(() -> {
                try {
                    startActivity(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                            Uri.parse("package:" + getPackageName())));
                } catch (Throwable error) {
                    startActivity(new Intent(Settings.ACTION_SETTINGS));
                }
            });
        }

        @JavascriptInterface
        public void openAllFilesSettings() {
            runOnUiThread(() -> {
                try {
                    if (Build.VERSION.SDK_INT >= 30) {
                        startActivity(new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,
                                Uri.parse("package:" + getPackageName())));
                    } else {
                        startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                                Uri.parse("package:" + getPackageName())));
                    }
                } catch (Throwable error) {
                    startActivity(new Intent(Settings.ACTION_SETTINGS));
                }
            });
        }

        @JavascriptInterface
        public void requestBatteryExemption() {
            runOnUiThread(() -> {
                try {
                    Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                            Uri.parse("package:" + getPackageName()));
                    startActivity(intent);
                } catch (Throwable error) {
                    startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
                }
            });
        }

        @JavascriptInterface
        public void openAppSettings() {
            runOnUiThread(() -> {
                Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                        Uri.parse("package:" + getPackageName()));
                startActivity(intent);
            });
        }

        @JavascriptInterface
        public boolean enableKiosk() {
            return startKiosk();
        }

        @JavascriptInterface
        public void disableKiosk() {
            stopKiosk();
        }

        @JavascriptInterface
        public String platform() {
            return "android-cubism-native";
        }

        @JavascriptInterface
        public boolean nativeAvatar() {
            return nativeReady;
        }

        @JavascriptInterface
        public void setSpeaking(final boolean speaking) {
            if (!nativeReady) return;
            stageRenderer.post(() -> JniBridgeJava.nativeSetSpeaking(speaking));
        }

        @JavascriptInterface
        public void setEmotion(final String emotion) {
            if (!nativeReady) return;
            final int value;
            switch (emotion == null ? "" : emotion) {
                case "happy": value = 1; break;
                case "worried": value = 2; break;
                case "alert": value = 3; break;
                default: value = 0;
            }
            stageRenderer.post(() -> JniBridgeJava.nativeSetEmotion(value));
        }

        @JavascriptInterface
        public void setParam(final String id, final float value) {
            if (!nativeReady || id == null || id.isEmpty()) return;
            stageRenderer.post(() -> JniBridgeJava.nativeSetParam(id, value));
        }

        @JavascriptInterface
        public void setModel(final String directory) {
            if (!nativeReady || directory == null || directory.isEmpty()) return;
            stageRenderer.post(() -> JniBridgeJava.nativeSetModel(directory));
        }

        @JavascriptInterface
        public void setModelPath(final String absoluteDirectory) {
            if (!nativeReady || absoluteDirectory == null || absoluteDirectory.isEmpty()) return;
            stageRenderer.post(() -> JniBridgeJava.nativeSetModelPath(absoluteDirectory));
        }

        @JavascriptInterface
        public boolean beginModelImport(String id) {
            return ImportedModels.begin(MainActivity.this, id);
        }

        @JavascriptInterface
        public boolean writeModelChunk(String id, String relative, String base64, boolean append) {
            return ImportedModels.writeChunk(MainActivity.this, id, relative, base64, append);
        }

        @JavascriptInterface
        public String finishModelImport(String id) {
            String path = ImportedModels.finish(MainActivity.this, id);
            if (!path.isEmpty() && nativeReady) {
                stageRenderer.post(() -> JniBridgeJava.nativeSetModelPath(path));
            }
            return path;
        }

        @JavascriptInterface
        public String importedModelPath(String id) {
            return ImportedModels.path(MainActivity.this, id);
        }

        @JavascriptInterface
        public boolean deleteImportedModel(String id) {
            return ImportedModels.delete(MainActivity.this, id);
        }

        @JavascriptInterface
        public void tap(final float x, final float y) {
            if (!nativeReady) return;
            final float px = x * stageView.getWidth();
            final float py = y * stageView.getHeight();
            stageRenderer.requestTap(px, py);
        }

        @JavascriptInterface
        public boolean startVoiceWatch() {
            if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                runOnUiThread(() -> requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, 1001));
                return false;
            }
            if (audioVad.isRunning()) return true;
            return audioVad.start(new AudioVad.Listener() {
                @Override
                public void onLevel(float level) {
                    evaluateJs("window.__ghostVoiceLevel&&window.__ghostVoiceLevel(" + level + ")");
                }

                @Override
                public void onSpeechStart() {
                    evaluateJs("window.__ghostVoice&&window.__ghostVoice('start')");
                    runOnUiThread(audioVad::stop);
                }

                @Override
                public void onSpeechEnd() {
                    evaluateJs("window.__ghostVoice&&window.__ghostVoice('end')");
                }
            });
        }

        @JavascriptInterface
        public void stopVoiceWatch() {
            audioVad.stop();
        }
    }

    private void evaluateJs(String script) {
        if (webView == null) return;
        webView.post(() -> {
            if (webView != null) webView.evaluateJavascript(script, null);
        });
    }
}

