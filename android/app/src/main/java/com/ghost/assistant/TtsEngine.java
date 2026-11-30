package com.ghost.assistant;

import android.content.Context;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * 系统 TTS 播报（Android 原生）。
 *
 * 为什么用系统引擎：WebView 的 SpeechSynthesis 在多数国产 ROM 上是空实现（没有音色，
 * 只会触发 error 或永不 onstart），播报就退化成「按字数等待」的静音动画。系统 TTS
 * 是唯一不引入模型体积、开箱可用的出声路径；音色取决于设备是否装了中文语音包。
 *
 * 音色方案：初始化后把设备已装的中文音色（{@link Voice}）枚举出来，按「语言 · 在线/本地 ·
 * 音质」生成可读标签交给设置面板；播报时按音色名回查并 {@code setVoice}，找不到或用「自动」
 * 时回到系统默认中文音色。只做四件事：初始化、列音色、播一句、停。
 */
public final class TtsEngine {

    private static final String TAG = "GhostTts";
    /** 设备上的中文音色偶尔会有几十个（含离线/在线成对），截断避免设置面板过长。 */
    private static final int MAX_VOICES = 32;

    private TextToSpeech engine;
    private volatile boolean initialized = false;
    private volatile boolean ready = false;
    private volatile List<Voice> voices = List.of();
    private volatile String engineName = "";
    private volatile String engineLabel = "";
    private Runnable onDone;

    public TtsEngine(Context context) {
        engine = new TextToSpeech(context.getApplicationContext(), status -> {
            if (status != TextToSpeech.SUCCESS || engine == null) {
                Log.w(TAG, "TTS 初始化失败，status=" + status);
                return;
            }
            initialized = true;
            onEngineReady();
        });
    }

    /** 初始化 / 语音包变更后重新就绪；缺少中文语音包时保持不可用，等用户装完再试。 */
    private synchronized void onEngineReady() {
        if (engine == null) return;
        if (!applyChineseLanguage()) {
            ready = false;
            voices = List.of();
            Log.w(TAG, "系统缺少中文语音包，TTS 不可用（可在系统语音设置里安装）");
            return;
        }
        engine.setOnUtteranceProgressListener(new UtteranceProgressListener() {
            @Override
            public void onStart(String utteranceId) {
                /* 开始事件暂不需要：JS 侧已在调用前进入 SPEAKING */
            }

            @Override
            public void onDone(String utteranceId) {
                Log.d(TAG, "播报完成：" + utteranceId);
                notifyDone();
            }

            @Override
            public void onError(String utteranceId) {
                Log.w(TAG, "播报失败：" + utteranceId);
                notifyDone();
            }
        });
        engineName = engine.getDefaultEngine();
        engineLabel = labelForEngine(engineName);
        voices = collectVoices(engine);
        ready = true;
        Voice voice = engine.getVoice();
        Log.i(TAG, "TTS 就绪（引擎=" + engineLabel + "，默认音色=" + (voice == null ? "?" : voice.getName())
                + "，中文音色 " + voices.size() + " 个）");
    }

    private boolean applyChineseLanguage() {
        int result = engine.setLanguage(Locale.SIMPLIFIED_CHINESE);
        if (result == TextToSpeech.LANG_MISSING_DATA || result == TextToSpeech.LANG_NOT_SUPPORTED) {
            // 简体中文包缺失时退回「中文」通用标签；再不行就明确标记不可用，
            // 由前端退回静音模拟，而不是拿英文引擎硬读中文（更糟）。
            result = engine.setLanguage(Locale.CHINESE);
        }
        return result != TextToSpeech.LANG_MISSING_DATA && result != TextToSpeech.LANG_NOT_SUPPORTED;
    }

    private String labelForEngine(String name) {
        if (name == null || name.isEmpty()) return "";
        try {
            for (TextToSpeech.EngineInfo info : engine.getEngines()) {
                if (info != null && name.equals(info.name)) {
                    return info.label == null || info.label.isEmpty() ? name : info.label;
                }
            }
        } catch (RuntimeException error) {
            Log.w(TAG, "读取 TTS 引擎列表失败", error);
        }
        return name;
    }

