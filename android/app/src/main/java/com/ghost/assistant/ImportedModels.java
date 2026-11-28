package com.ghost.assistant;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.util.Base64;
import android.util.Log;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.util.Locale;

/**
 * 把 ZIP 导入的 Live2D 模型落到应用私有目录，并在写入完成后压缩过大的贴图。
 * 目录结构：filesDir/models/<id>/<id>.model3.json + 资源文件。
 */
public final class ImportedModels {

    private static final String TAG = "GhostImport";
    private static final int MAX_TEXTURE = 2048;

    private ImportedModels() {
    }

    private static boolean validId(String id) {
        return id != null && id.matches("[a-zA-Z0-9_-]{1,48}");
    }

    public static File directory(Context context, String id) {
        return new File(new File(context.getFilesDir(), "models"), id);
    }

    public static synchronized boolean begin(Context context, String id) {
        if (!validId(id)) return false;
        File dir = directory(context, id);
        deleteRecursively(dir);
        return dir.mkdirs() || dir.isDirectory();
    }

    public static synchronized boolean writeChunk(Context context, String id, String relative, String base64, boolean append) {
        if (!validId(id) || relative == null || relative.isEmpty() || base64 == null) return false;
        String clean = relative.replace('\\', '/');
        if (clean.startsWith("/") || clean.contains("..") || clean.contains(":")) return false;
        File target = new File(directory(context, id), clean);
        try {
            File parent = target.getParentFile();
            if (parent != null && !parent.exists() && !parent.mkdirs()) return false;
            byte[] data = Base64.decode(base64, Base64.NO_WRAP);
            try (FileOutputStream out = new FileOutputStream(target, append)) {
                out.write(data);
            }
            return true;
        } catch (Exception error) {
            Log.w(TAG, "write " + clean + " failed", error);
            return false;
        }
    }

    public static synchronized String finish(Context context, String id) {
        if (!validId(id)) return "";
        File dir = directory(context, id);
        File json = new File(dir, id + ".model3.json");
        if (!json.isFile()) return "";
        downsampleTextures(dir);
        return dir.getAbsolutePath();
    }

    public static String path(Context context, String id) {
        if (!validId(id)) return "";
        File dir = directory(context, id);
        return new File(dir, id + ".model3.json").isFile() ? dir.getAbsolutePath() : "";
    }

    public static synchronized boolean delete(Context context, String id) {
        if (!validId(id)) return false;
        return deleteRecursively(directory(context, id));
    }

    /** 8192 贴图直接上 GPU 会 OOM，用 inSampleSize 在解码阶段缩小到 2048。 */
    private static void downsampleTextures(File dir) {
        File[] files = dir.listFiles();
        if (files == null) return;
        for (File file : files) {
            if (file.isDirectory()) {
                downsampleTextures(file);
                continue;
            }
            String name = file.getName().toLowerCase(Locale.ROOT);
            if (!(name.endsWith(".png") || name.endsWith(".jpg") || name.endsWith(".jpeg") || name.endsWith(".webp"))) continue;
            try {
                BitmapFactory.Options bounds = new BitmapFactory.Options();
                bounds.inJustDecodeBounds = true;
                BitmapFactory.decodeFile(file.getAbsolutePath(), bounds);
                int max = Math.max(bounds.outWidth, bounds.outHeight);
                if (max <= MAX_TEXTURE || max <= 0) continue;
                int sample = 1;
                while (max / sample > MAX_TEXTURE) sample *= 2;
                BitmapFactory.Options options = new BitmapFactory.Options();
                options.inSampleSize = sample;
                Bitmap bitmap = BitmapFactory.decodeFile(file.getAbsolutePath(), options);
                if (bitmap == null) continue;
                int longest = Math.max(bitmap.getWidth(), bitmap.getHeight());
                if (longest > MAX_TEXTURE) {
                    float scale = (float) MAX_TEXTURE / longest;
                    Bitmap scaled = Bitmap.createScaledBitmap(bitmap,
                            Math.max(1, Math.round(bitmap.getWidth() * scale)),
                            Math.max(1, Math.round(bitmap.getHeight() * scale)), true);
                    if (scaled != bitmap) bitmap.recycle();
                    bitmap = scaled;
                }
                File temp = new File(file.getParentFile(), file.getName() + ".tmp");
                try (FileOutputStream out = new FileOutputStream(temp)) {
                    bitmap.compress(Bitmap.CompressFormat.PNG, 100, out);
                }
                bitmap.recycle();
                if (temp.renameTo(file)) {
                    Log.i(TAG, "texture downsampled: " + file.getName());
                } else {
                    temp.delete();
                }
            } catch (Throwable error) {
                Log.w(TAG, "downsample failed: " + file.getName(), error);
            }
        }
    }

    private static boolean deleteRecursively(File file) {
        if (file == null || !file.exists()) return true;
        if (file.isDirectory()) {
            File[] children = file.listFiles();
            if (children != null) for (File child : children) deleteRecursively(child);
        }
        return file.delete();
    }
}
