package com.ghost.assistant;

import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.os.SystemClock;

/**
 * 原生语音活动检测（VAD）。
 * 只用 AudioRecord 做能量检测，检测到一句话开始后立即释放麦克风，
 * 交给 WebView 的 SpeechRecognition / 上层 ASR，避免两路同时占用麦克风。
 */
public class AudioVad {

    public interface Listener {
        void onLevel(float level);
        void onSpeechStart();
        void onSpeechEnd();
    }

    private static final int SAMPLE_RATE = 16000;
    private static final float START_LEVEL = 0.07f;
    private static final float END_LEVEL = 0.03f;
    private static final long START_HOLD_MS = 280L;
    private static final long END_HOLD_MS = 900L;

    private AudioRecord record;
    private Thread thread;
    private volatile boolean running;
    private Listener listener;

    public synchronized boolean start(Listener target) {
        if (running) return true;
        int min = AudioRecord.getMinBufferSize(SAMPLE_RATE,
                AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
        record = new AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION,
                SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT,
                Math.max(min, 4096));
        if (record.getState() != AudioRecord.STATE_INITIALIZED) {
            record.release();
            record = null;
            return false;
        }
        listener = target;
        running = true;
        record.startRecording();
        thread = new Thread(this::loop, "ghost-vad");
        thread.start();
        return true;
    }

    private void loop() {
        short[] buffer = new short[1024];
        long aboveSince = 0L;
        long belowSince = 0L;
        boolean speaking = false;
        while (running) {
            int read = 0;
            try {
                read = record.read(buffer, 0, buffer.length);
            } catch (Exception error) {
                break;
            }
            if (read <= 0) continue;
            double sum = 0;
            for (int i = 0; i < read; i += 1) {
                double value = buffer[i] / 32768.0;
                sum += value * value;
            }
            float level = (float) Math.min(1.0, Math.sqrt(sum / read) * 8.0);
            Listener current = listener;
            if (current == null) break;
            current.onLevel(level);

            long now = SystemClock.elapsedRealtime();
            if (level > START_LEVEL) {
                if (aboveSince == 0L) aboveSince = now;
                if (!speaking && now - aboveSince >= START_HOLD_MS) {
                    speaking = true;
                    belowSince = 0L;
                    current.onSpeechStart();
                    break; // 麦克风交给 ASR
                }
            } else {
                aboveSince = 0L;
                if (speaking) {
                    if (belowSince == 0L) belowSince = now;
                    if (now - belowSince >= END_HOLD_MS) {
                        speaking = false;
                        current.onSpeechEnd();
                        break;
                    }
                }
            }
        }
    }

    public synchronized void stop() {
        running = false;
        AudioRecord current = record;
        record = null;
        if (current != null) {
            try { current.stop(); } catch (Exception ignored) { /* noop */ }
            try { current.release(); } catch (Exception ignored) { /* noop */ }
        }
        Thread worker = thread;
        thread = null;
        if (worker != null) {
            try { worker.join(300); } catch (InterruptedException ignored) { /* noop */ }
        }
        listener = null;
    }

    public synchronized boolean isRunning() {
        return running;
    }
}
