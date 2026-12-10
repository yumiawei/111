package io.github.wq70.ephone;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.util.Log;
import androidx.core.content.FileProvider;
import androidx.core.content.pm.PackageInfoCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.plugin.WebView;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONObject;

@CapacitorPlugin(name = "EPhoneUpdater")
public class EPhoneUpdaterPlugin extends Plugin {
    private static final String BASE = "https://wq70.github.io/" + BuildConfig.UPDATE_CHANNEL + "/updates/";
    private static final String WEB_VERSION = "ephone-web-version.json";
    private static final long DOWNLOAD_LIMIT = 64L * 1024 * 1024;
    private static final long EXTRACT_LIMIT = 128L * 1024 * 1024;

    private record Update(String kind, String file, String hash, int version, String label) {}
    private record WebTrial(File folder, String previousPath) {}

    private final AtomicBoolean applying = new AtomicBoolean();
    private volatile Update candidate;
    private WebTrial trial;
    private volatile boolean webRolledBack;

    @PluginMethod
    public void check(PluginCall call) {
        execute(() -> {
            candidate = null;
            try {
                JSONObject release = fetchRelease();
                Update apk = readUpdate(release.getJSONObject("apk"), "apk", "versionCode", ".apk");
                JSONObject webDetails = release.getJSONObject("web");
                Update web = readUpdate(webDetails, "web", "revision", ".zip");
                Update next = null;
                if (apk.version() > BuildConfig.VERSION_CODE) {
                    next = apk;
                } else if (!webRolledBack && webDetails.getInt("apkVersionCode") == BuildConfig.VERSION_CODE &&
                    web.version() > currentWebRevision()) {
                    next = web;
                }
                candidate = next;
                JSObject result = new JSObject().put("versionName", BuildConfig.VERSION_NAME).put("webRolledBack", webRolledBack);
                if (next != null) result.put("kind", next.kind()).put("targetVersion", next.label());
                call.resolve(result);
            } catch (Exception error) {
                Log.w("EPhoneUpdater", "Update check failed", error);
                call.reject("检查更新失败，请检查网络后重试。");
            }
        });
    }

