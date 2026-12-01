package com.kitabsuno.app;

import android.app.Activity;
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
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(name = "LibraryFolder")
public class LibraryFolderPlugin extends Plugin {

    private static final String DIR_MIME = DocumentsContract.Document.MIME_TYPE_DIR;
    private static final ExecutorService IO_POOL = Executors.newCachedThreadPool();

    private static class WriteSession {
        Uri treeUri;
        String parentDocId;
        Uri tempUri;
        String finalName;
        String tempName;
        ParcelFileDescriptor pfd;
        FileOutputStream fos;
    }

    private static class DocEntry {
        String docId;
        String name;
        String mimeType;
        long size;
        long lastModified;

        boolean isDir() {
            return DIR_MIME.equals(mimeType);
        }
    }

    private final Map<String, WriteSession> writeSessions = new ConcurrentHashMap<>();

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
                            // Clean up orphaned temp files older than 2 minutes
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

    // ---------- Internal Helpers ----------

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
        List<DocEntry> out = new ArrayList<>();
        Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId);
        String[] proj = new String[] {
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE,
            DocumentsContract.Document.COLUMN_SIZE,
            DocumentsContract.Document.COLUMN_LAST_MODIFIED,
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
                // Some custom SAF providers disallow renaming; delete only after temp is synced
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
            // Attempt rollback from .bak if target is missing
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
