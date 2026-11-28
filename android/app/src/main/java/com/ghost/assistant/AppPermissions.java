package com.ghost.assistant;

import android.Manifest;
import android.app.Activity;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Environment;
import android.os.PowerManager;
import android.provider.Settings;
import android.util.Log;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * 运行时权限与权限状态。
 * 负责声明「哪些权限属于运行时权限」、按需申请，以及给设置页输出状态 JSON。
 */
public final class AppPermissions {

    private final Activity activity;

    AppPermissions(Activity activity) {
        this.activity = activity;
    }

    boolean has(String permission) {
        return activity.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED;
    }

    List<String> runtimePermissions() {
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

    void requestMissing(List<String> permissions, int code) {
        activity.runOnUiThread(() -> {
            List<String> missing = new ArrayList<>();
            for (String permission : permissions) {
                if (!has(permission)) missing.add(permission);
            }
            if (!missing.isEmpty()) {
                activity.requestPermissions(missing.toArray(new String[0]), code);
            }
        });
    }

    /** 首次启动只申请麦克风与通知，避免一上来弹十几个敏感权限。 */
    void requestCore() {
        List<String> core = new ArrayList<>();
        core.add(Manifest.permission.RECORD_AUDIO);
        if (Build.VERSION.SDK_INT >= 33) core.add(Manifest.permission.POST_NOTIFICATIONS);
        requestMissing(core, 1001);
    }

    void requestAll() {
        requestMissing(runtimePermissions(), 1002);
    }

    void requestMicrophone() {
        requestMissing(List.of(Manifest.permission.RECORD_AUDIO), 1001);
    }

    void requestBackgroundLocation() {
        if (Build.VERSION.SDK_INT < 29) return;
        requestMissing(List.of(Manifest.permission.ACCESS_BACKGROUND_LOCATION), 1003);
    }

    String statusJson(boolean deviceOwner, boolean kioskEnabled) {
        JSONObject status = new JSONObject();
        try {
            status.put("mic", has(Manifest.permission.RECORD_AUDIO));
            status.put("notifications", Build.VERSION.SDK_INT < 33 || has(Manifest.permission.POST_NOTIFICATIONS));
            status.put("contacts", has(Manifest.permission.READ_CONTACTS));
            status.put("phone", has(Manifest.permission.READ_PHONE_STATE) && has(Manifest.permission.CALL_PHONE));
            status.put("sms", has(Manifest.permission.READ_SMS) && has(Manifest.permission.SEND_SMS));
            status.put("location", has(Manifest.permission.ACCESS_FINE_LOCATION));
            status.put("backgroundLocation", Build.VERSION.SDK_INT < 29 || has(Manifest.permission.ACCESS_BACKGROUND_LOCATION));
            boolean bluetooth = Build.VERSION.SDK_INT >= 31
                    ? has(Manifest.permission.BLUETOOTH_SCAN) && has(Manifest.permission.BLUETOOTH_CONNECT)
                    : has(Manifest.permission.BLUETOOTH);
            status.put("bluetooth", bluetooth);
            status.put("media", Build.VERSION.SDK_INT >= 33
                    ? has(Manifest.permission.READ_MEDIA_IMAGES)
                    : has(Manifest.permission.READ_EXTERNAL_STORAGE));
            status.put("allFiles", Build.VERSION.SDK_INT >= 30 && Environment.isExternalStorageManager());
            status.put("overlay", Settings.canDrawOverlays(activity));
            PowerManager power = activity.getSystemService(PowerManager.class);
            status.put("battery", power != null && power.isIgnoringBatteryOptimizations(activity.getPackageName()));
            status.put("owner", deviceOwner);
            status.put("kiosk", kioskEnabled);
        } catch (Exception error) {
            Log.w("GhostShell", "权限状态序列化失败", error);
        }
        return status.toString();
    }
}
