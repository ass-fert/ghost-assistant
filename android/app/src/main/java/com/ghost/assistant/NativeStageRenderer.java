package com.ghost.assistant;

import android.graphics.SurfaceTexture;
import android.opengl.EGL14;
import android.opengl.EGLConfig;
import android.opengl.EGLContext;
import android.opengl.EGLDisplay;
import android.opengl.EGLSurface;
import android.util.Log;
import android.view.TextureView;

import com.live2d.demo.JniBridgeJava;

import java.util.concurrent.BlockingQueue;
import java.util.concurrent.LinkedBlockingQueue;

/**
 * 用 TextureView + 自建 EGL 渲染 Cubism。
 *
 * 相比 GLSurfaceView，TextureView 是普通 View，和 WebView 在同一视图层级里合成，
 * 不依赖 SurfaceView 的独立图层与窗口透明策略（MuMu / 部分平板会挡掉 SurfaceView）。
 */
public class NativeStageRenderer implements TextureView.SurfaceTextureListener {

    private static final String TAG = "GhostStage";

    private final TextureView view;
    private Thread renderThread;
    private volatile boolean running;
    private volatile int pendingWidth;
    private volatile int pendingHeight;
    private volatile boolean tapPending;
    private volatile float tapX;
    private volatile float tapY;
    private volatile boolean started;
    private volatile boolean nativeStarted;
    private final BlockingQueue<Runnable> commands = new LinkedBlockingQueue<>();

    public NativeStageRenderer(TextureView view) {
        this.view = view;
    }

    /** 把参数/嘴型/情绪变更投递到 GL 线程执行（Cubism 模型不是线程安全的）。 */
    public void post(Runnable command) {
        commands.offer(command);
    }

    /** 原生 Delegate 初始化完成后才允许渲染，避免 view 尚未创建就 OnSurfaceChanged。 */
    public void markNativeStarted() {
        nativeStarted = true;
    }

    public void requestTap(float x, float y) {
        tapX = x;
        tapY = y;
        tapPending = true;
    }

    @Override
    public void onSurfaceTextureAvailable(SurfaceTexture surface, int width, int height) {
        Log.i(TAG, "surface available " + width + "x" + height);
        started = true;
        pendingWidth = width;
        pendingHeight = height;
        running = true;
        renderThread = new Thread(() -> renderLoop(surface), "ghost-stage");
        renderThread.start();
    }

    @Override
    public void onSurfaceTextureSizeChanged(SurfaceTexture surface, int width, int height) {
        pendingWidth = width;
        pendingHeight = height;
    }

    @Override
    public boolean onSurfaceTextureDestroyed(SurfaceTexture surface) {
        Log.i(TAG, "surface destroyed");
        stop();
        return true;
    }

    @Override
    public void onSurfaceTextureUpdated(SurfaceTexture surface) {
        /* no-op */
    }

    public void stop() {
        running = false;
        Thread thread = renderThread;
        renderThread = null;
        if (thread != null) {
            try { thread.join(800); } catch (InterruptedException ignored) { /* noop */ }
        }
        started = false;
    }

    private void renderLoop(SurfaceTexture texture) {
        Log.i(TAG, "renderLoop start");
        EGLDisplay display = EGL14.eglGetDisplay(EGL14.EGL_DEFAULT_DISPLAY);
        int[] version = new int[2];
        if (!EGL14.eglInitialize(display, version, 0, version, 1)) {
            Log.e(TAG, "eglInitialize failed");
            return;
        }
        int[] configAttribs = {
                EGL14.EGL_RED_SIZE, 8,
                EGL14.EGL_GREEN_SIZE, 8,
                EGL14.EGL_BLUE_SIZE, 8,
                EGL14.EGL_ALPHA_SIZE, 8,
                EGL14.EGL_RENDERABLE_TYPE, EGL14.EGL_OPENGL_ES2_BIT,
                EGL14.EGL_NONE,
        };
        EGLConfig[] configs = new EGLConfig[1];
        int[] configCount = new int[1];
        if (!EGL14.eglChooseConfig(display, configAttribs, 0, configs, 0, 1, configCount, 0) || configCount[0] == 0) {
            Log.e(TAG, "eglChooseConfig failed");
            EGL14.eglTerminate(display);
            return;
        }
        int[] contextAttribs = {EGL14.EGL_CONTEXT_CLIENT_VERSION, 2, EGL14.EGL_NONE};
        EGLContext context = EGL14.eglCreateContext(display, configs[0], EGL14.EGL_NO_CONTEXT, contextAttribs, 0);
        if (context == null || context == EGL14.EGL_NO_CONTEXT) {
            Log.e(TAG, "eglCreateContext failed");
            EGL14.eglTerminate(display);
            return;
        }
        EGLSurface surface = EGL14.eglCreateWindowSurface(display, configs[0], texture, new int[]{EGL14.EGL_NONE}, 0);
        if (surface == null || surface == EGL14.EGL_NO_SURFACE) {
            Log.e(TAG, "eglCreateWindowSurface failed");
            EGL14.eglDestroyContext(display, context);
            EGL14.eglTerminate(display);
            return;
        }
        if (!EGL14.eglMakeCurrent(display, surface, surface, context)) {
            Log.e(TAG, "eglMakeCurrent failed");
            cleanup(display, surface, context);
            return;
        }

        try {
            while (!nativeStarted && running) {
                try { Thread.sleep(20); } catch (InterruptedException ignored) { /* noop */ }
            }
            if (!running) return;
            JniBridgeJava.nativeOnSurfaceCreated();
            JniBridgeJava.nativeOnSurfaceChanged(Math.max(1, pendingWidth), Math.max(1, pendingHeight));
            while (running) {
                if (pendingWidth > 0 && pendingHeight > 0) {
                    JniBridgeJava.nativeOnSurfaceChanged(pendingWidth, pendingHeight);
                    pendingWidth = 0;
                    pendingHeight = 0;
                }
                if (tapPending) {
                    JniBridgeJava.nativeOnTouchesBegan(tapX, tapY);
                    JniBridgeJava.nativeOnTouchesEnded(tapX, tapY);
                    tapPending = false;
                }
                Runnable command;
                while ((command = commands.poll()) != null) {
                    try { command.run(); } catch (Throwable error) { Log.w(TAG, "command failed", error); }
                }
                JniBridgeJava.nativeOnDrawFrame();
                if (!EGL14.eglSwapBuffers(display, surface)) {
                    Log.w(TAG, "eglSwapBuffers failed: " + EGL14.eglGetError());
                    break;
                }
            }
        } catch (Throwable error) {
            Log.e(TAG, "render loop failed", error);
        } finally {
            cleanup(display, surface, context);
        }
    }

    private void cleanup(EGLDisplay display, EGLSurface surface, EGLContext context) {
        EGL14.eglMakeCurrent(display, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_CONTEXT);
        if (surface != null && surface != EGL14.EGL_NO_SURFACE) EGL14.eglDestroySurface(display, surface);
        if (context != null && context != EGL14.EGL_NO_CONTEXT) EGL14.eglDestroyContext(display, context);
        EGL14.eglTerminate(display);
    }

    public boolean isStarted() {
        return started;
    }
}