    /**
     * 语音包安装/切换后回到 App 时调用：重试初始化并重读音色列表。
     * 启动时缺中文语音包的情况也靠这里补一次，装完不必重启 App。
     */
    public synchronized boolean reloadVoices() {
        if (engine == null || !initialized) return false;
        try {
            if (!ready) {
                onEngineReady();
            } else if (!applyChineseLanguage()) {
                ready = false;
                voices = List.of();
            } else {
                voices = collectVoices(engine);
            }
        } catch (RuntimeException error) {
            Log.w(TAG, "重读音色失败", error);
            return false;
        }
        return ready;
    }

    /** 当前系统 TTS 引擎（设置面板显示「语音包装在哪」）。 */
    public String engineInfoJson() {
        try {
            JSONObject item = new JSONObject();
            item.put("name", engineName);
            item.put("label", engineLabel);
            return item.toString();
        } catch (Exception error) {
            return "{}";
        }
    }

    private void notifyDone() {
        Runnable callback = onDone;
        if (callback != null) callback.run();
    }

    /** 完成或失败时回调一次；由 MainActivity 绑定到 JS 的 window.__ghostTtsDone。 */
    public void setOnDone(Runnable callback) {
        this.onDone = callback;
    }

    public boolean isReady() {
        return ready && engine != null;
    }

    /* ---------------- 音色 ---------------- */

    /**
     * 设备已装的中文音色，JSON 数组 [{value, label}]。
     * value 是引擎内的音色名（调 {@link #speak} 时原样回传），label 给设置面板显示。
     */
    public String voicesJson() {
        try {
            List<Voice> list = voices;
            JSONArray array = new JSONArray();
            if (list.isEmpty()) return array.toString();

            // 同一语言可能同时有离线/在线、多个音质的音色；标签重名时补序号，避免下拉框里分不清
            Map<String, Integer> totals = new HashMap<>();
            List<String> labels = new ArrayList<>(list.size());
            for (Voice voice : list) {
                String label = labelOf(voice);
                labels.add(label);
                totals.merge(label, 1, Integer::sum);
            }
            Map<String, Integer> seen = new HashMap<>();
            for (int i = 0; i < list.size(); i += 1) {
                String label = labels.get(i);
                if (totals.getOrDefault(label, 0) > 1) {
                    int index = seen.merge(label, 1, Integer::sum);
                    label = label + " · 音色 " + index;
                }
                JSONObject item = new JSONObject();
                item.put("value", list.get(i).getName());
                item.put("label", label);
                array.put(item);
            }
            return array.toString();
        } catch (Exception error) {
            Log.w(TAG, "枚举音色失败", error);
            return "[]";
        }
    }

    private static List<Voice> collectVoices(TextToSpeech engine) {
        Set<Voice> all;
        try {
            all = engine.getVoices();
        } catch (RuntimeException error) {
            Log.w(TAG, "读取音色列表失败", error);
            return List.of();
        }
        if (all == null || all.isEmpty()) return List.of();
        List<Voice> chinese = new ArrayList<>();
        for (Voice voice : all) {
            if (voice != null && isChinese(voice.getLocale())) chinese.add(voice);
        }
        chinese.sort(Comparator.comparing(Voice::getName, String.CASE_INSENSITIVE_ORDER));
        if (chinese.size() > MAX_VOICES) chinese = new ArrayList<>(chinese.subList(0, MAX_VOICES));
        return List.copyOf(chinese);
    }

    /** 系统引擎的语言标签不统一（zh / cmn / yue），按语言前缀收口。 */
    private static boolean isChinese(Locale locale) {
        if (locale == null) return false;
        String language = locale.getLanguage().toLowerCase(Locale.ROOT);
        return language.startsWith("zh") || language.equals("cmn") || language.equals("yue");
    }

