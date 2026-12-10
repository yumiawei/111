package io.github.wq70.ephone;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.Intent;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.util.Log;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.util.Locale;

@CapacitorPlugin(name = "BackupSaver")
public class BackupSaverPlugin extends Plugin {
    private static final String TAG = "EPhoneBackupSaver";
    private boolean pickerOpen;

    @PluginMethod
    public void save(PluginCall call) {
        try {
            File source = getBackupFile(call);
            Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType(source.getName().toLowerCase(Locale.ROOT).endsWith(".zip")
                ? "application/zip" : "application/json");
            intent.putExtra(Intent.EXTRA_TITLE, source.getName());

            getActivity().runOnUiThread(() -> {
                if (pickerOpen) {
                    call.reject("已有一个备份正在保存，请先完成或取消。");
                    return;
                }
                try {
                    pickerOpen = true;
                    startActivityForResult(call, intent, "onSaveResult");
                } catch (RuntimeException error) {
                    pickerOpen = false;
                    call.reject("无法打开 Android 文件选择器。", error);
                }
            });
        } catch (IOException error) {
            call.reject("找不到准备好的备份文件。", error);
        }
    }

    @ActivityCallback
    private void onSaveResult(PluginCall call, ActivityResult result) {
        pickerOpen = false;
        if (call == null) return;
        if (result.getResultCode() == Activity.RESULT_CANCELED) {
            call.resolve(new JSObject().put("saved", false));
            return;
        }
        Intent data = result.getData();
        Uri destination = data == null ? null : data.getData();
        if (result.getResultCode() != Activity.RESULT_OK || destination == null || !"content".equals(destination.getScheme())) {
            call.reject("无法获取所选的备份保存位置。");
            return;
        }

        execute(() -> writeBackup(call, destination));
    }

    private File getBackupFile(PluginCall call) throws IOException {
        String path = call.getString("path");
        String filename = call.getString("filename");
        if (path == null || filename == null) throw new IOException("Missing backup path");

        File exportDir = new File(getContext().getCacheDir(), "ephone-exports").getCanonicalFile();
        File file = new File(getContext().getCacheDir(), path).getCanonicalFile();
        File parent = file.getParentFile();
        if (parent == null || !exportDir.equals(parent.getParentFile()) ||
            !filename.equals(file.getName()) || !file.isFile()) {
            throw new IOException("Invalid backup path");
        }
        return file;
    }

    private void writeBackup(PluginCall call, Uri destination) {
        ContentResolver resolver = getContext().getContentResolver();
        try {
            try (FileInputStream input = new FileInputStream(getBackupFile(call));
                 OutputStream output = resolver.openOutputStream(destination, "w")) {
                if (output == null) throw new IOException("Could not open backup destination");
                byte[] buffer = new byte[64 * 1024];
                int count;
                while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
            }
            call.resolve(new JSObject().put("saved", true));
        } catch (IOException | RuntimeException error) {
            try {
                DocumentsContract.deleteDocument(resolver, destination);
            } catch (IOException | RuntimeException cleanupError) {
                Log.w(TAG, "Could not remove incomplete backup", cleanupError);
            }
            call.reject("备份写入失败，请检查存储空间或选择其他位置。", error);
        }
    }
}
