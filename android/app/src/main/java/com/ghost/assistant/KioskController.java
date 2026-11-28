package com.ghost.assistant;

import android.app.Activity;
import android.app.admin.DevicePolicyManager;
import android.content.ComponentName;
import android.util.Log;

/** Device Owner / Lock Task（Kiosk）控制。 */
public final class KioskController {

    private final Activity activity;

    KioskController(Activity activity) {
        this.activity = activity;
    }

    boolean isDeviceOwner() {
        DevicePolicyManager manager = activity.getSystemService(DevicePolicyManager.class);
        return manager != null && manager.isDeviceOwnerApp(activity.getPackageName());
    }

    boolean isEnabled() {
        return activity.getSharedPreferences("ghost", Activity.MODE_PRIVATE).getBoolean("kiosk", false);
    }

    boolean start() {
        if (!isDeviceOwner()) return false;
        DevicePolicyManager manager = activity.getSystemService(DevicePolicyManager.class);
        ComponentName admin = new ComponentName(activity, GhostDeviceAdmin.class);
        try {
            manager.setLockTaskPackages(admin, new String[]{activity.getPackageName()});
            activity.startLockTask();
            activity.getSharedPreferences("ghost", Activity.MODE_PRIVATE).edit().putBoolean("kiosk", true).apply();
            return true;
        } catch (Throwable error) {
            Log.w("GhostShell", "LockTask 启动失败", error);
            return false;
        }
    }

    void stop() {
        try {
            activity.stopLockTask();
        } catch (Throwable ignored) {
            /* 未处于锁定任务 */
        }
        activity.getSharedPreferences("ghost", Activity.MODE_PRIVATE).edit().putBoolean("kiosk", false).apply();
    }
}