    private static String labelOf(Voice voice) {
        StringBuilder out = new StringBuilder(localeLabel(voice.getLocale()));
        out.append(voice.isNetworkConnectionRequired() ? " · 在线" : " · 本地");
        String quality = qualityLabel(voice.getQuality());
        if (!quality.isEmpty()) out.append(" · ").append(quality);
        return out.toString();
    }

    private static String localeLabel(Locale locale) {
        if (locale == null) return "中文";
        String language = locale.getLanguage().toLowerCase(Locale.ROOT);
        if (language.equals("yue")) return "粤语";
        String country = locale.getCountry();
        switch (country) {
            case "CN":
                return "中文（中国大陆）";
            case "TW":
                return "中文（台湾）";
            case "HK":
                return "中文（香港）";
            case "SG":
                return "中文（新加坡）";
            case "MO":
                return "中文（澳门）";
            default:
                break;
        }
        String script = locale.getScript();
        if ("Hans".equalsIgnoreCase(script)) return "中文（简体）";
        if ("Hant".equalsIgnoreCase(script)) return "中文（繁体）";
        if (language.equals("cmn")) return "中文（普通话）";
        if (country.isEmpty()) return "中文";
        return "中文（" + country + "）";
    }

    private static String qualityLabel(int quality) {
        switch (quality) {
            case Voice.QUALITY_VERY_LOW:
                return "低音质";
            case Voice.QUALITY_LOW:
                return "较低音质";
            case Voice.QUALITY_HIGH:
                return "高音质";
            case Voice.QUALITY_VERY_HIGH:
                return "极高音质";
            default:
                return "";
        }
    }

    /** 按音色名找设备上的音色；空名（自动）或找不到返回 null。 */
    private Voice findVoice(String name) {
        String wanted = name == null ? "" : name.trim();
        if (wanted.isEmpty()) return null;
        for (Voice voice : voices) {
            if (wanted.equals(voice.getName())) return voice;
        }
        Log.w(TAG, "找不到音色「" + wanted + "」，改用系统默认");
        return null;
    }

    /**
     * 播一句（打断前一句）；返回是否已被引擎接受。
     * voiceName 为空表示跟随系统默认中文音色；指定但不可用时同样回落，不静音。
     */
    public boolean speak(String text, float rate, String voiceName) {
        if (!ready || engine == null) return false;
        String value = text == null ? "" : text.trim();
        if (value.isEmpty()) return false;

        Voice voice = findVoice(voiceName);
        if (voice != null) {
            try {
                int result = engine.setVoice(voice);
                if (result != TextToSpeech.SUCCESS) {
                    Log.w(TAG, "设置音色失败：" + voice.getName() + "，result=" + result);
                    voice = null;
                }
            } catch (RuntimeException error) {
                Log.w(TAG, "设置音色异常：" + voice.getName(), error);
                voice = null;
            }
        }
        if (voice == null) applyDefaultLanguage();
        // setVoice / setLanguage 可能把语速重置成默认值，所以最后再设一次
        engine.setSpeechRate(Math.max(0.5f, Math.min(2.0f, rate)));

        int result = engine.speak(value, TextToSpeech.QUEUE_FLUSH, null, "ghost-" + System.nanoTime());
        Log.i(TAG, "播报 " + value.length() + " 字，音色=" + (voice == null ? "默认" : voice.getName())
                + "，result=" + result);
        return result == TextToSpeech.SUCCESS;
    }

    private void applyDefaultLanguage() {
        int result = engine.setLanguage(Locale.SIMPLIFIED_CHINESE);
        if (result == TextToSpeech.LANG_MISSING_DATA || result == TextToSpeech.LANG_NOT_SUPPORTED) {
            engine.setLanguage(Locale.CHINESE);
        }
    }

    public void stop() {
        if (engine != null) engine.stop();
    }

    public void shutdown() {
        ready = false;
        initialized = false;
        voices = List.of();
        engineName = "";
        engineLabel = "";
        onDone = null;
        if (engine != null) {
            engine.stop();
            engine.shutdown();
            engine = null;
        }
    }
}
