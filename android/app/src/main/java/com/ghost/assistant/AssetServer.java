package com.ghost.assistant;

import android.content.Context;
import android.content.res.AssetManager;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.Closeable;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;

/**
 * 应用内只读静态资源服务，绑定 127.0.0.1 随机端口。
 *
 * 为什么需要它：WebView 用 http://appassets... 加载页面时不是「安全上下文」，
 * crypto.subtle 与 getUserMedia 都不可用；http://127.0.0.1 被浏览器视为可信来源，
 * 这样插件验签、麦克风、剪贴板等 API 才能正常工作，同时仍可连接局域网的 ws://。
 */
public class AssetServer implements Closeable {

    private static final Map<String, String> MIME = new HashMap<>();

    static {
        MIME.put("html", "text/html; charset=utf-8");
        MIME.put("js", "text/javascript; charset=utf-8");
        MIME.put("mjs", "text/javascript; charset=utf-8");
        MIME.put("css", "text/css; charset=utf-8");
        MIME.put("json", "application/json; charset=utf-8");
        MIME.put("webmanifest", "application/manifest+json; charset=utf-8");
        MIME.put("png", "image/png");
        MIME.put("jpg", "image/jpeg");
        MIME.put("svg", "image/svg+xml");
        MIME.put("wasm", "application/wasm");
        MIME.put("moc3", "application/octet-stream");
        MIME.put("wav", "audio/wav");
    }

    private final Context context;
    private ServerSocket serverSocket;
    private Thread acceptThread;
    private volatile boolean running;

    public AssetServer(Context context) {
        this.context = context.getApplicationContext();
    }

    public synchronized int start() throws IOException {
        return start(0);
    }

    /**
     * 优先使用固定端口：WebView 的 localStorage / IndexedDB 按 origin 隔离，
     * 端口每次变化会导致设置、对话、插件等本地数据全部“丢失”。
     */
    public synchronized int start(int preferredPort) throws IOException {
        try {
            serverSocket = new ServerSocket(preferredPort, 32, InetAddress.getByName("127.0.0.1"));
        } catch (IOException conflict) {
            if (preferredPort == 0) throw conflict;
            serverSocket = new ServerSocket(0, 32, InetAddress.getByName("127.0.0.1"));
        }
        running = true;
        acceptThread = new Thread(this::acceptLoop, "ghost-assets");
        acceptThread.start();
        return serverSocket.getLocalPort();
    }

    private void acceptLoop() {
        while (running) {
            try {
                final Socket client = serverSocket.accept();
                new Thread(() -> handle(client), "ghost-assets-client").start();
            } catch (IOException error) {
                if (!running) return;
            }
        }
    }

    private void handle(Socket client) {
        try (Socket socket = client;
             BufferedReader reader = new BufferedReader(
                     new InputStreamReader(socket.getInputStream(), StandardCharsets.ISO_8859_1));
             OutputStream out = socket.getOutputStream()) {
            String requestLine = reader.readLine();
            if (requestLine == null || requestLine.isEmpty()) return;
            String[] parts = requestLine.split(" ");
            if (parts.length < 2) return;
            String path = URLDecoder.decode(parts[1].split("\\?")[0], "UTF-8");
            if ("/".equals(path)) path = "/assets/web/index.html";
            if (path.contains("..")) {
                writeError(out, 403, "forbidden");
                return;
            }
            // URL 的 /assets/ 前缀对应 APK 内 assets/ 根目录
            String asset = path.startsWith("/assets/")
                    ? path.substring("/assets/".length())
                    : (path.startsWith("/") ? path.substring(1) : path);
            AssetManager assets = context.getAssets();
            try (InputStream input = assets.open(asset)) {
                byte[] data = readAll(input);
                String type = mimeOf(asset);
                String header = "HTTP/1.1 200 OK\r\n"
                        + "Content-Type: " + type + "\r\n"
                        + "Content-Length: " + data.length + "\r\n"
                        + "Cache-Control: no-cache\r\n"
                        + "Connection: close\r\n\r\n";
                out.write(header.getBytes(StandardCharsets.ISO_8859_1));
                out.write(data);
                out.flush();
            } catch (IOException missing) {
                writeError(out, 404, "not found");
            }
        } catch (IOException ignored) {
            /* 客户端断开 */
        }
    }

    private static void writeError(OutputStream out, int status, String message) throws IOException {
        byte[] body = message.getBytes(StandardCharsets.UTF_8);
        String header = "HTTP/1.1 " + status + " Error\r\n"
                + "Content-Type: text/plain; charset=utf-8\r\n"
                + "Content-Length: " + body.length + "\r\n"
                + "Connection: close\r\n\r\n";
        out.write(header.getBytes(StandardCharsets.ISO_8859_1));
        out.write(body);
        out.flush();
    }

    private static String mimeOf(String path) {
        int dot = path.lastIndexOf('.');
        if (dot < 0) return "application/octet-stream";
        return MIME.getOrDefault(path.substring(dot + 1).toLowerCase(), "application/octet-stream");
    }

    private static byte[] readAll(InputStream input) throws IOException {
        ByteArrayOutputStream buffer = new ByteArrayOutputStream();
        byte[] chunk = new byte[16 * 1024];
        int read;
        while ((read = input.read(chunk)) > 0) buffer.write(chunk, 0, read);
        return buffer.toByteArray();
    }

    @Override
    public void close() {
        running = false;
        if (serverSocket != null) {
            try { serverSocket.close(); } catch (IOException ignored) { /* noop */ }
            serverSocket = null;
        }
        if (acceptThread != null) {
            acceptThread.interrupt();
            acceptThread = null;
        }
    }
}