    @PluginMethod
    public void apply(PluginCall call) {
        Update update = candidate;
        if (update == null || !applying.compareAndSet(false, true)) {
            call.reject("请先检查更新，或等当前更新完成。");
            return;
        }
        if ("apk".equals(update.kind()) && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
            !getContext().getPackageManager().canRequestPackageInstalls()) {
            getActivity().runOnUiThread(() -> {
                try {
                    getActivity().startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + getContext().getPackageName())));
                    call.resolve(new JSObject().put("permissionRequired", true));
                } catch (RuntimeException error) {
                    call.reject("请在安卓设置中允许 EPhone 安装应用，再回来重试。");
                } finally {
                    applying.set(false);
                }
            });
            return;
        }

        execute(() -> {
            File downloaded = null;
            try {
                boolean apk = "apk".equals(update.kind());
                File parent = apk ? folder(getContext().getCacheDir(), "ephone-update-apk") : getContext().getCacheDir();
                downloaded = download(update, parent);
                if (apk) {
                    verifyApk(downloaded, update.version());
                    File installer = new File(parent, "EPhone-" + BuildConfig.UPDATE_CHANNEL + ".apk");
                    if (installer.exists() && !installer.delete()) throw new IOException("Cannot replace previous installer");
                    if (!downloaded.renameTo(installer)) throw new IOException("Cannot prepare verified installer");
                    openInstaller(call, installer);
                } else {
                    File root = folder(getContext().getFilesDir(), "ephone-web-updates");
                    File files = Files.createTempDirectory(root.toPath(), "web-").toFile();
                    try {
                        unpackWeb(downloaded, files, update.version());
                    } catch (Exception error) {
                        deleteTree(files);
                        throw error;
                    }
                    startWebTrial(call, files);
                }
            } catch (Exception error) {
                applying.set(false);
                Log.w("EPhoneUpdater", "Update could not be applied", error);
                call.reject("更新文件下载或检查失败，当前版本仍可使用。请稍后重试。");
            } finally {
                if (downloaded != null) downloaded.delete();
            }
        });
    }

    @PluginMethod
    public void confirmWebReady(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            WebTrial current = trial;
            if (current != null && current.folder().getAbsolutePath().equals(bridge.getServerBasePath())) {
                SharedPreferences prefs = getContext().getSharedPreferences(WebView.WEBVIEW_PREFS_NAME, Context.MODE_PRIVATE);
                prefs.edit().putString(WebView.CAP_SERVER_PATH, current.folder().getAbsolutePath()).apply();
                trial = null;
                candidate = null;
                applying.set(false);
                execute(() -> removeUnusedWebFolders(current.folder()));
            }
            call.resolve();
        });
    }

    private JSONObject fetchRelease() throws Exception {
        HttpsURLConnection connection = connect("latest.json");
        try (InputStream input = connection.getInputStream(); ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
            transfer(input, bytes, 16 * 1024, null);
            JSONObject release = new JSONObject(bytes.toString(StandardCharsets.UTF_8.name()));
            if (release.getInt("schema") != 1 || !BuildConfig.UPDATE_CHANNEL.equals(release.getString("channel")) ||
                !getContext().getPackageName().equals(release.getString("applicationId"))) {
                throw new IOException("Update manifest is for another app");
            }
            return release;
        } finally {
            connection.disconnect();
        }
    }

    private static Update readUpdate(JSONObject data, String kind, String versionKey, String extension) throws Exception {
        String file = data.getString("file");
        String hash = data.getString("sha256").toLowerCase(Locale.ROOT);
        int version = data.getInt(versionKey);
        String label = "apk".equals(kind) ? data.getString("versionName") : Integer.toString(version);
        if (!file.matches("[A-Za-z0-9_-][A-Za-z0-9_.-]{0,95}") || !file.endsWith(extension) ||
            !hash.matches("[0-9a-f]{64}") || version < 1 || !label.matches("[A-Za-z0-9_.-]{1,32}")) {
            throw new IOException("Invalid update description");
        }
        return new Update(kind, file, hash, version, label);
    }

    private int currentWebRevision() throws Exception {
        String base = bridge.getServerBasePath();
        File active = base == null ? null : new File(base, WEB_VERSION);
        try (InputStream input = active != null && active.isAbsolute() && active.isFile()
            ? new FileInputStream(active) : getContext().getAssets().open("public/" + WEB_VERSION)) {
            return readWebRevision(input);
        }
    }

    private static int readWebRevision(InputStream input) throws Exception {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        transfer(input, bytes, 256, null);
        return new JSONObject(bytes.toString(StandardCharsets.UTF_8.name())).getInt("revision");
    }

    private static HttpsURLConnection connect(String file) throws IOException {
        HttpsURLConnection connection = (HttpsURLConnection) new URL(BASE + file).openConnection();
        connection.setInstanceFollowRedirects(false);
        connection.setConnectTimeout(15000);
        connection.setReadTimeout(25000);
        connection.setUseCaches(false);
        connection.setRequestProperty("Cache-Control", "no-cache");
        if (connection.getResponseCode() != 200) {
            int status = connection.getResponseCode();
            connection.disconnect();
            throw new IOException("Update server responded with " + status);
        }
        return connection;
    }

    private static File download(Update update, File parent) throws Exception {
        File file = File.createTempFile("download-", "apk".equals(update.kind()) ? ".apk" : ".zip", parent);
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            HttpsURLConnection connection = connect(update.file());
            try (InputStream input = connection.getInputStream(); FileOutputStream output = new FileOutputStream(file)) {
                transfer(input, output, DOWNLOAD_LIMIT, digest);
            } finally {
                connection.disconnect();
            }
            StringBuilder hash = new StringBuilder(64);
            for (byte value : digest.digest()) hash.append(String.format(Locale.ROOT, "%02x", value & 0xff));
            if (!update.hash().contentEquals(hash)) throw new IOException("Update checksum did not match");
            return file;
        } catch (Exception error) {
            file.delete();
            throw error;
        }
    }

    private static long transfer(InputStream input, java.io.OutputStream output, long limit, MessageDigest digest)
        throws IOException {
        byte[] buffer = new byte[32768];
        long total = 0;
        int count;
        while ((count = input.read(buffer)) != -1) {
            total += count;
            if (total > limit) throw new IOException("Update size exceeded limit");
            output.write(buffer, 0, count);
            if (digest != null) digest.update(buffer, 0, count);
        }
        return total;
    }

    private void verifyApk(File file, int code) throws Exception {
        PackageManager manager = getContext().getPackageManager();
        int flags = Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
        PackageInfo current = manager.getPackageInfo(getContext().getPackageName(), flags);
        PackageInfo incoming = manager.getPackageArchiveInfo(file.getAbsolutePath(), flags);
        if (incoming == null || !current.packageName.equals(incoming.packageName) ||
            PackageInfoCompat.getLongVersionCode(incoming) != code || code <= PackageInfoCompat.getLongVersionCode(current) ||
            !signatures(current).equals(signatures(incoming))) {
            throw new IOException("Installer package, version, or signing certificate did not match");
        }
    }

    private static HashSet<Signature> signatures(PackageInfo info) throws IOException {
        Signature[] values = Build.VERSION.SDK_INT >= 28 && info.signingInfo != null
            ? info.signingInfo.getApkContentsSigners() : info.signatures;
        if (values == null || values.length == 0) throw new IOException("Missing signing certificate");
        return new HashSet<>(Arrays.asList(values));
    }

    private void openInstaller(PluginCall call, File installer) {
        getActivity().runOnUiThread(() -> {
            try {
                Uri file = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", installer);
                Intent intent = new Intent(Intent.ACTION_VIEW).setDataAndType(file, "application/vnd.android.package-archive")
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                getActivity().startActivity(intent);
                call.resolve(new JSObject());
            } catch (RuntimeException error) {
                call.reject("无法打开安卓安装界面，请检查安装许可后重试。", error);
            } finally {
                applying.set(false);
            }
        });
    }

    private static void unpackWeb(File archive, File target, int revision) throws Exception {
        String directory = target.getCanonicalPath() + File.separator;
        HashSet<String> paths = new HashSet<>();
        long remaining = EXTRACT_LIMIT;
        try (ZipInputStream zip = new ZipInputStream(new FileInputStream(archive))) {
            ZipEntry entry;
            while ((entry = zip.getNextEntry()) != null) {
                String name = entry.getName();
                if (name.contains("\\") || name.startsWith("/") || paths.size() >= 5000) {
                    throw new IOException("Invalid web file path");
                }
                File output = new File(target, name).getCanonicalFile();
                if (!output.getPath().startsWith(directory) || !paths.add(output.getPath())) {
                    throw new IOException("Invalid or repeated web file");
                }
                if (entry.isDirectory()) {
                    if (zip.read() != -1) throw new IOException("Unexpected directory content");
                    folder(output.getParentFile(), output.getName());
                } else {
                    File parent = output.getParentFile();
                    if (!parent.isDirectory() && !parent.mkdirs()) throw new IOException("Cannot create web folder");
                    try (FileOutputStream stream = new FileOutputStream(output)) {
                        remaining -= transfer(zip, stream, remaining, null);
                    }
                }
                zip.closeEntry();
            }
        }
        if (!new File(target, "index.html").isFile() || !new File(target, "mobile-runtime.js").isFile()) {
            throw new IOException("Missing EPhone entry files");
        }
        try (InputStream version = new FileInputStream(new File(target, WEB_VERSION))) {
            if (readWebRevision(version) != revision) throw new IOException("Web revision did not match");
        }
    }

    private void startWebTrial(PluginCall call, File files) {
        getActivity().runOnUiThread(() -> {
            WebTrial attempt = new WebTrial(files, bridge.getServerBasePath());
            trial = attempt;
            call.resolve(new JSObject());
            android.webkit.WebView view = bridge.getWebView();
            view.clearCache(false);
            bridge.setServerBasePath(files.getAbsolutePath());
            view.postDelayed(() -> {
                if (trial != attempt) return;
                trial = null;
                candidate = null;
                webRolledBack = true;
                applying.set(false);
                view.clearCache(false);
                String previous = attempt.previousPath();
                if (previous != null && new File(previous).isAbsolute() && new File(previous).isDirectory()) {
                    bridge.setServerBasePath(previous);
                } else {
                    bridge.setServerAssetPath("public");
                }
                execute(() -> deleteTree(files));
            }, 25000);
        });
    }

    private void removeUnusedWebFolders(File keep) {
        File[] folders = keep.getParentFile().listFiles((directory, name) -> name.startsWith("web-"));
        if (folders == null) return;
        for (File folder : folders) if (!keep.equals(folder)) deleteTree(folder);
    }

    private static File folder(File parent, String name) throws IOException {
        File result = new File(parent, name);
        if (!result.isDirectory() && !result.mkdirs()) throw new IOException("Cannot create update folder");
        return result;
    }

    private static void deleteTree(File directory) {
        File[] children = directory.listFiles();
        if (children != null) for (File child : children) deleteTree(child);
        directory.delete();
    }
}
