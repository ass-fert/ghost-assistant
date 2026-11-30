package com.ghost.assistant;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.speech.tts.TextToSpeech;
import android.widget.Toast;

/** 系统设置页跳转：悬浮窗、所有文件、电池白名单、应用详情、TTS 语音包。 */
public final class SystemIntents {

    private final Activity activity;

    SystemIntents(Activity activity) {
        this.activity = activity;
    }

    void openOverlaySettings() {
        activity.runOnUiThread(() -> {
            try {
                activity.startActivity(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                        Uri.parse("package:" + activity.getPackageName())));
            } catch (Throwable error) {
                activity.startActivity(new Intent(Settings.ACTION_SETTINGS));
            }
        });
    }

    void openAllFilesSettings() {
        activity.runOnUiThread(() -> {
            try {
                if (Build.VERSION.SDK_INT >= 30) {
                    activity.startActivity(new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,
                            Uri.parse("package:" + activity.getPackageName())));
                } else {
                    activity.startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                            Uri.parse("package:" + activity.getPackageName())));
                }
            } catch (Throwable error) {
                activity.startActivity(new Intent(Settings.ACTION_SETTINGS));
            }
        });
    }

    void requestBatteryExemption() {
        activity.runOnUiThread(() -> {
            try {
                activity.startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                        Uri.parse("package:" + activity.getPackageName())));
            } catch (Throwable error) {
                activity.startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
            }
        });
    }

    void openAppSettings() {
        activity.runOnUiThread(() -> activity.startActivity(new Intent(
                Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.parse("package:" + activity.getPackageName()))));
    }

    /**
     * 打开系统 TTS 的语音包管理。国产 ROM 上「安装语音数据」入口不一定存在，
     * 依次退到 TTS 设置、无障碍设置；都打不开时提示用户手动去系统设置装。
     */
    boolean openTtsVoiceData() {
        activity.runOnUiThread(() -> {
            if (startTtsSettings()) return;
            Toast.makeText(activity, "未找到系统语音设置，请到系统设置里安装 TTS 语音包", Toast.LENGTH_LONG).show();
        });
        return true;
    }

    private boolean startTtsSettings() {
        Intent[] candidates = new Intent[] {
                new Intent(TextToSpeech.Engine.ACTION_INSTALL_TTS_DATA),
                new Intent("com.android.settings.TTS_SETTINGS"),
                new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS),
        };
        for (Intent intent : candidates) {
            try {
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                activity.startActivity(intent);
                return true;
            } catch (Throwable ignored) {
                /* 换下一个候选入口 */
            }
        }
        return false;
    }
}
