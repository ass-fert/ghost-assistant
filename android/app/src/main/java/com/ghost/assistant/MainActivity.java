package com.ghost.assistant;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.pm.ApplicationInfo;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.view.TextureView;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.FrameLayout;
import android.widget.Toast;

import androidx.webkit.WebViewClientCompat;

import com.live2d.demo.JniBridgeJava;

import java.io.IOException;

/**
 * 平板端外壳：原生 Cubism 渲染层 + 透明 WebView UI 层。
 * - TextureView 负责 Live2D 原生渲染（Cubism Native SDK）
 * - WebView 只负责 UI，背景透明、隐藏 Web 版形象
 * - ShellBridge 转发 JS 调用；权限/Kiosk/系统设置各自独立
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
    private AppPermissions permissions;
    private KioskController kiosk;
    private TtsEngine ttsEngine;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        permissions = new AppPermissions(this);
        kiosk = new KioskController(this);
        ttsEngine = new TtsEngine(this);
        ttsEngine.setOnDone(() -> evaluateJsInPage("window.__ghostTtsDone&&window.__ghostTtsDone()"));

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
        if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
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

        permissions.requestCore();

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

        webView.addJavascriptInterface(new ShellBridge(this), "GhostShell");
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
        if (kiosk.isDeviceOwner() && kiosk.isEnabled()) kiosk.start();

        // 内置服务：只有 -PghostNode=on 的构建才有 libnode，失败也不影响界面（会一直重连）
        if (BuildConfig.GHOST_NODE) {
            NodeRunner.startAsync(this);
        }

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
    protected void onPause() {
        super.onPause();
        if (nativeReady) JniBridgeJava.nativeOnPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        // 用户可能刚从系统语音设置/安装器返回：重读音色并通知设置面板刷新列表
        if (ttsEngine != null) ttsEngine.reloadVoices();
        evaluateJsInPage("window.__ghostTtsVoicesChanged&&window.__ghostTtsVoicesChanged()");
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
        if (ttsEngine != null) {
            ttsEngine.shutdown();
            ttsEngine = null;
        }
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

    private void startRuntimeService() {
        try {
            android.content.Intent intent = new android.content.Intent(this, GhostService.class);
            if (Build.VERSION.SDK_INT >= 26) startForegroundService(intent);
            else startService(intent);
        } catch (Throwable error) {
            Log.w("GhostShell", "前台服务启动失败", error);
        }
    }

    /* ---------------- ShellBridge 访问器 ---------------- */

    AppPermissions permissions() {
        return permissions;
    }

    KioskController kiosk() {
        return kiosk;
    }

    AudioVad audioVad() {
        return audioVad;
    }

    TtsEngine ttsEngine() {
        return ttsEngine;
    }

    NativeStageRenderer stageRenderer() {
        return stageRenderer;
    }

    boolean isNativeReady() {
        return nativeReady;
    }

    int stageWidth() {
        return stageView == null ? 0 : stageView.getWidth();
    }

    int stageHeight() {
        return stageView == null ? 0 : stageView.getHeight();
    }

    void evaluateJsInPage(String script) {
        if (webView == null) return;
        webView.post(() -> {
            if (webView != null) webView.evaluateJavascript(script, null);
        });
    }
}
