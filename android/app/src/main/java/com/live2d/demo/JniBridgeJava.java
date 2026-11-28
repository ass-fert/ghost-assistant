/**
 * Copyright(c) Live2D Inc. All rights reserved.
 *
 * Use of this source code is governed by the Live2D Open Software license
 * that can be found at https://www.live2d.com/eula/live2d-open-software-license-agreement_en.html.
 */

package com.live2d.demo;

import android.app.Activity;
import android.content.Context;

import java.io.IOException;
import java.io.InputStream;

public class JniBridgeJava {
    // Native -----------------------------------------------------------------

    public static native void nativeOnStart();

    public static native void nativeOnPause();

    public static native void nativeOnStop();

    public static native void nativeOnDestroy();

    public static native void nativeOnSurfaceCreated();

    public static native void nativeOnSurfaceChanged(int width, int height);

    public static native void nativeOnDrawFrame();

    public static native void nativeOnTouchesBegan(float pointX, float pointY);

    public static native void nativeOnTouchesEnded(float pointX, float pointY);

    public static native void nativeOnTouchesMoved(float pointX, float pointY);

    public static native void nativeSetSpeaking(boolean speaking);

    public static native void nativeSetEmotion(int emotion);

    public static native void nativeSetParam(String id, float value);

    public static native void nativeSetModel(String directory);

    public static native void nativeSetModelPath(String absoluteDirectory);

    // Java -----------------------------------------------------------------

    public static void SetContext(Context context) {
        JniBridgeJava.context = context;
    }

    public static void SetActivityInstance(Activity activity) {
        activityInstance = activity;
    }

    public static byte[] LoadFile(String filePath) {
        InputStream fileData = null;
        try {
            java.io.File file = new java.io.File(filePath);
            if (file.isAbsolute()) {
                fileData = new java.io.FileInputStream(file);
            } else {
                fileData = context.getAssets().open(filePath);
            }
            int fileSize = fileData.available();
            byte[] fileBuffer = new byte[fileSize];
            int read = 0;
            while (read < fileSize) {
                int chunk = fileData.read(fileBuffer, read, fileSize - read);
                if (chunk <= 0) break;
                read += chunk;
            }
            return fileBuffer;
        } catch (IOException e) {
            e.printStackTrace();
            return null;
        } finally {
            try {
                if (fileData != null) {
                    fileData.close();
                }
            } catch (IOException e) {
                e.printStackTrace();
            }
        }
    }

    public static void MoveTaskToBack() {
        activityInstance.moveTaskToBack(true);
    }

    private static Activity activityInstance;
    private static Context context;
    private static final String LIBRARY_NAME = "Demo";


    static {
        System.loadLibrary(LIBRARY_NAME);
    }
}
