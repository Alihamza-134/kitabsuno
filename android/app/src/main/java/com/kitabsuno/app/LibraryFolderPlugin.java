package com.kitabsuno.app;

import android.app.Activity;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Intent;
import android.content.UriPermission;
import android.database.Cursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.os.StatFs;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;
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
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(name = "LibraryFolder")
public class LibraryFolderPlugin extends Plugin {

    private static final ExecutorService IO_POOL = Executors.newCachedThreadPool();
    private static final int FINGERPRINT_SAMPLE_BYTES = 1024 * 1024;
    private static final int MAX_SLICE_BYTES = 2 * 1024 * 1024;
    private static final int MAX_SMALL_URI_BYTES = 16 * 1024 * 1024;

    private static class MediaWriteSession {
        File targetFile;
        File tempFile;
        FileOutputStream fos;
    }

    private final Map<String, MediaWriteSession> mediaWriteSessions = new ConcurrentHashMap<>();

    // =========================================================================
    // Automatic Invisible Persistence in Android/media/<pkg>/KitabSuno + Cache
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

    // ---------- App Cache Tier (Covers, Thumbnails, Temporary Share Copies) ----------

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
    // Native Document Pickers (ACTION_OPEN_DOCUMENT) + Zero-Copy URI Streaming
    // =========================================================================

    @PluginMethod
    public void pickBookFiles(PluginCall call) {
        Intent intent = buildDocumentPickerIntent(true);
        startActivityForResult(call, intent, "handlePickBookFilesResult");
    }

    @PluginMethod
    public void pickSingleBookFile(PluginCall call) {
        Intent intent = buildDocumentPickerIntent(false);
        startActivityForResult(call, intent, "handlePickSingleBookFileResult");
    }

    private Intent buildDocumentPickerIntent(boolean allowMultiple) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, allowMultiple);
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
        return intent;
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
                boolean persisted = takePersistableReadPermission(resolver, u);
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

    @ActivityCallback
    private void handlePickSingleBookFileResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
            JSObject out = new JSObject();
            out.put("cancelled", true);
            call.resolve(out);
            return;
        }
        Uri u = result.getData().getData();
        IO_POOL.execute(() -> {
            ContentResolver resolver = getContext().getContentResolver();
            boolean persisted = takePersistableReadPermission(resolver, u);
            JSObject item = queryDocumentMetadataJson(resolver, u);
            item.put("uri", u.toString());
            item.put("persisted", persisted);
            JSObject out = new JSObject();
            out.put("cancelled", false);
            out.put("file", item);
            call.resolve(out);
        });
    }

    @PluginMethod
    public void registerBookUri(PluginCall call) {
        String bookId = call.getString("bookId", "");
        String uriStr = call.getString("uri", "");
        if (bookId == null || bookId.trim().isEmpty()) {
            call.reject("INVALID_ARGS", "bookId is required");
            return;
        }
        if (uriStr != null && !uriStr.trim().isEmpty()) {
            Uri parsed = Uri.parse(uriStr.trim());
            if (!BookStreamServer.isAllowedExternalScheme(getContext(), parsed)) {
                call.reject("INVALID_URI", "Unsupported URI scheme");
                return;
            }
        }
        BookStreamServer.registerUri(getContext(), bookId, uriStr);
        JSObject out = new JSObject();
        out.put("ok", true);
        call.resolve(out);
    }

    @PluginMethod
    public void registerBookUris(PluginCall call) {
        JSObject entriesObj = call.getObject("entries");
        if (entriesObj != null) {
            Map<String, String> map = new HashMap<>();
            Iterator<String> keys = entriesObj.keys();
            while (keys.hasNext()) {
                String k = keys.next();
                String v = entriesObj.optString(k, "");
                if (v != null && !v.isEmpty()) {
                    Uri parsed = Uri.parse(v);
                    if (BookStreamServer.isAllowedExternalScheme(getContext(), parsed)) {
                        map.put(k, v);
                    }
                }
            }
            BookStreamServer.registerBatch(getContext(), map);
        }
        JSObject out = new JSObject();
        out.put("ok", true);
        call.resolve(out);
    }

    @PluginMethod
    public void unregisterBookUri(PluginCall call) {
        String bookId = call.getString("bookId", "");
        if (bookId != null && !bookId.trim().isEmpty()) {
            BookStreamServer.unregisterUri(getContext(), bookId);
        }
        JSObject out = new JSObject();
        out.put("ok", true);
        call.resolve(out);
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
                if (!BookStreamServer.isAllowedExternalScheme(getContext(), uri)) {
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
                if (!BookStreamServer.isAllowedExternalScheme(getContext(), uri)) {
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
    public void readExternalUriBytes(PluginCall call) {
        String uriStr = call.getString("uri", "");
        int maxBytes = Math.min(MAX_SMALL_URI_BYTES, Math.max(1024, call.getInt("maxBytes", MAX_SMALL_URI_BYTES)));
        if (uriStr == null || uriStr.isEmpty()) {
            call.reject("INVALID_ARGS", "uri is required");
            return;
        }
        IO_POOL.execute(() -> {
            try {
                Uri uri = Uri.parse(uriStr);
                if (!BookStreamServer.isAllowedExternalScheme(getContext(), uri)) {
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

    // =========================================================================
    // Internal Helpers (Media + Cache + External URIs)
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

    private boolean takePersistableReadPermission(ContentResolver resolver, Uri u) {
        try {
            resolver.takePersistableUriPermission(u, Intent.FLAG_GRANT_READ_URI_PERMISSION);
            return true;
        } catch (Exception ignored) {
            return hasPersistedReadPermission(resolver, u);
        }
    }

    private boolean hasPersistedReadPermission(ContentResolver resolver, Uri targetUri) {
        List<UriPermission> perms = resolver.getPersistedUriPermissions();
        for (UriPermission p : perms) {
            if (p.isReadPermission() && p.getUri().equals(targetUri)) {
                return true;
            }
        }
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
        String mimeType = resolver.getType(uri);

        try (Cursor c = resolver.query(uri, null, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                int idxName = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (idxName >= 0 && !c.isNull(idxName)) name = c.getString(idxName);

                int idxSize = c.getColumnIndex(OpenableColumns.SIZE);
                if (idxSize >= 0 && !c.isNull(idxSize)) size = c.getLong(idxSize);

                int idxMod = c.getColumnIndex(DocumentsContract.Document.COLUMN_LAST_MODIFIED);
                if (idxMod >= 0 && !c.isNull(idxMod)) lastModified = c.getLong(idxMod);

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
        return item;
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

    private static boolean isLowSpaceException(Throwable t) {
        String msg = t.getMessage() != null ? t.getMessage().toLowerCase(Locale.US) : "";
        return msg.contains("enospc") || msg.contains("no space") || msg.contains("quota");
    }
}
