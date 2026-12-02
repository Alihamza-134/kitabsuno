package com.kitabsuno.app;

import android.app.Activity;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Intent;
import android.content.UriPermission;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.ParcelFileDescriptor;
import android.os.StatFs;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;
import android.system.Os;
import android.system.StructStatVfs;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

@CapacitorPlugin(name = "LibraryFolder")
public class LibraryFolderPlugin extends Plugin {

    private static final String DIR_MIME = DocumentsContract.Document.MIME_TYPE_DIR;
    private static final ExecutorService IO_POOL = Executors.newCachedThreadPool();
    private static final int FINGERPRINT_SAMPLE_BYTES = 1024 * 1024;
    private static final int MAX_SLICE_BYTES = 2 * 1024 * 1024;
    private static final int MAX_INPLACE_SMALL_BYTES = 32 * 1024 * 1024;

    private static final Set<String> SUPPORTED_BOOK_EXTS = new HashSet<>(Arrays.asList(
        "pdf", "docx", "epub", "txt", "jpg", "jpeg", "png", "webp"
    ));

    private static class WriteSession {
        Uri treeUri;
        String parentDocId;
        Uri tempUri;
        String finalName;
        String tempName;
        ParcelFileDescriptor pfd;
        FileOutputStream fos;
    }

    private static class MediaWriteSession {
        File targetFile;
        File tempFile;
        FileOutputStream fos;
    }

    private static class DocEntry {
        String docId;
        String name;
        String mimeType;
        long size;
        long lastModified;
        int flags;

        boolean isDir() {
            return DIR_MIME.equals(mimeType);
        }
    }

    private final Map<String, WriteSession> writeSessions = new ConcurrentHashMap<>();
    private final Map<String, MediaWriteSession> mediaWriteSessions = new ConcurrentHashMap<>();
    private final Map<String, AtomicBoolean> activeFolderScans = new ConcurrentHashMap<>();

    // =========================================================================
    // Add-on D1: Automatic WhatsApp-style Persistent Media Root & Two-Tier Cache
    // =========================================================================

    private File resolvePersistentRootDir() throws IOException {
        File chosenBase = null;
        File[] mediaDirs = getContext().getExternalMediaDirs();
        if (mediaDirs != null) {
            for (File d : mediaDirs) {
                if (d != null) {
                    if (!d.exists()) {
                        d.mkdirs();
                    }
                    if (d.exists() && d.canWrite()) {
                        chosenBase = d;
                        break;
                    }
                }
            }
        }
        if (chosenBase == null) {
            chosenBase = getContext().getFilesDir();
        }
        File root = new File(chosenBase, "KitabSuno");
        if (!root.exists() && !root.mkdirs()) {
            throw new IOException("Cannot initialize persistent library directory: " + root.getAbsolutePath());
        }
        return root;
    }

    private File resolveAppCacheRootDir() throws IOException {
        File base = getContext().getExternalCacheDir();
        if (base == null || (!base.exists() && !base.mkdirs()) || !base.canWrite()) {
            base = getContext().getCacheDir();
        }
        File cacheRoot = new File(base, "KitabSunoCache");
        if (!cacheRoot.exists() && !cacheRoot.mkdirs()) {
            throw new IOException("Cannot create cache directory: " + cacheRoot.getAbsolutePath());
        }
        return cacheRoot;
    }

    private File resolveSafeMediaFile(File root, String relPath) throws IOException {
        if (relPath == null || relPath.trim().isEmpty()) {
            throw new IOException("Empty path");
        }
        String norm = relPath.replace("\\", "/");
        while (norm.startsWith("/")) {
            norm = norm.substring(1);
        }
        if (norm.contains("..")) {
            throw new IOException("Invalid relative path: " + relPath);
        }
        File candidate = new File(root, norm);
        String rootCanon = root.getCanonicalPath();
        String candCanon = candidate.getCanonicalPath();
        if (!candCanon.equals(rootCanon) && !candCanon.startsWith(rootCanon + File.separator)) {
            throw new IOException("Path escapes root directory: " + relPath);
        }
        return candidate;
    }

