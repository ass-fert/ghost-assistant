package com.ghost.assistant.astrbot;

import android.content.Context;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.io.Writer;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 进程内 AstrBot 的平台桥：把 Chaquopy 暴露给同进程的 Node 线程。
 *
 * 为什么是回环 JSON 服务而不是 JNI：Node 跑在 nodejs-mobile 的独立线程，没有反向
 * JNI 调用的通道；而 AstrBot 的 pythonHost 契约本来就是 JSON in / JSON out
 * （见 server/astrbot/host/inprocess-host.mjs），所以一条 127.0.0.1 上的
 * 「一问一答 + 每行一个 JSON」就是最小、最可测的桥。
 *
 * 协议（版本 1，与 server/astrbot/host/python-bridge.mjs 一一对应）：
 *   请求 { "v":1, "token":"…", "op":"start|stop|status|logs|chat", "params":{…} }
 *   响应 { "ok":true, "data":… } / { "ok":false, "error":"…", "code":"…" }
 *
 * 约束（与四条模块边界一致）：
 *   1. 只监听 127.0.0.1，只接受回环对端；
 *   2. token 由平台层随机生成并只交给 Node，同一设备上的其它应用不能直接调；
 *   3. 这里不做任何业务判断：op 到 AstrBotHost 方法是直接映射；
 *   4. 不吞异常：Java/Python 的失败都变成 ok=false 返回，由 JS 侧决定回退。
 *
 * 只在 `-PghostAstrBot=on` 的构建里编译（见 android/app/build.gradle.kts 的 gated 块）。
 */
public final class PythonBridgeServer {

    public static final int PROTOCOL = 1;

    private static final String TAG = "GhostPythonBridge";
    private static final int MAX_REQUEST_CHARS = 1024 * 1024;
    private static final int CLIENT_TIMEOUT_MS = 15000;
    private static final int WORKERS = 6;
    private static final String LOOPBACK = "127.0.0.1";

    private static volatile PythonBridgeServer instance;

    private final Context context;
    private final String token;
    private final ServerSocket socket;
    private final ExecutorService workers;
    private final Thread acceptor;
    private volatile boolean closed = false;

    private PythonBridgeServer(Context context, String token) throws IOException {
        this.context = context;
        this.token = token;
        this.socket = new ServerSocket(0, 8, InetAddress.getByName(LOOPBACK));
        this.workers = Executors.newFixedThreadPool(WORKERS, (task) -> {
            Thread thread = new Thread(task, "ghost-python-bridge");
            thread.setDaemon(true);
            return thread;
        });
        this.acceptor = new Thread(this::acceptLoop, "ghost-python-bridge-accept");
        this.acceptor.setDaemon(true);
    }

    /**
     * 启动桥（幂等）。返回实际监听端口；NodeRunner 把它写进 Node 的启动参数。
     *
     * @param context 任意 Context（内部转 applicationContext）
     * @param token   至少 16 位的随机串，由平台层生成并持久化
     */
    public static synchronized int start(Context context, String token) throws IOException {
        if (token == null || token.length() < 16) {
            throw new IOException("Python 桥 token 至少 16 位");
        }
        if (instance != null && !instance.closed) return instance.port();
        instance = new PythonBridgeServer(context.getApplicationContext(), token);
        instance.acceptor.start();
        Log.i(TAG, "Python 桥已监听 " + LOOPBACK + ":" + instance.port());
        return instance.port();
    }

    /** 关闭桥与线程池；重复调用无副作用。 */
    public static synchronized void stop() {
        PythonBridgeServer current = instance;
        instance = null;
        if (current != null) current.close();
    }

    public int port() {
        return socket.getLocalPort();
    }

    private void acceptLoop() {
        while (!closed) {
            try {
                Socket client = socket.accept();
                workers.execute(() -> handle(client));
            } catch (IOException error) {
                if (!closed) Log.w(TAG, "accept 失败：" + error.getMessage());
                return;
            }
        }
    }

    private void handle(Socket client) {
        try (Socket connection = client) {
            if (!connection.getInetAddress().isLoopbackAddress()) {
                Log.w(TAG, "拒绝非回环连接：" + connection.getInetAddress());
                return;
            }
            connection.setSoTimeout(CLIENT_TIMEOUT_MS);
            BufferedReader reader = new BufferedReader(
                    new InputStreamReader(connection.getInputStream(), StandardCharsets.UTF_8));
            String line = readLine(reader);
            if (line == null) return;

            JSONObject response;
            try {
                response = handleRequest(new JSONObject(line));
            } catch (JSONException error) {
                response = failure("请求不是合法 JSON：" + error.getMessage(), "BRIDGE_BAD_REQUEST");
            } catch (Throwable error) {
                Log.e(TAG, "处理请求失败", error);
                response = failure(String.valueOf(error.getMessage()), "BRIDGE_INTERNAL");
            }

            Writer writer = new OutputStreamWriter(connection.getOutputStream(), StandardCharsets.UTF_8);
            writer.write(response.toString());
            writer.write('\n');
            writer.flush();
        } catch (SocketTimeoutException error) {
            Log.w(TAG, "客户端读取超时");
        } catch (IOException error) {
            Log.w(TAG, "连接处理失败：" + error.getMessage());
        }
    }

    private JSONObject handleRequest(JSONObject request) throws JSONException {
        if (request.optInt("v", 0) != PROTOCOL) {
            return failure("协议版本不匹配", "BRIDGE_BAD_VERSION");
        }
        if (!token.equals(request.optString("token", ""))) {
            return failure("token 不匹配", "BRIDGE_UNAUTHORIZED");
        }
        String op = request.optString("op", "");
        JSONObject params = request.optJSONObject("params");
        try {
            Object data = dispatch(op, params);
            JSONObject response = new JSONObject();
            response.put("ok", true);
            response.put("data", data == null ? new JSONObject() : data);
            return response;
        } catch (IllegalArgumentException error) {
            return failure(error.getMessage(), "BRIDGE_BAD_OP");
        } catch (Throwable error) {
            return failure(String.valueOf(error.getMessage()), "BRIDGE_PYTHON_ERROR");
        }
    }

    /** op → AstrBotHost 的直接映射；Python 侧返回的 JSON 原样转交，不做二次翻译。 */
    private Object dispatch(String op, JSONObject params) throws JSONException {
        AstrBotHost host = AstrBotHost.get();
        String payload = params == null ? "{}" : params.toString();
        switch (op) {
            case "start":
                return parseJson(host.start(context, payload));
            case "stop":
                return parseJson(host.stop(context));
            case "status":
                return parseJson(host.status(context));
            case "logs":
                return parseJson(host.logs(context, params == null ? 120 : params.optInt("limit", 120)));
            case "chat":
                return parseJson(host.chat(context, payload));
            default:
                throw new IllegalArgumentException("未知操作：" + op);
        }
    }

    private static Object parseJson(String json) throws JSONException {
        String text = json == null ? "" : json.trim();
        if (text.isEmpty()) return new JSONObject();
        if (text.startsWith("[")) return new JSONArray(text);
        return new JSONObject(text);
    }

    private static JSONObject failure(String message, String code) {
        JSONObject response = new JSONObject();
        try {
            response.put("ok", false);
            response.put("error", message == null || message.isEmpty() ? "未知错误" : message);
            response.put("code", code);
        } catch (JSONException ignored) {
            /* put(String,String) 不会抛，仅为满足编译期检查 */
        }
        return response;
    }

    private static String readLine(BufferedReader reader) throws IOException {
        StringBuilder builder = new StringBuilder();
        int ch;
        while ((ch = reader.read()) != -1) {
            if (ch == '\n') return builder.toString();
            if (builder.length() >= MAX_REQUEST_CHARS) throw new IOException("请求超过长度上限");
            builder.append((char) ch);
        }
        return builder.length() == 0 ? null : builder.toString();
    }

    private void close() {
        closed = true;
        try {
            socket.close();
        } catch (IOException ignored) {
            /* 已关闭 */
        }
        workers.shutdownNow();
    }
}