    @PluginMethod
    public void openPersistentRoot(PluginCall call) {
        IO_POOL.execute(() -> {
            try {
                File root = resolvePersistentRootDir();
                File cacheRoot = resolveAppCacheRootDir();
                File booksDir = new File(root, "books");
                if (!booksDir.exists()) {
                    booksDir.mkdirs();
                }

                boolean hasLibraryJson =
                    new File(root, "library.json").isFile() ||
                    new File(root, "library.json.bak").isFile();
                boolean hasBooksDir = false;
                if (booksDir.isDirectory()) {
                    File[] children = booksDir.listFiles();
                    if (children != null) {
                        for (File c : children) {
                            if (c.isDirectory()) {
                                hasBooksDir = true;
                                break;
                            }
                        }
                    }
                }

                long availableBytes = queryFileAvailableBytes(root);
                long usedBytes = computeFileSizeRecursive(root);
                long cacheBytes = computeFileSizeRecursive(cacheRoot);

                JSObject res = new JSObject();
                res.put("ok", true);
                res.put("persistentPath", root.getAbsolutePath());
                res.put("cachePath", cacheRoot.getAbsolutePath());
                res.put("displayName", "Android/media/" + getContext().getPackageName() + "/KitabSuno");
                res.put("hasLibraryJson", hasLibraryJson);
                res.put("hasBooksDir", hasBooksDir);
                res.put("availableBytes", availableBytes);
                res.put("usedBytes", usedBytes);
                res.put("cacheBytes", cacheBytes);
                call.resolve(res);
            } catch (Exception e) {
                call.reject("PERSISTENT_ROOT_FAILED", e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void openPersistentFolderInFiles(PluginCall call) {
        try {
            File root = resolvePersistentRootDir();
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                String relSuffix = "Android/media/" + getContext().getPackageName() + "/KitabSuno";
                Uri docUri = Uri.parse(
                    "content://com.android.externalstorage.documents/document/primary%3A"
                        + Uri.encode(relSuffix)
                );
                intent.setDataAndType(docUri, "vnd.android.document/directory");
            } else {
                intent.setDataAndType(Uri.fromFile(root), "*/*");
            }
            getContext().startActivity(intent);
            JSObject out = new JSObject();
            out.put("opened", true);
            out.put("path", root.getAbsolutePath());
            call.resolve(out);
        } catch (Exception e) {
            JSObject out = new JSObject();
            out.put("opened", false);
            out.put("message", e.getMessage());
            call.resolve(out);
        }
    }

    @PluginMethod
    public void mediaGetStorageInfo(PluginCall call) {
        IO_POOL.execute(() -> {
            try {
                File root = resolvePersistentRootDir();
                File cacheRoot = resolveAppCacheRootDir();
                JSObject out = new JSObject();
                out.put("availableBytes", queryFileAvailableBytes(root));
                out.put("usedBytes", computeFileSizeRecursive(root));
                out.put("cacheBytes", computeFileSizeRecursive(cacheRoot));
                out.put("persistentPath", root.getAbsolutePath());
                out.put("cachePath", cacheRoot.getAbsolutePath());
                call.resolve(out);
            } catch (Exception e) {
                call.reject("STORAGE_INFO_FAILED", e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void mediaReadTextFile(PluginCall call) {
        String relPath = call.getString("path", "");
        if (relPath == null || relPath.isEmpty()) {
            call.reject("INVALID_ARGS", "path is required");
            return;
        }
        IO_POOL.execute(() -> {
            try {
                File root = resolvePersistentRootDir();
                File target = resolveSafeMediaFile(root, relPath);
                boolean recoveredFromBackup = false;
                if (!target.isFile()) {
                    File bak = new File(target.getParentFile(), target.getName() + ".bak");
                    if (bak.isFile()) {
                        target = bak;
                        recoveredFromBackup = true;
                    }
                }
                if (!target.isFile()) {
                    JSObject out = new JSObject();
                    out.put("exists", false);
                    out.put("content", "");
                    call.resolve(out);
                    return;
                }
                byte[] bytes = readAllBytesFromFile(target);
                JSObject out = new JSObject();
                out.put("exists", true);
                out.put("content", new String(bytes, StandardCharsets.UTF_8));
                out.put("recoveredFromBackup", recoveredFromBackup);
                out.put("size", bytes.length);
                call.resolve(out);
            } catch (Exception e) {
                call.reject("READ_FAILED", e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void mediaWriteTextAtomic(PluginCall call) {
        String relPath = call.getString("path", "");
        String content = call.getString("content", "");
        if (relPath == null || relPath.isEmpty()) {
            call.reject("INVALID_ARGS", "path is required");
            return;
        }
        IO_POOL.execute(() -> {
            try {
                File root = resolvePersistentRootDir();
                File target = resolveSafeMediaFile(root, relPath);
                byte[] bytes = (content != null ? content : "").getBytes(StandardCharsets.UTF_8);
                writeMediaFileAtomic(target, bytes, shouldKeepBackupForPath(relPath));
                JSObject out = new JSObject();
                out.put("ok", true);
                out.put("bytes", bytes.length);
                call.resolve(out);
            } catch (IOException ioe) {
                call.reject(isLowSpaceException(ioe) ? "LOW_STORAGE" : "WRITE_FAILED", ioe.getMessage(), ioe);
            } catch (Exception e) {
                call.reject("WRITE_FAILED", e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void mediaAppendTextLines(PluginCall call) {
        String relPath = call.getString("path", "");
        String content = call.getString("content", "");
        if (relPath == null || relPath.isEmpty()) {
            call.reject("INVALID_ARGS", "path is required");
            return;
        }
        IO_POOL.execute(() -> {
            try {
                File root = resolvePersistentRootDir();
                File target = resolveSafeMediaFile(root, relPath);
                File parent = target.getParentFile();
                if (parent != null && !parent.exists()) {
                    parent.mkdirs();
                }
                byte[] bytes = (content != null ? content : "").getBytes(StandardCharsets.UTF_8);
                synchronized (LibraryFolderPlugin.class) {
                    try (FileOutputStream fos = new FileOutputStream(target, true)) {
                        fos.write(bytes);
                        fos.flush();
                        fos.getFD().sync();
                    }
                }
                JSObject out = new JSObject();
                out.put("ok", true);
                out.put("bytes", bytes.length);
                call.resolve(out);
            } catch (IOException ioe) {
                call.reject(isLowSpaceException(ioe) ? "LOW_STORAGE" : "WRITE_FAILED", ioe.getMessage(), ioe);
            } catch (Exception e) {
                call.reject("WRITE_FAILED", e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void mediaReadBinaryFile(PluginCall call) {
        String relPath = call.getString("path", "");
        if (relPath == null || relPath.isEmpty()) {
            call.reject("INVALID_ARGS", "path is required");
            return;
        }
        IO_POOL.execute(() -> {
            try {
                File root = resolvePersistentRootDir();
                File target = resolveSafeMediaFile(root, relPath);
                if (!target.isFile()) {
                    JSObject out = new JSObject();
                    out.put("exists", false);
                    call.resolve(out);
                    return;
                }
                byte[] bytes = readAllBytesFromFile(target);
                JSObject out = new JSObject();
                out.put("exists", true);
                out.put("base64", Base64.encodeToString(bytes, Base64.NO_WRAP));
                out.put("size", bytes.length);
                call.resolve(out);
            } catch (Exception e) {
                call.reject("READ_BINARY_FAILED", e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void mediaWriteBinaryAtomic(PluginCall call) {
        String relPath = call.getString("path", "");
        String b64 = call.getString("base64", "");
        if (relPath == null || relPath.isEmpty()) {
            call.reject("INVALID_ARGS", "path is required");
            return;
        }
        IO_POOL.execute(() -> {
            try {
                File root = resolvePersistentRootDir();
                File target = resolveSafeMediaFile(root, relPath);
                byte[] bytes = Base64.decode(b64 != null ? b64 : "", Base64.DEFAULT);
                writeMediaFileAtomic(target, bytes, false);
                JSObject out = new JSObject();
                out.put("ok", true);
                out.put("bytes", bytes.length);
                call.resolve(out);
            } catch (IOException ioe) {
                call.reject(isLowSpaceException(ioe) ? "LOW_STORAGE" : "WRITE_FAILED", ioe.getMessage(), ioe);
            } catch (Exception e) {
                call.reject("WRITE_FAILED", e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void mediaBeginBinaryWrite(PluginCall call) {
        String relPath = call.getString("path", "");
        Long expectedBytesObj = call.getLong("expectedBytes", 0L);
        long expectedBytes = expectedBytesObj != null ? expectedBytesObj : 0L;
        if (relPath == null || relPath.isEmpty()) {
            call.reject("INVALID_ARGS", "path is required");
            return;
        }
        IO_POOL.execute(() -> {
            try {
                File root = resolvePersistentRootDir();
                if (expectedBytes > 0) {
                    long avail = queryFileAvailableBytes(root);
                    if (avail > 0 && avail < expectedBytes + (2L * 1024L * 1024L)) {
                        call.reject("LOW_STORAGE", "Not enough free storage space for this file.");
                        return;
                    }
                }
                File target = resolveSafeMediaFile(root, relPath);
                File parent = target.getParentFile();
                if (parent != null && !parent.exists()) {
                    parent.mkdirs();
                }
                File tempFile = new File(
                    parent,
                    target.getName() + ".tmp." + System.currentTimeMillis() + "." + UUID.randomUUID().toString().substring(0, 6)
                );
                FileOutputStream fos = new FileOutputStream(tempFile);
                String sessionId = UUID.randomUUID().toString();
                MediaWriteSession s = new MediaWriteSession();
                s.targetFile = target;
                s.tempFile = tempFile;
                s.fos = fos;
                mediaWriteSessions.put(sessionId, s);
                JSObject out = new JSObject();
                out.put("sessionId", sessionId);
                call.resolve(out);
            } catch (IOException ioe) {
                call.reject(isLowSpaceException(ioe) ? "LOW_STORAGE" : "WRITE_FAILED", ioe.getMessage(), ioe);
            } catch (Exception e) {
                call.reject("WRITE_FAILED", e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void mediaAppendBinaryChunk(PluginCall call) {
        String sessionId = call.getString("sessionId", "");
        String b64 = call.getString("base64", "");
        MediaWriteSession session = sessionId != null ? mediaWriteSessions.get(sessionId) : null;
        if (session == null) {
            call.reject("INVALID_SESSION", "Write session not found");
            return;
        }
        IO_POOL.execute(() -> {
            try {
                byte[] chunk = Base64.decode(b64 != null ? b64 : "", Base64.DEFAULT);
                synchronized (session) {
                    session.fos.write(chunk);
                }
                JSObject out = new JSObject();
                out.put("ok", true);
                out.put("bytes", chunk.length);
                call.resolve(out);
            } catch (IOException ioe) {
                call.reject(isLowSpaceException(ioe) ? "LOW_STORAGE" : "WRITE_FAILED", ioe.getMessage(), ioe);
            } catch (Exception e) {
                call.reject("WRITE_FAILED", e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void mediaFinishBinaryWrite(PluginCall call) {
        String sessionId = call.getString("sessionId", "");
        boolean cancel = Boolean.TRUE.equals(call.getBoolean("cancel", false));
        MediaWriteSession session = sessionId != null ? mediaWriteSessions.remove(sessionId) : null;
        if (session == null) {
            JSObject out = new JSObject();
            out.put("ok", cancel);
            call.resolve(out);
            return;
        }
        IO_POOL.execute(() -> {
            try {
                synchronized (session) {
                    try {
                        if (!cancel) {
                            session.fos.flush();
                            session.fos.getFD().sync();
                        }
                    } finally {
                        try {
                            session.fos.close();
                        } catch (Exception ignored) {
                        }
                    }
                }
                if (cancel) {
                    session.tempFile.delete();
                    JSObject out = new JSObject();
                    out.put("ok", true);
                    call.resolve(out);
                    return;
                }
                commitMediaTempFile(session.tempFile, session.targetFile, false);
                JSObject out = new JSObject();
                out.put("ok", true);
                call.resolve(out);
            } catch (Exception e) {
                session.tempFile.delete();
                call.reject("WRITE_FAILED", e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void mediaReadBinarySlice(PluginCall call) {
        String relPath = call.getString("path", "");
        long offset = call.getLong("offset", 0L);
        int length = call.getInt("length", 65536);
        if (relPath == null || relPath.isEmpty()) {
            call.reject("INVALID_ARGS", "path is required");
            return;
        }
        IO_POOL.execute(() -> {
            try {
                File root = resolvePersistentRootDir();
                File target = resolveSafeMediaFile(root, relPath);
                if (!target.isFile()) {
                    call.reject("NOT_FOUND", "File not found: " + relPath);
                    return;
                }
                byte[] outBytes = readSliceFromFile(target, offset, length);
                JSObject out = new JSObject();
                out.put("base64", Base64.encodeToString(outBytes, Base64.NO_WRAP));
                out.put("bytesRead", outBytes.length);
                call.resolve(out);
            } catch (Exception e) {
                call.reject("SLICE_READ_FAILED", e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void mediaGetFileInfo(PluginCall call) {
        String relPath = call.getString("path", "");
        if (relPath == null || relPath.isEmpty()) {
            call.reject("INVALID_ARGS", "path is required");
            return;
        }
        IO_POOL.execute(() -> {
            try {
                File root = resolvePersistentRootDir();
                File target = resolveSafeMediaFile(root, relPath);
                JSObject out = new JSObject();
                if (!target.exists() || target.isDirectory()) {
                    out.put("exists", false);
                    out.put("size", 0);
                } else {
                    out.put("exists", true);
                    out.put("size", target.length());
                    out.put("lastModified", target.lastModified());
                }
                call.resolve(out);
            } catch (Exception e) {
                call.reject("INFO_FAILED", e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void mediaListDir(PluginCall call) {
        String relPath = call.getString("path", "");
        IO_POOL.execute(() -> {
            try {
                File root = resolvePersistentRootDir();
                File dir = (relPath == null || relPath.isEmpty())
                    ? root
                    : resolveSafeMediaFile(root, relPath);
                JSArray items = new JSArray();
                if (dir.isDirectory()) {
                    File[] children = dir.listFiles();
                    if (children != null) {
                        for (File c : children) {
                            String name = c.getName();
                            if (name.contains(".tmp.")) {
                                if (System.currentTimeMillis() - c.lastModified() > 120_000L) {
                                    deleteFileRecursive(c);
                                }
                                continue;
                            }
                            if (name.endsWith(".bak")) continue;
                            JSObject obj = new JSObject();
                            obj.put("name", name);
                            obj.put("isDir", c.isDirectory());
                            obj.put("size", c.isFile() ? c.length() : 0L);
                            obj.put("lastModified", c.lastModified());
                            items.put(obj);
                        }
                    }
                }
                JSObject out = new JSObject();
                out.put("entries", items);
                call.resolve(out);
            } catch (Exception e) {
                call.reject("LIST_FAILED", e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void mediaDeletePath(PluginCall call) {
        String relPath = call.getString("path", "");
        if (relPath == null || relPath.isEmpty()) {
            call.reject("INVALID_ARGS", "path is required");
            return;
        }
        IO_POOL.execute(() -> {
            try {
                File root = resolvePersistentRootDir();
                File target = resolveSafeMediaFile(root, relPath);
                File bak = new File(target.getParentFile(), target.getName() + ".bak");
                boolean existed = target.exists() || bak.exists();
                if (target.exists()) {
                    deleteFileRecursive(target);
                }
                if (bak.exists()) {
                    deleteFileRecursive(bak);
                }
                if (target.exists()) {
                    call.reject("DELETE_FAILED", "Could not remove path completely: " + relPath);
                    return;
                }
                JSObject out = new JSObject();
                out.put("deleted", true);
                out.put("existed", existed);
                call.resolve(out);
            } catch (Exception e) {
                call.reject("DELETE_FAILED", e.getMessage(), e);
            }
        });
    }

    // ---------- App Cache Tier (Covers, Thumbnails, Rendered Pages) ----------

    @PluginMethod
    public void cacheGetStats(PluginCall call) {
        IO_POOL.execute(() -> {
            try {
                File cacheRoot = resolveAppCacheRootDir();
                List<File> all = new ArrayList<>();
                collectFilesFlat(cacheRoot, all);
                long sum = 0L;
                for (File f : all) sum += f.length();
                JSObject out = new JSObject();
                out.put("cachePath", cacheRoot.getAbsolutePath());
                out.put("cacheBytes", sum);
                out.put("fileCount", all.size());
                call.resolve(out);
            } catch (Exception e) {
                call.reject("CACHE_STATS_FAILED", e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void cacheWriteFile(PluginCall call) {
        String key = call.getString("key", "");
        String b64 = call.getString("base64", "");
        if (key == null || key.isEmpty()) {
            call.reject("INVALID_ARGS", "key is required");
            return;
        }
        IO_POOL.execute(() -> {
            try {
                File cacheRoot = resolveAppCacheRootDir();
                File target = resolveSafeMediaFile(cacheRoot, key);
                byte[] bytes = Base64.decode(b64 != null ? b64 : "", Base64.DEFAULT);
                writeMediaFileAtomic(target, bytes, false);
                target.setLastModified(System.currentTimeMillis());
                JSObject out = new JSObject();
                out.put("ok", true);
                out.put("bytes", bytes.length);
                call.resolve(out);
            } catch (Exception e) {
                call.reject("CACHE_WRITE_FAILED", e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void cacheReadFile(PluginCall call) {
        String key = call.getString("key", "");
        if (key == null || key.isEmpty()) {
            call.reject("INVALID_ARGS", "key is required");
            return;
        }
        IO_POOL.execute(() -> {
            try {
                File cacheRoot = resolveAppCacheRootDir();
                File target = resolveSafeMediaFile(cacheRoot, key);
                if (!target.isFile()) {
                    JSObject out = new JSObject();
                    out.put("exists", false);
                    call.resolve(out);
                    return;
                }
                target.setLastModified(System.currentTimeMillis());
                byte[] bytes = readAllBytesFromFile(target);
                JSObject out = new JSObject();
                out.put("exists", true);
                out.put("base64", Base64.encodeToString(bytes, Base64.NO_WRAP));
                out.put("bytes", bytes.length);
                call.resolve(out);
            } catch (Exception e) {
                call.reject("CACHE_READ_FAILED", e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void cacheDeletePrefix(PluginCall call) {
        String prefix = call.getString("prefix", "");
        if (prefix == null || prefix.isEmpty()) {
            JSObject out = new JSObject();
            out.put("deleted", true);
            call.resolve(out);
            return;
        }
        IO_POOL.execute(() -> {
            try {
                File cacheRoot = resolveAppCacheRootDir();
                File target = resolveSafeMediaFile(cacheRoot, prefix);
                if (target.exists()) {
                    deleteFileRecursive(target);
                }
                JSObject out = new JSObject();
                out.put("deleted", true);
                call.resolve(out);
            } catch (Exception e) {
                call.reject("CACHE_DELETE_FAILED", e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void cacheEvictLru(PluginCall call) {
        Long maxBytesObj = call.getLong("maxBytes", 250L * 1024L * 1024L);
        long maxBytes = Math.max(8L * 1024L * 1024L, maxBytesObj != null ? maxBytesObj : 250L * 1024L * 1024L);
        IO_POOL.execute(() -> {
            try {
                File cacheRoot = resolveAppCacheRootDir();
                List<File> files = new ArrayList<>();
                collectFilesFlat(cacheRoot, files);
                long total = 0L;
                for (File f : files) total += f.length();

                int evicted = 0;
                if (total > maxBytes) {
                    Collections.sort(files, new Comparator<File>() {
                        @Override
                        public int compare(File a, File b) {
                            return Long.compare(a.lastModified(), b.lastModified());
                        }
                    });
                    for (File f : files) {
                        if (total <= maxBytes) break;
                        long len = f.length();
                        if (f.delete()) {
                            total -= len;
                            evicted++;
                        }
                    }
                }
                JSObject out = new JSObject();
                out.put("ok", true);
                out.put("evicted", evicted);
                out.put("remainingBytes", Math.max(0L, total));
                call.resolve(out);
            } catch (Exception e) {
                call.reject("CACHE_EVICT_FAILED", e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void cacheClearAll(PluginCall call) {
        IO_POOL.execute(() -> {
            try {
                File cacheRoot = resolveAppCacheRootDir();
                File[] children = cacheRoot.listFiles();
                if (children != null) {
                    for (File c : children) {
                        deleteFileRecursive(c);
                    }
                }
                JSObject out = new JSObject();
                out.put("ok", true);
                call.resolve(out);
            } catch (Exception e) {
                call.reject("CACHE_CLEAR_FAILED", e.getMessage(), e);
            }
        });
    }

    // =========================================================================
    // Add-on F: In-Place Document & Folder SAF Pickers + Native Streaming Reads
    // =========================================================================

    @PluginMethod
    public void pickBookFiles(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[] {
            "application/pdf",
            "application/epub+zip",
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            "text/plain",
            "image/*"
        });
        intent.addFlags(
            Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
        );
        startActivityForResult(call, intent, "handlePickBookFilesResult");
    }

    @ActivityCallback
    private void handlePickBookFilesResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            JSObject out = new JSObject();
            out.put("cancelled", true);
            out.put("files", new JSArray());
            call.resolve(out);
            return;
        }
        Intent data = result.getData();
        List<Uri> uris = new ArrayList<>();
        ClipData clip = data.getClipData();
        if (clip != null && clip.getItemCount() > 0) {
            for (int i = 0; i < clip.getItemCount(); i++) {
                Uri u = clip.getItemAt(i).getUri();
                if (u != null) uris.add(u);
            }
        } else if (data.getData() != null) {
            uris.add(data.getData());
        }
        if (uris.isEmpty()) {
            JSObject out = new JSObject();
            out.put("cancelled", true);
            out.put("files", new JSArray());
            call.resolve(out);
            return;
        }

        IO_POOL.execute(() -> {
            ContentResolver resolver = getContext().getContentResolver();
            JSArray filesArr = new JSArray();
            for (Uri u : uris) {
                boolean persisted = false;
                try {
                    resolver.takePersistableUriPermission(u, Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    persisted = true;
                } catch (Exception ignored) {
                    persisted = hasPersistedReadPermission(resolver, u);
                }
                JSObject item = queryDocumentMetadataJson(resolver, u);
                item.put("uri", u.toString());
                item.put("persisted", persisted);
                filesArr.put(item);
            }
            JSObject out = new JSObject();
            out.put("cancelled", false);
            out.put("files", filesArr);
            call.resolve(out);
        });
    }

    @PluginMethod
    public void pickSourceFolder(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        intent.addFlags(
            Intent.FLAG_GRANT_READ_URI_PERMISSION
                | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
                | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION
        );
        startActivityForResult(call, intent, "handlePickSourceFolderResult");
    }

    @ActivityCallback
    private void handlePickSourceFolderResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            JSObject res = new JSObject();
            res.put("cancelled", true);
            call.resolve(res);
            return;
        }
        Uri treeUri = result.getData().getData();
        if (treeUri == null) {
            JSObject res = new JSObject();
            res.put("cancelled", true);
            call.resolve(res);
            return;
        }
        ContentResolver resolver = getContext().getContentResolver();
        try {
            resolver.takePersistableUriPermission(treeUri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
        } catch (Exception ignored) {
        }
        IO_POOL.execute(() -> {
            String rootDocId = DocumentsContract.getTreeDocumentId(treeUri);
            String name = getDisplayNameForDocId(resolver, treeUri, rootDocId);
            JSObject res = new JSObject();
            res.put("cancelled", false);
            res.put("uri", treeUri.toString());
            res.put("displayName", name != null && !name.isEmpty() ? name : "Folder");
            call.resolve(res);
        });
    }

    @PluginMethod
    public void scanSourceFolder(PluginCall call) {
        String treeUriStr = call.getString("treeUri", "");
        String scanId = call.getString("scanId", UUID.randomUUID().toString());
        if (treeUriStr == null || treeUriStr.isEmpty()) {
            call.reject("INVALID_ARGS", "treeUri is required");
            return;
        }
        final AtomicBoolean cancelled = new AtomicBoolean(false);
        activeFolderScans.put(scanId, cancelled);

        IO_POOL.execute(() -> {
            try {
                Uri treeUri = Uri.parse(treeUriStr);
                ContentResolver resolver = getContext().getContentResolver();
                String rootDocId = DocumentsContract.getTreeDocumentId(treeUri);
                JSArray found = new JSArray();
                int[] counters = new int[] { 0, 0 }; // [scannedDirs, foundCount]
                walkSourceFolderRecursive(
                    resolver,
                    treeUri,
                    rootDocId,
                    "",
                    scanId,
                    cancelled,
                    counters,
                    found
                );
                JSObject out = new JSObject();
                out.put("scanId", scanId);
                out.put("cancelled", cancelled.get());
                out.put("scannedDirs", counters[0]);
                out.put("files", found);
                call.resolve(out);
            } catch (Exception e) {
                call.reject("FOLDER_SCAN_FAILED", e.getMessage(), e);
            } finally {
                activeFolderScans.remove(scanId);
            }
        });
    }

    @PluginMethod
    public void cancelFolderScan(PluginCall call) {
        String scanId = call.getString("scanId", "");
        if (scanId != null && !scanId.isEmpty()) {
            AtomicBoolean flag = activeFolderScans.get(scanId);
            if (flag != null) {
                flag.set(true);
            }
        }
        JSObject out = new JSObject();
        out.put("ok", true);
        call.resolve(out);
    }

    private void walkSourceFolderRecursive(
        ContentResolver resolver,
        Uri treeUri,
        String parentDocId,
        String prefix,
        String scanId,
        AtomicBoolean cancelled,
        int[] counters,
        JSArray outFiles
    ) {
        if (cancelled.get()) return;
        counters[0]++;
        JSObject prog = new JSObject();
        prog.put("scanId", scanId);
        prog.put("scannedDirs", counters[0]);
        prog.put("foundCount", counters[1]);
        prog.put("currentDir", prefix.isEmpty() ? "/" : prefix);
        notifyListeners("folderScanProgress", prog);

        List<DocEntry> children = listChildrenWithFlags(resolver, treeUri, parentDocId);
        for (DocEntry c : children) {
            if (cancelled.get()) return;
            if (c.name == null || c.name.startsWith(".")) continue;
            String relPath = prefix.isEmpty() ? c.name : (prefix + "/" + c.name);
            if (c.isDir()) {
                walkSourceFolderRecursive(
                    resolver,
                    treeUri,
                    c.docId,
                    relPath,
                    scanId,
                    cancelled,
                    counters,
                    outFiles
                );
            } else if (isSupportedBookEntry(c.name, c.mimeType)) {
                Uri docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, c.docId);
                JSObject item = new JSObject();
                item.put("uri", docUri.toString());
                item.put("name", c.name);
                item.put("relPath", relPath);
                item.put("mimeType", c.mimeType != null ? c.mimeType : "application/octet-stream");
                item.put("size", c.size);
                item.put("lastModified", c.lastModified);
                item.put(
                    "canDeleteOriginal",
                    (c.flags & DocumentsContract.Document.FLAG_SUPPORTS_DELETE) != 0
                );
                outFiles.put(item);
                counters[1]++;
            }
        }
    }

    @PluginMethod
    public void checkExternalUriStatus(PluginCall call) {
        String uriStr = call.getString("uri", "");
        if (uriStr == null || uriStr.isEmpty()) {
            JSObject out = new JSObject();
            out.put("readable", false);
            out.put("persisted", false);
            out.put("exists", false);
            call.resolve(out);
            return;
        }
        IO_POOL.execute(() -> {
            JSObject out = new JSObject();
            try {
                Uri uri = Uri.parse(uriStr);
                if (!isAllowedExternalScheme(uri)) {
                    out.put("readable", false);
                    out.put("persisted", false);
                    out.put("exists", false);
                    call.resolve(out);
                    return;
                }
                ContentResolver resolver = getContext().getContentResolver();
                boolean persisted = hasPersistedReadPermission(resolver, uri);
                JSObject meta = queryDocumentMetadataJson(resolver, uri);
                boolean readable = false;
                try (InputStream is = resolver.openInputStream(uri)) {
                    if (is != null) {
                        readable = true;
                    }
                } catch (Exception ignored) {
                    readable = false;
                }
                out.put("readable", readable);
                out.put("exists", readable);
                out.put("persisted", persisted);
                out.put("name", meta.optString("name", "Document"));
                out.put("size", meta.optLong("size", 0L));
                out.put("mimeType", meta.optString("mimeType", "application/octet-stream"));
                out.put("lastModified", meta.optLong("lastModified", 0L));
                out.put("canDeleteOriginal", meta.optBoolean("canDeleteOriginal", false));
                call.resolve(out);
            } catch (Exception e) {
                out.put("readable", false);
                out.put("exists", false);
                out.put("persisted", false);
                call.resolve(out);
            }
        });
    }

    @PluginMethod
    public void computeUriFingerprint(PluginCall call) {
        String uriStr = call.getString("uri", "");
        if (uriStr == null || uriStr.isEmpty()) {
            call.reject("INVALID_ARGS", "uri is required");
            return;
        }
        IO_POOL.execute(() -> {
            try {
                Uri uri = Uri.parse(uriStr);
                if (!isAllowedExternalScheme(uri)) {
                    call.reject("INVALID_URI", "Unsupported URI scheme");
                    return;
                }
                ContentResolver resolver = getContext().getContentResolver();
                JSObject meta = queryDocumentMetadataJson(resolver, uri);
                long knownSize = meta.optLong("size", 0L);

                MessageDigest digest = MessageDigest.getInstance("SHA-256");
                long measuredSize = knownSize;

                try (ParcelFileDescriptor pfd = resolver.openFileDescriptor(uri, "r")) {
                    if (pfd != null) {
                        long statSize = pfd.getStatSize();
                        if (statSize > 0) measuredSize = statSize;
                        digest.update(("size:" + measuredSize + ":").getBytes(StandardCharsets.UTF_8));
                        try (FileInputStream fis = new FileInputStream(pfd.getFileDescriptor())) {
                            FileChannel ch = fis.getChannel();
                            if (measuredSize <= 0) {
                                measuredSize = ch.size();
                            }
                            int headLen = (int) Math.min(FINGERPRINT_SAMPLE_BYTES, Math.max(0L, measuredSize));
                            if (headLen > 0) {
                                ByteBuffer headBuf = ByteBuffer.allocate(headLen);
                                ch.position(0L);
                                while (headBuf.hasRemaining()) {
                                    if (ch.read(headBuf) <= 0) break;
                                }
                                digest.update(headBuf.array(), 0, headBuf.position());
                            }
                            if (measuredSize > FINGERPRINT_SAMPLE_BYTES) {
                                long tailOffset = Math.max(0L, measuredSize - FINGERPRINT_SAMPLE_BYTES);
                                int tailLen = (int) Math.min(FINGERPRINT_SAMPLE_BYTES, measuredSize - tailOffset);
                                ByteBuffer tailBuf = ByteBuffer.allocate(tailLen);
                                ch.position(tailOffset);
                                while (tailBuf.hasRemaining()) {
                                    if (ch.read(tailBuf) <= 0) break;
                                }
                                digest.update(tailBuf.array(), 0, tailBuf.position());
                            }
                        } catch (Exception seekErr) {
                            measuredSize = hashStreamFallback(resolver, uri, digest, measuredSize);
                        }
                    } else {
                        measuredSize = hashStreamFallback(resolver, uri, digest, measuredSize);
                    }
                } catch (Exception pfdErr) {
                    digest.update(("size:" + measuredSize + ":").getBytes(StandardCharsets.UTF_8));
                    measuredSize = hashStreamFallback(resolver, uri, digest, measuredSize);
                }

                byte[] hashBytes = digest.digest();
                StringBuilder hex = new StringBuilder(hashBytes.length * 2 + 24);
                for (byte b : hashBytes) {
                    hex.append(String.format(Locale.US, "%02x", b));
                }
                hex.append('_').append(measuredSize);

                JSObject out = new JSObject();
                out.put("fingerprint", hex.toString());
                out.put("size", measuredSize);
                call.resolve(out);
            } catch (Exception e) {
                call.reject("FINGERPRINT_FAILED", e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void readExternalUriSlice(PluginCall call) {
        String uriStr = call.getString("uri", "");
        long offset = Math.max(0L, call.getLong("offset", 0L));
        int requestedLen = call.getInt("length", 65536);
        int length = Math.max(0, Math.min(MAX_SLICE_BYTES, requestedLen));
        if (uriStr == null || uriStr.isEmpty()) {
            call.reject("INVALID_ARGS", "uri is required");
            return;
        }
        IO_POOL.execute(() -> {
            try {
                Uri uri = Uri.parse(uriStr);
                if (!isAllowedExternalScheme(uri)) {
                    call.reject("INVALID_URI", "Unsupported URI scheme");
                    return;
                }
                ContentResolver resolver = getContext().getContentResolver();
                byte[] resultBytes = null;

                try (ParcelFileDescriptor pfd = resolver.openFileDescriptor(uri, "r")) {
                    if (pfd != null) {
                        try (FileInputStream fis = new FileInputStream(pfd.getFileDescriptor())) {
                            FileChannel channel = fis.getChannel();
                            ByteBuffer buf = ByteBuffer.allocate(length);
                            channel.position(offset);
                            int totalRead = 0;
                            while (totalRead < length) {
                                int r = channel.read(buf);
                                if (r <= 0) break;
                                totalRead += r;
                            }
                            resultBytes = Arrays.copyOf(buf.array(), totalRead);
                        } catch (Exception nonSeekable) {
                            resultBytes = readSliceViaStream(resolver, uri, offset, length);
                        }
                    }
                } catch (Exception ignored) {
                    resultBytes = readSliceViaStream(resolver, uri, offset, length);
                }

                if (resultBytes == null) {
                    resultBytes = new byte[0];
                }
                JSObject out = new JSObject();
                out.put("base64", Base64.encodeToString(resultBytes, Base64.NO_WRAP));
                out.put("bytesRead", resultBytes.length);
                call.resolve(out);
            } catch (Exception e) {
                call.reject("EXT_SLICE_FAILED", e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void readExternalUriBytes(PluginCall call) {
        String uriStr = call.getString("uri", "");
        int maxBytes = Math.min(64 * 1024 * 1024, Math.max(1024, call.getInt("maxBytes", MAX_INPLACE_SMALL_BYTES)));
        if (uriStr == null || uriStr.isEmpty()) {
            call.reject("INVALID_ARGS", "uri is required");
            return;
        }
        IO_POOL.execute(() -> {
            try {
                Uri uri = Uri.parse(uriStr);
                if (!isAllowedExternalScheme(uri)) {
                    call.reject("INVALID_URI", "Unsupported URI scheme");
                    return;
                }
                ContentResolver resolver = getContext().getContentResolver();
                try (InputStream is = resolver.openInputStream(uri)) {
                    if (is == null) {
                        call.reject("OPEN_FAILED", "Could not open URI stream");
                        return;
                    }
                    ByteArrayOutputStream baos = new ByteArrayOutputStream();
                    byte[] buf = new byte[32768];
                    int total = 0;
                    int r;
                    while ((r = is.read(buf)) != -1) {
                        total += r;
                        if (total > maxBytes) {
                            call.reject("FILE_TOO_LARGE", "File exceeds byte read guard");
                            return;
                        }
                        baos.write(buf, 0, r);
                    }
                    byte[] bytes = baos.toByteArray();
                    JSObject out = new JSObject();
                    out.put("base64", Base64.encodeToString(bytes, Base64.NO_WRAP));
                    out.put("size", bytes.length);
                    call.resolve(out);
                }
            } catch (Exception e) {
                call.reject("EXT_READ_FAILED", e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void deleteExternalDocumentUri(PluginCall call) {
        String uriStr = call.getString("uri", "");
        if (uriStr == null || uriStr.isEmpty()) {
            call.reject("INVALID_ARGS", "uri is required");
            return;
        }
        IO_POOL.execute(() -> {
            try {
                Uri uri = Uri.parse(uriStr);
                if (!"content".equals(uri.getScheme())) {
                    call.reject("UNSUPPORTED_URI", "Only SAF content documents can be deleted");
                    return;
                }
                ContentResolver resolver = getContext().getContentResolver();
                JSObject meta = queryDocumentMetadataJson(resolver, uri);
                if (!meta.optBoolean("canDeleteOriginal", false)) {
                    call.reject("DELETE_UNSUPPORTED", "Provider does not permit deleting this original file");
                    return;
                }
                boolean ok = DocumentsContract.deleteDocument(resolver, uri);
                JSObject out = new JSObject();
                out.put("deleted", ok);
                call.resolve(out);
            } catch (Exception e) {
                call.reject("EXT_DELETE_FAILED", e.getMessage(), e);
            }
        });
    }

    // =========================================================================
    // Existing SAF Tree Folder Backend (Retained for backward compatibility)
    // =========================================================================

    @PluginMethod
    public void pickFolder(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        intent.addFlags(
            Intent.FLAG_GRANT_READ_URI_PERMISSION
                | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
                | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION
        );
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                Uri initialUri = Uri.parse(
                    "content://com.android.externalstorage.documents/document/primary%3ADocuments"
                );
                intent.putExtra(DocumentsContract.EXTRA_INITIAL_URI, initialUri);
            } catch (Exception ignored) {
            }
        }
        startActivityForResult(call, intent, "handlePickFolderResult");
    }

    @ActivityCallback
    private void handlePickFolderResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            JSObject res = new JSObject();
            res.put("cancelled", true);
            call.resolve(res);
            return;
        }
        Uri treeUri = result.getData().getData();
        if (treeUri == null) {
            JSObject res = new JSObject();
            res.put("cancelled", true);
            call.resolve(res);
            return;
        }

        final int takeFlags =
            Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
        try {
            getContext().getContentResolver().takePersistableUriPermission(treeUri, takeFlags);
        } catch (Exception ignored) {
        }

        IO_POOL.execute(() -> {
            try {
                ContentResolver resolver = getContext().getContentResolver();
                String treeRootDocId = DocumentsContract.getTreeDocumentId(treeUri);
                String pickedName = getDisplayNameForDocId(resolver, treeUri, treeRootDocId);

                DocEntry libJson = findChild(resolver, treeUri, treeRootDocId, "library.json");
                DocEntry booksDir = findChild(resolver, treeUri, treeRootDocId, "books");
                DocEntry existingChildFolder = findChild(resolver, treeUri, treeRootDocId, "KitabSuno");

                String rootSubdir = "";
                if (libJson != null || (booksDir != null && booksDir.isDir())) {
                    rootSubdir = "";
                } else if ("KitabSuno".equalsIgnoreCase(pickedName)) {
                    rootSubdir = "";
                } else {
                    rootSubdir = "KitabSuno";
                    if (existingChildFolder == null || !existingChildFolder.isDir()) {
                        ensureFolderDocId(resolver, treeUri, "KitabSuno", "");
                    }
                }

                String effectiveRootDocId = resolveEffectiveRootDocId(resolver, treeUri, rootSubdir);
                boolean hasLib = findChild(resolver, treeUri, effectiveRootDocId, "library.json") != null;
                DocEntry effBooks = findChild(resolver, treeUri, effectiveRootDocId, "books");
                boolean hasBooks = effBooks != null && effBooks.isDir();

                String effectiveDisplayName = rootSubdir.isEmpty()
                    ? (pickedName != null && !pickedName.isEmpty() ? pickedName : "KitabSuno")
                    : ((pickedName != null && !pickedName.isEmpty() ? pickedName : "Storage") + "/KitabSuno");

                long availableBytes = queryAvailableBytes(resolver, treeUri, effectiveRootDocId);

                JSObject res = new JSObject();
                res.put("cancelled", false);
                res.put("uri", treeUri.toString());
                res.put("rootSubdir", rootSubdir);
                res.put("displayName", effectiveDisplayName);
                res.put("hasLibraryJson", hasLib);
                res.put("hasBooksDir", hasBooks);
                res.put("availableBytes", availableBytes);
                call.resolve(res);
            } catch (Exception e) {
                call.reject("FOLDER_OPEN_FAILED", e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void checkFolderStatus(PluginCall call) {
        String uriStr = call.getString("uri", "");
        String rootSubdir = call.getString("rootSubdir", "");
        if (uriStr == null || uriStr.isEmpty()) {
            JSObject out = new JSObject();
            out.put("valid", false);
            out.put("reason", "not_configured");
            call.resolve(out);
            return;
        }

        IO_POOL.execute(() -> {
            JSObject out = new JSObject();
            try {
                Uri treeUri = Uri.parse(uriStr);
                ContentResolver resolver = getContext().getContentResolver();

                boolean hasPersisted = false;
                List<UriPermission> perms = resolver.getPersistedUriPermissions();
                for (UriPermission p : perms) {
                    if (p.getUri().equals(treeUri) && p.isReadPermission() && p.isWritePermission()) {
                        hasPersisted = true;
                        break;
                    }
                }
                if (!hasPersisted) {
                    out.put("valid", false);
                    out.put("reason", "permission_lost");
                    call.resolve(out);
                    return;
                }

                String treeRootDocId = DocumentsContract.getTreeDocumentId(treeUri);
                String pickedName = getDisplayNameForDocId(resolver, treeUri, treeRootDocId);
                if (pickedName == null) {
                    out.put("valid", false);
                    out.put("reason", "not_found");
                    call.resolve(out);
                    return;
                }

                String effRootDocId = rootSubdir != null && !rootSubdir.isEmpty()
                    ? ensureFolderDocId(resolver, treeUri, rootSubdir, "")
                    : treeRootDocId;

                boolean hasLib = findChild(resolver, treeUri, effRootDocId, "library.json") != null;
                DocEntry booksDir = findChild(resolver, treeUri, effRootDocId, "books");
                boolean hasBooks = booksDir != null && booksDir.isDir();
                long availableBytes = queryAvailableBytes(resolver, treeUri, effRootDocId);

                String displayName = (rootSubdir != null && !rootSubdir.isEmpty())
                    ? (pickedName + "/" + rootSubdir)
                    : pickedName;

                out.put("valid", true);
                out.put("reason", "ok");
                out.put("displayName", displayName);
                out.put("hasLibraryJson", hasLib);
                out.put("hasBooksDir", hasBooks);
                out.put("availableBytes", availableBytes);
                call.resolve(out);
            } catch (SecurityException se) {
                out.put("valid", false);
                out.put("reason", "permission_lost");
                call.resolve(out);
            } catch (Exception e) {
                out.put("valid", false);
                out.put("reason", "not_found");
                call.resolve(out);
            }
        });
    }

    @PluginMethod
    public void getStorageInfo(PluginCall call) {
        String uriStr = call.getString("uri", "");
        String rootSubdir = call.getString("rootSubdir", "");
        if (uriStr == null || uriStr.isEmpty()) {
            call.reject("INVALID_URI", "Folder URI is required");
            return;
        }
        IO_POOL.execute(() -> {
            try {
                Uri treeUri = Uri.parse(uriStr);
                ContentResolver resolver = getContext().getContentResolver();
                String effRoot = resolveEffectiveRootDocId(resolver, treeUri, rootSubdir);
                long availableBytes = queryAvailableBytes(resolver, treeUri, effRoot);
                long usedBytes = computeDirBytesRecursive(resolver, treeUri, effRoot);
                JSObject out = new JSObject();
                out.put("availableBytes", availableBytes);
                out.put("usedBytes", usedBytes);
                call.resolve(out);
            } catch (Exception e) {
                call.reject("STORAGE_INFO_FAILED", e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void readTextFile(PluginCall call) {
        String uriStr = call.getString("uri", "");
        String rootSubdir = call.getString("rootSubdir", "");
        String relPath = call.getString("path", "");
        if (uriStr == null || uriStr.isEmpty() || relPath == null || relPath.isEmpty()) {
            call.reject("INVALID_ARGS", "uri and path are required");
            return;
        }
        IO_POOL.execute(() -> {
            try {
                Uri treeUri = Uri.parse(uriStr);
                ContentResolver resolver = getContext().getContentResolver();
                String effRoot = resolveEffectiveRootDocId(resolver, treeUri, rootSubdir);
                DocEntry entry = findDocByPath(resolver, treeUri, effRoot, relPath);
                boolean recoveredFromBackup = false;

                if (entry == null || entry.isDir()) {
                    DocEntry bak = findDocByPath(resolver, treeUri, effRoot, relPath + ".bak");
                    if (bak != null && !bak.isDir()) {
                        entry = bak;
                        recoveredFromBackup = true;
                    }
                }

                if (entry == null || entry.isDir()) {
                    JSObject out = new JSObject();
                    out.put("exists", false);
                    out.put("content", "");
                    call.resolve(out);
                    return;
                }

                Uri docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, entry.docId);
                byte[] bytes = readAllBytesFromUri(resolver, docUri);
                String text = new String(bytes, StandardCharsets.UTF_8);

                JSObject out = new JSObject();
                out.put("exists", true);
                out.put("content", text);
                out.put("recoveredFromBackup", recoveredFromBackup);
                out.put("size", bytes.length);
                call.resolve(out);
            } catch (Exception e) {
                call.reject("READ_FAILED", e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void writeTextAtomic(PluginCall call) {
        String uriStr = call.getString("uri", "");
        String rootSubdir = call.getString("rootSubdir", "");
        String relPath = call.getString("path", "");
        String content = call.getString("content", "");
        if (uriStr == null || uriStr.isEmpty() || relPath == null || relPath.isEmpty()) {
            call.reject("INVALID_ARGS", "uri and path are required");
            return;
        }
        IO_POOL.execute(() -> {
            try {
                Uri treeUri = Uri.parse(uriStr);
                ContentResolver resolver = getContext().getContentResolver();
                byte[] bytes = (content != null ? content : "").getBytes(StandardCharsets.UTF_8);
                atomicWriteBytesInternal(resolver, treeUri, rootSubdir, relPath, "application/json", bytes);
                JSObject out = new JSObject();
                out.put("ok", true);
                out.put("bytes", bytes.length);
                call.resolve(out);
            } catch (IOException ioe) {
                String code = isLowSpaceException(ioe) ? "LOW_STORAGE" : "WRITE_FAILED";
                call.reject(code, ioe.getMessage(), ioe);
            } catch (Exception e) {
                call.reject("WRITE_FAILED", e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void readBinaryFile(PluginCall call) {
        String uriStr = call.getString("uri", "");
        String rootSubdir = call.getString("rootSubdir", "");
        String relPath = call.getString("path", "");
        if (uriStr == null || uriStr.isEmpty() || relPath == null || relPath.isEmpty()) {
            call.reject("INVALID_ARGS", "uri and path are required");
            return;
        }
        IO_POOL.execute(() -> {
            try {
                Uri treeUri = Uri.parse(uriStr);
                ContentResolver resolver = getContext().getContentResolver();
                String effRoot = resolveEffectiveRootDocId(resolver, treeUri, rootSubdir);
                DocEntry entry = findDocByPath(resolver, treeUri, effRoot, relPath);
                if (entry == null || entry.isDir()) {
                    JSObject out = new JSObject();
                    out.put("exists", false);
                    call.resolve(out);
                    return;
                }
                Uri docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, entry.docId);
                byte[] bytes = readAllBytesFromUri(resolver, docUri);
                String b64 = Base64.encodeToString(bytes, Base64.NO_WRAP);
                JSObject out = new JSObject();
                out.put("exists", true);
                out.put("base64", b64);
                out.put("size", bytes.length);
                call.resolve(out);
            } catch (Exception e) {
                call.reject("READ_BINARY_FAILED", e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void writeBinaryAtomic(PluginCall call) {
        String uriStr = call.getString("uri", "");
        String rootSubdir = call.getString("rootSubdir", "");
        String relPath = call.getString("path", "");
        String b64 = call.getString("base64", "");
        String mimeType = call.getString("mimeType", "application/octet-stream");
        if (uriStr == null || uriStr.isEmpty() || relPath == null || relPath.isEmpty()) {
            call.reject("INVALID_ARGS", "uri and path are required");
            return;
        }
        IO_POOL.execute(() -> {
            try {
                Uri treeUri = Uri.parse(uriStr);
                ContentResolver resolver = getContext().getContentResolver();
                byte[] bytes = Base64.decode(b64 != null ? b64 : "", Base64.DEFAULT);
                atomicWriteBytesInternal(
                    resolver,
                    treeUri,
                    rootSubdir,
                    relPath,
                    mimeType != null && !mimeType.isEmpty() ? mimeType : "application/octet-stream",
                    bytes
                );
                JSObject out = new JSObject();
                out.put("ok", true);
                out.put("bytes", bytes.length);
                call.resolve(out);
            } catch (IOException ioe) {
                String code = isLowSpaceException(ioe) ? "LOW_STORAGE" : "WRITE_FAILED";
                call.reject(code, ioe.getMessage(), ioe);
            } catch (Exception e) {
                call.reject("WRITE_FAILED", e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void beginBinaryWrite(PluginCall call) {
        String uriStr = call.getString("uri", "");
        String rootSubdir = call.getString("rootSubdir", "");
        String relPath = call.getString("path", "");
        String mimeType = call.getString("mimeType", "application/octet-stream");
        Long expectedBytesObj = call.getLong("expectedBytes", 0L);
        long expectedBytes = expectedBytesObj != null ? expectedBytesObj : 0L;

        if (uriStr == null || uriStr.isEmpty() || relPath == null || relPath.isEmpty()) {
            call.reject("INVALID_ARGS", "uri and path are required");
            return;
        }

        IO_POOL.execute(() -> {
            try {
                Uri treeUri = Uri.parse(uriStr);
                ContentResolver resolver = getContext().getContentResolver();
                String effRoot = resolveEffectiveRootDocId(resolver, treeUri, rootSubdir);

                if (expectedBytes > 0) {
                    long avail = queryAvailableBytes(resolver, treeUri, effRoot);
                    if (avail > 0 && avail < expectedBytes + (2L * 1024L * 1024L)) {
                        call.reject("LOW_STORAGE", "Not enough free storage space for this file.");
                        return;
                    }
                }

                String[] parts = splitParentAndName(relPath);
                String parentDocId = ensureFolderDocId(resolver, treeUri, parts[0], effRoot);
                String finalName = parts[1];
                String tempName = finalName + ".tmp." + System.currentTimeMillis() + "." + UUID.randomUUID().toString().substring(0, 6);
                Uri parentUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, parentDocId);
                Uri tempUri = DocumentsContract.createDocument(
                    resolver,
                    parentUri,
                    mimeType != null && !mimeType.isEmpty() ? mimeType : "application/octet-stream",
                    tempName
                );
                if (tempUri == null) {
                    call.reject("WRITE_FAILED", "Could not create temp document");
                    return;
                }

                ParcelFileDescriptor pfd = resolver.openFileDescriptor(tempUri, "w");
                if (pfd == null) {
                    safeDelete(resolver, tempUri);
                    call.reject("WRITE_FAILED", "Could not open temp file descriptor");
                    return;
                }
                FileOutputStream fos = new FileOutputStream(pfd.getFileDescriptor());

                String sessionId = UUID.randomUUID().toString();
                WriteSession session = new WriteSession();
                session.treeUri = treeUri;
                session.parentDocId = parentDocId;
                session.tempUri = tempUri;
                session.finalName = finalName;
                session.tempName = tempName;
                session.pfd = pfd;
                session.fos = fos;
                writeSessions.put(sessionId, session);

                JSObject out = new JSObject();
                out.put("sessionId", sessionId);
                call.resolve(out);
            } catch (IOException ioe) {
                String code = isLowSpaceException(ioe) ? "LOW_STORAGE" : "WRITE_FAILED";
                call.reject(code, ioe.getMessage(), ioe);
            } catch (Exception e) {
                call.reject("WRITE_FAILED", e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void appendBinaryChunk(PluginCall call) {
        String sessionId = call.getString("sessionId", "");
        String b64 = call.getString("base64", "");
        WriteSession session = sessionId != null ? writeSessions.get(sessionId) : null;
        if (session == null) {
            call.reject("INVALID_SESSION", "Write session not found");
            return;
        }
        IO_POOL.execute(() -> {
            try {
                byte[] chunk = Base64.decode(b64 != null ? b64 : "", Base64.DEFAULT);
                synchronized (session) {
                    session.fos.write(chunk);
                }
                JSObject out = new JSObject();
                out.put("ok", true);
                out.put("bytes", chunk.length);
                call.resolve(out);
            } catch (IOException ioe) {
                String code = isLowSpaceException(ioe) ? "LOW_STORAGE" : "WRITE_FAILED";
                call.reject(code, ioe.getMessage(), ioe);
            } catch (Exception e) {
                call.reject("WRITE_FAILED", e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void finishBinaryWrite(PluginCall call) {
        String sessionId = call.getString("sessionId", "");
        boolean cancel = Boolean.TRUE.equals(call.getBoolean("cancel", false));
        WriteSession session = sessionId != null ? writeSessions.remove(sessionId) : null;
        if (session == null) {
            JSObject out = new JSObject();
            out.put("ok", cancel);
            call.resolve(out);
            return;
        }
        IO_POOL.execute(() -> {
            ContentResolver resolver = getContext().getContentResolver();
            try {
                synchronized (session) {
                    try {
                        if (!cancel) {
                            session.fos.flush();
                            session.pfd.getFileDescriptor().sync();
                        }
                    } finally {
                        try {
                            session.fos.close();
                        } catch (Exception ignored) {
                        }
                        try {
                            session.pfd.close();
                        } catch (Exception ignored) {
                        }
                    }
                }
                if (cancel) {
                    safeDelete(resolver, session.tempUri);
                    JSObject out = new JSObject();
                    out.put("ok", true);
                    call.resolve(out);
                    return;
                }
                commitTempDocument(resolver, session.treeUri, session.parentDocId, session.tempUri, session.finalName);
                JSObject out = new JSObject();
                out.put("ok", true);
                call.resolve(out);
            } catch (IOException ioe) {
                safeDelete(resolver, session.tempUri);
                String code = isLowSpaceException(ioe) ? "LOW_STORAGE" : "WRITE_FAILED";
                call.reject(code, ioe.getMessage(), ioe);
            } catch (Exception e) {
                safeDelete(resolver, session.tempUri);
                call.reject("WRITE_FAILED", e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void getFileInfo(PluginCall call) {
        String uriStr = call.getString("uri", "");
        String rootSubdir = call.getString("rootSubdir", "");
        String relPath = call.getString("path", "");
        if (uriStr == null || uriStr.isEmpty() || relPath == null || relPath.isEmpty()) {
            call.reject("INVALID_ARGS", "uri and path are required");
            return;
        }
        IO_POOL.execute(() -> {
            try {
                Uri treeUri = Uri.parse(uriStr);
                ContentResolver resolver = getContext().getContentResolver();
                String effRoot = resolveEffectiveRootDocId(resolver, treeUri, rootSubdir);
                DocEntry entry = findDocByPath(resolver, treeUri, effRoot, relPath);
                JSObject out = new JSObject();
                if (entry == null || entry.isDir()) {
                    out.put("exists", false);
                    out.put("size", 0);
                } else {
                    out.put("exists", true);
                    out.put("size", entry.size);
                    out.put("lastModified", entry.lastModified);
                    out.put("mimeType", entry.mimeType);
                }
                call.resolve(out);
            } catch (Exception e) {
                call.reject("INFO_FAILED", e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void readBinarySlice(PluginCall call) {
        String uriStr = call.getString("uri", "");
        String rootSubdir = call.getString("rootSubdir", "");
        String relPath = call.getString("path", "");
        long offset = call.getLong("offset", 0L);
        int length = call.getInt("length", 65536);

        if (uriStr == null || uriStr.isEmpty() || relPath == null || relPath.isEmpty()) {
            call.reject("INVALID_ARGS", "uri and path are required");
            return;
        }

        IO_POOL.execute(() -> {
            try {
                Uri treeUri = Uri.parse(uriStr);
                ContentResolver resolver = getContext().getContentResolver();
                String effRoot = resolveEffectiveRootDocId(resolver, treeUri, rootSubdir);
                DocEntry entry = findDocByPath(resolver, treeUri, effRoot, relPath);
                if (entry == null || entry.isDir()) {
                    call.reject("NOT_FOUND", "File not found: " + relPath);
                    return;
                }
                Uri docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, entry.docId);
                try (ParcelFileDescriptor pfd = resolver.openFileDescriptor(docUri, "r")) {
                    if (pfd == null) {
                        call.reject("OPEN_FAILED", "Cannot open file descriptor");
                        return;
                    }
                    try (FileInputStream fis = new FileInputStream(pfd.getFileDescriptor())) {
                        FileChannel channel = fis.getChannel();
                        long safeOffset = Math.max(0L, offset);
                        int safeLen = Math.max(0, Math.min(4 * 1024 * 1024, length));
                        ByteBuffer buf = ByteBuffer.allocate(safeLen);
                        channel.position(safeOffset);
                        int totalRead = 0;
                        while (totalRead < safeLen) {
                            int r = channel.read(buf);
                            if (r <= 0) break;
                            totalRead += r;
                        }
                        byte[] outBytes = new byte[totalRead];
                        System.arraycopy(buf.array(), 0, outBytes, 0, totalRead);
                        JSObject out = new JSObject();
                        out.put("base64", Base64.encodeToString(outBytes, Base64.NO_WRAP));
                        out.put("bytesRead", totalRead);
                        call.resolve(out);
                    }
                }
            } catch (Exception e) {
                call.reject("SLICE_READ_FAILED", e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void listDir(PluginCall call) {
        String uriStr = call.getString("uri", "");
        String rootSubdir = call.getString("rootSubdir", "");
        String relPath = call.getString("path", "");
        if (uriStr == null || uriStr.isEmpty()) {
            call.reject("INVALID_ARGS", "uri is required");
            return;
        }
        IO_POOL.execute(() -> {
            try {
                Uri treeUri = Uri.parse(uriStr);
                ContentResolver resolver = getContext().getContentResolver();
                String effRoot = resolveEffectiveRootDocId(resolver, treeUri, rootSubdir);
                DocEntry dirEntry = (relPath == null || relPath.isEmpty())
                    ? null
                    : findDocByPath(resolver, treeUri, effRoot, relPath);
                String targetDocId = (relPath == null || relPath.isEmpty())
                    ? effRoot
                    : (dirEntry != null && dirEntry.isDir() ? dirEntry.docId : null);

                JSArray items = new JSArray();
                if (targetDocId != null) {
                    List<DocEntry> children = listChildren(resolver, treeUri, targetDocId);
                    for (DocEntry c : children) {
                        if (c.name.contains(".tmp.")) {
                            if (c.lastModified > 0 && (System.currentTimeMillis() - c.lastModified) > 120_000L) {
                                safeDelete(resolver, DocumentsContract.buildDocumentUriUsingTree(treeUri, c.docId));
                            }
                            continue;
                        }
                        if (c.name.endsWith(".bak")) continue;
                        JSObject obj = new JSObject();
                        obj.put("name", c.name);
                        obj.put("isDir", c.isDir());
                        obj.put("size", c.size);
                        obj.put("lastModified", c.lastModified);
                        items.put(obj);
                    }
                }
                JSObject out = new JSObject();
                out.put("entries", items);
                call.resolve(out);
            } catch (Exception e) {
                call.reject("LIST_FAILED", e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void deletePath(PluginCall call) {
        String uriStr = call.getString("uri", "");
        String rootSubdir = call.getString("rootSubdir", "");
        String relPath = call.getString("path", "");
        if (uriStr == null || uriStr.isEmpty() || relPath == null || relPath.isEmpty()) {
            call.reject("INVALID_ARGS", "uri and path are required");
            return;
        }
        IO_POOL.execute(() -> {
            try {
                Uri treeUri = Uri.parse(uriStr);
                ContentResolver resolver = getContext().getContentResolver();
                String effRoot = resolveEffectiveRootDocId(resolver, treeUri, rootSubdir);
                DocEntry entry = findDocByPath(resolver, treeUri, effRoot, relPath);
                if (entry == null) {
                    JSObject out = new JSObject();
                    out.put("deleted", true);
                    out.put("existed", false);
                    call.resolve(out);
                    return;
                }
                boolean ok = deleteDocRecursive(resolver, treeUri, entry);
                DocEntry check = findDocByPath(resolver, treeUri, effRoot, relPath);
                if (!ok || check != null) {
                    call.reject("DELETE_FAILED", "Could not remove path completely: " + relPath);
                    return;
                }
                JSObject out = new JSObject();
                out.put("deleted", true);
                out.put("existed", true);
                call.resolve(out);
            } catch (Exception e) {
                call.reject("DELETE_FAILED", e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void copyOrMoveFolderContents(PluginCall call) {
        String srcUriStr = call.getString("sourceUri", "");
        String srcSubdir = call.getString("sourceSubdir", "");
        String dstUriStr = call.getString("targetUri", "");
        String dstSubdir = call.getString("targetSubdir", "");
        boolean move = Boolean.TRUE.equals(call.getBoolean("move", false));

        if (srcUriStr == null || srcUriStr.isEmpty() || dstUriStr == null || dstUriStr.isEmpty()) {
            call.reject("INVALID_ARGS", "sourceUri and targetUri are required");
            return;
        }

        IO_POOL.execute(() -> {
            try {
                ContentResolver resolver = getContext().getContentResolver();
                Uri srcTree = Uri.parse(srcUriStr);
                Uri dstTree = Uri.parse(dstUriStr);
                String srcRoot = resolveEffectiveRootDocId(resolver, srcTree, srcSubdir);
                String dstRoot = resolveEffectiveRootDocId(resolver, dstTree, dstSubdir);

                List<String[]> files = new ArrayList<>();
                long totalBytes = collectFilesForCopy(resolver, srcTree, srcRoot, "", files);
                long dstAvail = queryAvailableBytes(resolver, dstTree, dstRoot);
                if (dstAvail > 0 && dstAvail < totalBytes + (4L * 1024L * 1024L)) {
                    call.reject("LOW_STORAGE", "Target folder does not have enough free storage space.");
                    return;
                }

                long copiedBytes = 0L;
                int count = 0;
                for (String[] item : files) {
                    String rel = item[0];
                    String mime = item[1];
                    String srcDocId = item[2];
                    Uri srcDocUri = DocumentsContract.buildDocumentUriUsingTree(srcTree, srcDocId);

                    String[] parts = splitParentAndName(rel);
                    String dstParentId = ensureFolderDocId(resolver, dstTree, parts[0], dstRoot);
                    String fileName = parts[1];
                    String tempName = fileName + ".tmp." + System.currentTimeMillis();
                    Uri dstParentUri = DocumentsContract.buildDocumentUriUsingTree(dstTree, dstParentId);
                    Uri tempUri = DocumentsContract.createDocument(resolver, dstParentUri, mime, tempName);
                    if (tempUri == null) {
                        throw new IOException("Could not create destination file: " + rel);
                    }
                    try (
                        InputStream is = resolver.openInputStream(srcDocUri);
                        ParcelFileDescriptor pfd = resolver.openFileDescriptor(tempUri, "w");
                        FileOutputStream fos = pfd != null ? new FileOutputStream(pfd.getFileDescriptor()) : null
                    ) {
                        if (is == null || fos == null) {
                            throw new IOException("Stream error copying " + rel);
                        }
                        byte[] buf = new byte[65536];
                        int read;
                        while ((read = is.read(buf)) != -1) {
                            fos.write(buf, 0, read);
                            copiedBytes += read;
                        }
                        fos.flush();
                        pfd.getFileDescriptor().sync();
                    } catch (Exception copyErr) {
                        safeDelete(resolver, tempUri);
                        throw copyErr;
                    }
                    commitTempDocument(resolver, dstTree, dstParentId, tempUri, fileName);
                    count++;

                    JSObject prog = new JSObject();
                    prog.put("current", count);
                    prog.put("total", files.size());
                    prog.put("bytesCopied", copiedBytes);
                    prog.put("totalBytes", totalBytes);
                    prog.put("currentFile", rel);
                    notifyListeners("folderTransferProgress", prog);
                }

                if (move) {
                    for (String topName : new String[] { "books", "covers", "library.json" }) {
                        DocEntry child = findChild(resolver, srcTree, srcRoot, topName);
                        if (child != null) {
                            deleteDocRecursive(resolver, srcTree, child);
                        }
                    }
                }

                JSObject res = new JSObject();
                res.put("ok", true);
                res.put("filesCopied", count);
                res.put("bytesCopied", copiedBytes);
                call.resolve(res);
            } catch (IOException ioe) {
                String code = isLowSpaceException(ioe) ? "LOW_STORAGE" : "MIGRATE_FAILED";
                call.reject(code, ioe.getMessage(), ioe);
            } catch (Exception e) {
                call.reject("MIGRATE_FAILED", e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void copyContentUriToLibrary(PluginCall call) {
        String uriStr = call.getString("uri", "");
        String rootSubdir = call.getString("rootSubdir", "");
        String relPath = call.getString("path", "");
        String sourceUriStr = call.getString("sourceUri", "");
        String mimeType = call.getString("mimeType", "application/octet-stream");

        if (uriStr == null || uriStr.isEmpty() || relPath == null || relPath.isEmpty() || sourceUriStr == null || sourceUriStr.isEmpty()) {
            call.reject("INVALID_ARGS", "uri, path, and sourceUri are required");
            return;
        }

        IO_POOL.execute(() -> {
            ContentResolver resolver = getContext().getContentResolver();
            Uri treeUri = Uri.parse(uriStr);
            Uri srcUri = Uri.parse(sourceUriStr);
            Uri tempUri = null;
            try {
                String effRoot = resolveEffectiveRootDocId(resolver, treeUri, rootSubdir);
                String[] parts = splitParentAndName(relPath);
                String parentDocId = ensureFolderDocId(resolver, treeUri, parts[0], effRoot);
                String finalName = parts[1];
                String tempName = finalName + ".tmp." + System.currentTimeMillis() + "." + UUID.randomUUID().toString().substring(0, 6);
                Uri parentUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, parentDocId);
                tempUri = DocumentsContract.createDocument(
                    resolver,
                    parentUri,
                    mimeType != null && !mimeType.isEmpty() ? mimeType : "application/octet-stream",
                    tempName
                );
                if (tempUri == null) {
                    call.reject("WRITE_FAILED", "Could not create temp document");
                    return;
                }

                long copied = 0L;
                try (
                    InputStream is = resolver.openInputStream(srcUri);
                    ParcelFileDescriptor pfd = resolver.openFileDescriptor(tempUri, "w");
                    FileOutputStream fos = pfd != null ? new FileOutputStream(pfd.getFileDescriptor()) : null
                ) {
                    if (is == null || fos == null) {
                        throw new IOException("Unable to open shared stream");
                    }
                    byte[] buf = new byte[65536];
                    int read;
                    while ((read = is.read(buf)) != -1) {
                        fos.write(buf, 0, read);
                        copied += read;
                    }
                    fos.flush();
                    pfd.getFileDescriptor().sync();
                }

                commitTempDocument(resolver, treeUri, parentDocId, tempUri, finalName);
                JSObject out = new JSObject();
                out.put("ok", true);
                out.put("bytes", copied);
                call.resolve(out);
            } catch (IOException ioe) {
                safeDelete(resolver, tempUri);
                String code = isLowSpaceException(ioe) ? "LOW_STORAGE" : "WRITE_FAILED";
                call.reject(code, ioe.getMessage(), ioe);
            } catch (Exception e) {
                safeDelete(resolver, tempUri);
                call.reject("WRITE_FAILED", e.getMessage(), e);
            }
        });
    }

    // =========================================================================
    // Internal Helpers (Media + Cache + External URIs + SAF)
    // =========================================================================

    private static boolean shouldKeepBackupForPath(String relPath) {
        String lower = relPath.toLowerCase(Locale.US);
        return lower.equals("library.json")
            || lower.endsWith("/meta.json")
            || lower.endsWith("/state.json")
            || lower.endsWith("/progress.json")
            || lower.endsWith("/annotations.json");
    }

    private void writeMediaFileAtomic(File target, byte[] bytes, boolean retainBackup) throws IOException {
        File parent = target.getParentFile();
        if (parent != null && !parent.exists() && !parent.mkdirs()) {
            throw new IOException("Could not create parent directory: " + parent.getAbsolutePath());
        }
        File temp = new File(
            parent,
            target.getName() + ".tmp." + System.currentTimeMillis() + "." + UUID.randomUUID().toString().substring(0, 6)
        );
        try (FileOutputStream fos = new FileOutputStream(temp)) {
            fos.write(bytes);
            fos.flush();
            fos.getFD().sync();
        } catch (IOException ioe) {
            temp.delete();
            throw ioe;
        }
        commitMediaTempFile(temp, target, retainBackup);
    }

    private void commitMediaTempFile(File temp, File target, boolean retainBackup) throws IOException {
        File bak = new File(target.getParentFile(), target.getName() + ".bak");
        if (bak.exists()) {
            bak.delete();
        }
        boolean movedOld = false;
        if (target.exists()) {
            movedOld = target.renameTo(bak);
            if (!movedOld) {
                target.delete();
            }
        }
        if (!temp.renameTo(target)) {
            // Fallback copy+sync if renameTo fails across weird OEM VFS
            try (FileInputStream fis = new FileInputStream(temp);
                 FileOutputStream fos = new FileOutputStream(target)) {
                byte[] buf = new byte[32768];
                int r;
                while ((r = fis.read(buf)) != -1) {
                    fos.write(buf, 0, r);
                }
                fos.flush();
                fos.getFD().sync();
            } catch (IOException copyErr) {
                if (movedOld && bak.exists() && !target.exists()) {
                    bak.renameTo(target);
                }
                temp.delete();
                throw copyErr;
            }
            temp.delete();
        }
        if (!retainBackup && bak.exists()) {
            bak.delete();
        }
    }

    private static byte[] readAllBytesFromFile(File f) throws IOException {
        try (FileInputStream fis = new FileInputStream(f)) {
            ByteArrayOutputStream baos = new ByteArrayOutputStream();
            byte[] buf = new byte[32768];
            int r;
            while ((r = fis.read(buf)) != -1) {
                baos.write(buf, 0, r);
            }
            return baos.toByteArray();
        }
    }

    private static byte[] readSliceFromFile(File f, long offset, int length) throws IOException {
        int safeLen = Math.max(0, Math.min(MAX_SLICE_BYTES, length));
        try (FileInputStream fis = new FileInputStream(f)) {
            FileChannel ch = fis.getChannel();
            ch.position(Math.max(0L, offset));
            ByteBuffer buf = ByteBuffer.allocate(safeLen);
            int total = 0;
            while (total < safeLen) {
                int r = ch.read(buf);
                if (r <= 0) break;
                total += r;
            }
            return Arrays.copyOf(buf.array(), total);
        }
    }

    private static void deleteFileRecursive(File f) {
        if (f == null || !f.exists()) return;
        if (f.isDirectory()) {
            File[] children = f.listFiles();
            if (children != null) {
                for (File c : children) {
                    deleteFileRecursive(c);
                }
            }
        }
        f.delete();
    }

    private static void collectFilesFlat(File dir, List<File> out) {
        if (dir == null || !dir.exists()) return;
        File[] children = dir.listFiles();
        if (children == null) return;
        for (File c : children) {
            if (c.isDirectory()) {
                collectFilesFlat(c, out);
            } else if (c.isFile() && !c.getName().contains(".tmp.")) {
                out.add(c);
            }
        }
    }

    private static long computeFileSizeRecursive(File node) {
        if (node == null || !node.exists()) return 0L;
        if (node.isFile()) return node.length();
        long sum = 0L;
        File[] children = node.listFiles();
        if (children != null) {
            for (File c : children) {
                String name = c.getName();
                if (name.contains(".tmp.") || name.endsWith(".bak")) continue;
                sum += computeFileSizeRecursive(c);
            }
        }
        return sum;
    }

    private static long queryFileAvailableBytes(File dir) {
        try {
            StatFs sf = new StatFs(dir.getAbsolutePath());
            return sf.getAvailableBytes();
        } catch (Exception ignored) {
            return -1L;
        }
    }

    private boolean isAllowedExternalScheme(Uri uri) {
        if (uri == null) return false;
        String scheme = uri.getScheme();
        if ("content".equals(scheme)) return true;
        if ("file".equals(scheme)) {
            String path = uri.getPath();
            if (path == null || path.isEmpty()) return false;
            String pkg = getContext().getPackageName();
            if (path.contains("/data/" + pkg) || path.contains("/data/data/" + pkg)) {
                return false;
            }
            return true;
        }
        return false;
    }

    private boolean hasPersistedReadPermission(ContentResolver resolver, Uri targetUri) {
        List<UriPermission> perms = resolver.getPersistedUriPermissions();
        for (UriPermission p : perms) {
            if (p.isReadPermission() && p.getUri().equals(targetUri)) {
                return true;
            }
        }
        // Check if target document URI falls under a persisted tree permission
        String targetStr = targetUri.toString();
        for (UriPermission p : perms) {
            if (p.isReadPermission()) {
                String permStr = p.getUri().toString();
                if (targetStr.startsWith(permStr)) {
                    return true;
                }
            }
        }
        return false;
    }

    private JSObject queryDocumentMetadataJson(ContentResolver resolver, Uri uri) {
        JSObject item = new JSObject();
        String name = null;
        long size = 0L;
        long lastModified = 0L;
        int flags = 0;
        String mimeType = resolver.getType(uri);

        try (Cursor c = resolver.query(uri, null, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                int idxName = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (idxName >= 0 && !c.isNull(idxName)) name = c.getString(idxName);

                int idxSize = c.getColumnIndex(OpenableColumns.SIZE);
                if (idxSize >= 0 && !c.isNull(idxSize)) size = c.getLong(idxSize);

                int idxMod = c.getColumnIndex(DocumentsContract.Document.COLUMN_LAST_MODIFIED);
                if (idxMod >= 0 && !c.isNull(idxMod)) lastModified = c.getLong(idxMod);

                int idxFlags = c.getColumnIndex(DocumentsContract.Document.COLUMN_FLAGS);
                if (idxFlags >= 0 && !c.isNull(idxFlags)) flags = c.getInt(idxFlags);

                int idxMime = c.getColumnIndex(DocumentsContract.Document.COLUMN_MIME_TYPE);
                if ((mimeType == null || mimeType.isEmpty()) && idxMime >= 0 && !c.isNull(idxMime)) {
                    mimeType = c.getString(idxMime);
                }
            }
        } catch (Exception ignored) {
        }

        if ((name == null || name.isEmpty()) && uri.getPath() != null) {
            String path = uri.getPath();
            int cut = path.lastIndexOf('/');
            name = cut >= 0 ? path.substring(cut + 1) : path;
        }
        if ("file".equals(uri.getScheme()) && uri.getPath() != null) {
            File f = new File(uri.getPath());
            if (f.isFile()) {
                if (size <= 0) size = f.length();
                if (lastModified <= 0) lastModified = f.lastModified();
                if (name == null || name.isEmpty()) name = f.getName();
            }
        }

        item.put("name", name != null && !name.isEmpty() ? name : "Document");
        item.put("size", Math.max(0L, size));
        item.put("mimeType", mimeType != null && !mimeType.isEmpty() ? mimeType : "application/octet-stream");
        item.put("lastModified", lastModified);
        item.put("canDeleteOriginal", (flags & DocumentsContract.Document.FLAG_SUPPORTS_DELETE) != 0);
        return item;
    }

    private static boolean isSupportedBookEntry(String name, String mime) {
        if (name != null) {
            int dot = name.lastIndexOf('.');
            if (dot >= 0 && dot < name.length() - 1) {
                String ext = name.substring(dot + 1).toLowerCase(Locale.US);
                if (SUPPORTED_BOOK_EXTS.contains(ext)) return true;
            }
        }
        if (mime != null) {
            String lm = mime.toLowerCase(Locale.US);
            return lm.equals("application/pdf")
                || lm.equals("application/epub+zip")
                || lm.equals("application/vnd.openxmlformats-officedocument.wordprocessingml.document")
                || lm.equals("text/plain")
                || lm.startsWith("image/");
        }
        return false;
    }

    private long hashStreamFallback(
        ContentResolver resolver,
        Uri uri,
        MessageDigest digest,
        long knownSize
    ) throws IOException {
        byte[] head = new byte[FINGERPRINT_SAMPLE_BYTES];
        int headFilled = 0;
        byte[] tailRing = new byte[FINGERPRINT_SAMPLE_BYTES];
        int tailPos = 0;
        long total = 0L;

        try (InputStream is = resolver.openInputStream(uri)) {
            if (is == null) throw new IOException("Unable to open URI for fingerprint");
            byte[] buf = new byte[32768];
            int r;
            while ((r = is.read(buf)) != -1) {
                if (headFilled < FINGERPRINT_SAMPLE_BYTES) {
                    int take = Math.min(r, FINGERPRINT_SAMPLE_BYTES - headFilled);
                    System.arraycopy(buf, 0, head, headFilled, take);
                    headFilled += take;
                }
                for (int i = 0; i < r; i++) {
                    tailRing[tailPos] = buf[i];
                    tailPos = (tailPos + 1) % FINGERPRINT_SAMPLE_BYTES;
                }
                total += r;
            }
        }

        long finalSize = total > 0 ? total : knownSize;
        digest.update(head, 0, headFilled);
        if (finalSize > FINGERPRINT_SAMPLE_BYTES) {
            digest.update(tailRing, tailPos, FINGERPRINT_SAMPLE_BYTES - tailPos);
            digest.update(tailRing, 0, tailPos);
        }
        return finalSize;
    }

    private byte[] readSliceViaStream(
        ContentResolver resolver,
        Uri uri,
        long offset,
        int length
    ) throws IOException {
        try (InputStream is = resolver.openInputStream(uri)) {
            if (is == null) throw new IOException("Cannot open input stream");
            long toSkip = offset;
            byte[] skipBuf = new byte[16384];
            while (toSkip > 0) {
                long skipped = is.skip(toSkip);
                if (skipped > 0) {
                    toSkip -= skipped;
                } else {
                    int r = is.read(skipBuf, 0, (int) Math.min(skipBuf.length, toSkip));
                    if (r <= 0) break;
                    toSkip -= r;
                }
            }
            byte[] out = new byte[length];
            int totalRead = 0;
            while (totalRead < length) {
                int r = is.read(out, totalRead, length - totalRead);
                if (r <= 0) break;
                totalRead += r;
            }
            return Arrays.copyOf(out, totalRead);
        }
    }

    private String resolveEffectiveRootDocId(
        ContentResolver resolver,
        Uri treeUri,
        String rootSubdir
    ) throws IOException {
        String treeRoot = DocumentsContract.getTreeDocumentId(treeUri);
        if (rootSubdir == null || rootSubdir.trim().isEmpty()) {
            return treeRoot;
        }
        return ensureFolderDocId(resolver, treeUri, rootSubdir.trim(), treeRoot);
    }

    private String getDisplayNameForDocId(ContentResolver resolver, Uri treeUri, String docId) {
        Uri docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId);
        try (
            Cursor c = resolver.query(
                docUri,
                new String[] { DocumentsContract.Document.COLUMN_DISPLAY_NAME },
                null,
                null,
                null
            )
        ) {
            if (c != null && c.moveToFirst()) {
                return c.getString(0);
            }
        } catch (Exception ignored) {
        }
        return null;
    }

    private List<DocEntry> listChildren(ContentResolver resolver, Uri treeUri, String parentDocId) {
        return listChildrenWithFlags(resolver, treeUri, parentDocId);
    }

    private List<DocEntry> listChildrenWithFlags(ContentResolver resolver, Uri treeUri, String parentDocId) {
        List<DocEntry> out = new ArrayList<>();
        Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId);
        String[] proj = new String[] {
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE,
            DocumentsContract.Document.COLUMN_SIZE,
            DocumentsContract.Document.COLUMN_LAST_MODIFIED,
            DocumentsContract.Document.COLUMN_FLAGS,
        };
        try (Cursor c = resolver.query(childrenUri, proj, null, null, null)) {
            if (c == null) return out;
            while (c.moveToNext()) {
                DocEntry e = new DocEntry();
                e.docId = c.getString(0);
                e.name = c.getString(1);
                e.mimeType = c.getString(2);
                e.size = c.isNull(3) ? 0L : c.getLong(3);
                e.lastModified = c.isNull(4) ? 0L : c.getLong(4);
                e.flags = c.isNull(5) ? 0 : c.getInt(5);
                if (e.docId != null && e.name != null) {
                    out.add(e);
                }
            }
        } catch (Exception ignored) {
        }
        return out;
    }

    private DocEntry findChild(
        ContentResolver resolver,
        Uri treeUri,
        String parentDocId,
        String name
    ) {
        for (DocEntry e : listChildren(resolver, treeUri, parentDocId)) {
            if (name.equals(e.name)) {
                return e;
            }
        }
        return null;
    }

    private DocEntry findDocByPath(
        ContentResolver resolver,
        Uri treeUri,
        String startDocId,
        String relPath
    ) {
        if (relPath == null || relPath.isEmpty()) return null;
        String[] parts = relPath.split("/");
        String curDocId = startDocId;
        DocEntry cur = null;
        for (String seg : parts) {
            if (seg == null || seg.isEmpty() || ".".equals(seg)) continue;
            cur = findChild(resolver, treeUri, curDocId, seg);
            if (cur == null) return null;
            curDocId = cur.docId;
        }
        return cur;
    }

    private String ensureFolderDocId(
        ContentResolver resolver,
        Uri treeUri,
        String relFolderPath,
        String baseDocId
    ) throws IOException {
        String curDocId = (baseDocId == null || baseDocId.isEmpty())
            ? DocumentsContract.getTreeDocumentId(treeUri)
            : baseDocId;
        if (relFolderPath == null || relFolderPath.trim().isEmpty()) {
            return curDocId;
        }
        String[] parts = relFolderPath.split("/");
        for (String seg : parts) {
            if (seg == null || seg.isEmpty() || ".".equals(seg)) continue;
            DocEntry existing = findChild(resolver, treeUri, curDocId, seg);
            if (existing != null && existing.isDir()) {
                curDocId = existing.docId;
                continue;
            }
            Uri parentUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, curDocId);
            Uri created = DocumentsContract.createDocument(resolver, parentUri, DIR_MIME, seg);
            if (created == null) {
                throw new IOException("Could not create folder: " + seg);
            }
            curDocId = DocumentsContract.getDocumentId(created);
        }
        return curDocId;
    }

    private String[] splitParentAndName(String relPath) {
        String norm = relPath.replace("\\", "/");
        while (norm.startsWith("/")) norm = norm.substring(1);
        int idx = norm.lastIndexOf('/');
        if (idx < 0) return new String[] { "", norm };
        return new String[] { norm.substring(0, idx), norm.substring(idx + 1) };
    }

    private void atomicWriteBytesInternal(
        ContentResolver resolver,
        Uri treeUri,
        String rootSubdir,
        String relPath,
        String mimeType,
        byte[] bytes
    ) throws IOException {
        String effRoot = resolveEffectiveRootDocId(resolver, treeUri, rootSubdir);
        String[] parts = splitParentAndName(relPath);
        String parentDocId = ensureFolderDocId(resolver, treeUri, parts[0], effRoot);
        String finalName = parts[1];
        String tempName = finalName + ".tmp." + System.currentTimeMillis() + "." + UUID.randomUUID().toString().substring(0, 6);

        Uri parentUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, parentDocId);
        Uri tempUri = DocumentsContract.createDocument(resolver, parentUri, mimeType, tempName);
        if (tempUri == null) {
            throw new IOException("Failed to create temp file for " + relPath);
        }

        try {
            try (ParcelFileDescriptor pfd = resolver.openFileDescriptor(tempUri, "w")) {
                if (pfd == null) {
                    throw new IOException("Cannot open temp descriptor for " + relPath);
                }
                try (FileOutputStream fos = new FileOutputStream(pfd.getFileDescriptor())) {
                    fos.write(bytes);
                    fos.flush();
                    pfd.getFileDescriptor().sync();
                }
            }
            commitTempDocument(resolver, treeUri, parentDocId, tempUri, finalName);
        } catch (Exception e) {
            safeDelete(resolver, tempUri);
            if (e instanceof IOException) throw (IOException) e;
            throw new IOException(e.getMessage(), e);
        }
    }

    private void commitTempDocument(
        ContentResolver resolver,
        Uri treeUri,
        String parentDocId,
        Uri tempUri,
        String finalName
    ) throws IOException {
        String bakName = finalName + ".bak";
        DocEntry oldBak = findChild(resolver, treeUri, parentDocId, bakName);
        if (oldBak != null) {
            safeDelete(resolver, DocumentsContract.buildDocumentUriUsingTree(treeUri, oldBak.docId));
        }

        DocEntry existingTarget = findChild(resolver, treeUri, parentDocId, finalName);
        Uri movedExistingToBak = null;
        if (existingTarget != null) {
            Uri existingUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, existingTarget.docId);
            try {
                movedExistingToBak = DocumentsContract.renameDocument(resolver, existingUri, bakName);
            } catch (Exception renameOldErr) {
                safeDelete(resolver, existingUri);
            }
        }

        try {
            Uri renamed = DocumentsContract.renameDocument(resolver, tempUri, finalName);
            if (renamed == null) {
                throw new IOException("Rename returned null for " + finalName);
            }
            if (movedExistingToBak != null) {
                safeDelete(resolver, movedExistingToBak);
            }
        } catch (Exception renameErr) {
            if (movedExistingToBak != null) {
                try {
                    DocumentsContract.renameDocument(resolver, movedExistingToBak, finalName);
                } catch (Exception ignored) {
                }
            }
            throw new IOException("Atomic commit failed for " + finalName + ": " + renameErr.getMessage(), renameErr);
        }
    }

    private boolean deleteDocRecursive(ContentResolver resolver, Uri treeUri, DocEntry entry) {
        Uri uri = DocumentsContract.buildDocumentUriUsingTree(treeUri, entry.docId);
        if (entry.isDir()) {
            List<DocEntry> children = listChildren(resolver, treeUri, entry.docId);
            for (DocEntry c : children) {
                deleteDocRecursive(resolver, treeUri, c);
            }
        }
        try {
            return DocumentsContract.deleteDocument(resolver, uri);
        } catch (Exception e) {
            return false;
        }
    }

    private void safeDelete(ContentResolver resolver, Uri docUri) {
        if (docUri == null) return;
        try {
            DocumentsContract.deleteDocument(resolver, docUri);
        } catch (Exception ignored) {
        }
    }

    private byte[] readAllBytesFromUri(ContentResolver resolver, Uri docUri) throws IOException {
        try (InputStream is = resolver.openInputStream(docUri)) {
            if (is == null) throw new IOException("Cannot open input stream");
            ByteArrayOutputStream baos = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int read;
            while ((read = is.read(buf)) != -1) {
                baos.write(buf, 0, read);
            }
            return baos.toByteArray();
        }
    }

    private long queryAvailableBytes(ContentResolver resolver, Uri treeUri, String rootDocId) {
        try {
            Uri rootUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, rootDocId);
            try (ParcelFileDescriptor pfd = resolver.openFileDescriptor(rootUri, "r")) {
                if (pfd != null) {
                    StructStatVfs stat = Os.fstatvfs(pfd.getFileDescriptor());
                    return stat.f_bavail * stat.f_frsize;
                }
            }
        } catch (Exception ignored) {
        }
        try {
            File ext = Environment.getExternalStorageDirectory();
            if (ext != null) {
                StatFs statFs = new StatFs(ext.getAbsolutePath());
                return statFs.getAvailableBytes();
            }
        } catch (Exception ignored) {
        }
        return -1L;
    }

    private long computeDirBytesRecursive(ContentResolver resolver, Uri treeUri, String dirDocId) {
        long sum = 0L;
        for (DocEntry e : listChildren(resolver, treeUri, dirDocId)) {
            if (e.name.contains(".tmp.") || e.name.endsWith(".bak")) continue;
            if (e.isDir()) {
                sum += computeDirBytesRecursive(resolver, treeUri, e.docId);
            } else {
                sum += Math.max(0L, e.size);
            }
        }
        return sum;
    }

    private long collectFilesForCopy(
        ContentResolver resolver,
        Uri treeUri,
        String dirDocId,
        String prefix,
        List<String[]> out
    ) {
        long total = 0L;
        for (DocEntry e : listChildren(resolver, treeUri, dirDocId)) {
            if (e.name.contains(".tmp.") || e.name.endsWith(".bak")) continue;
            String rel = prefix.isEmpty() ? e.name : (prefix + "/" + e.name);
            if (e.isDir()) {
                total += collectFilesForCopy(resolver, treeUri, e.docId, rel, out);
            } else {
                out.add(new String[] {
                    rel,
                    e.mimeType != null ? e.mimeType : "application/octet-stream",
                    e.docId,
                });
                total += Math.max(0L, e.size);
            }
        }
        return total;
    }

    private static boolean isLowSpaceException(Throwable t) {
        String msg = t.getMessage() != null ? t.getMessage().toLowerCase(Locale.US) : "";
        return msg.contains("enospc") || msg.contains("no space") || msg.contains("quota");
    }
}
