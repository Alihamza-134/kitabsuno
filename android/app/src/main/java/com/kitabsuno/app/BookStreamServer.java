package com.kitabsuno.app;

import android.content.ContentResolver;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.res.AssetFileDescriptor;
import android.database.Cursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import java.io.BufferedInputStream;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.channels.FileChannel;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Serves registered external content:// or file:// book URIs to the WebView over
 * https://localhost/__book/<id> with full HTTP Range (206 Partial Content) support,
 * so pdf.js and document readers can stream/seek large files in place without copying
 * or base64-encoding bytes across the Capacitor bridge.
 */
public final class BookStreamServer {
    public static final String BOOK_PATH_PREFIX = "/__book/";
    private static final String PREFS_NAME = "kitabsuno_book_uris";
    private static final Map<String, String> REGISTRY = new ConcurrentHashMap<>();
    private static volatile boolean prefsLoaded = false;

    private BookStreamServer() {}

    private static synchronized void ensureLoaded(Context context) {
        if (prefsLoaded || context == null) return;
        SharedPreferences prefs = context.getApplicationContext()
            .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        Map<String, ?> all = prefs.getAll();
        for (Map.Entry<String, ?> entry : all.entrySet()) {
            Object v = entry.getValue();
            if (v instanceof String && !((String) v).isEmpty()) {
                REGISTRY.put(entry.getKey(), (String) v);
            }
        }
        prefsLoaded = true;
    }

    public static void registerUri(Context context, String bookId, String uriString) {
        if (context == null || bookId == null || bookId.trim().isEmpty()) return;
        ensureLoaded(context);
        String key = bookId.trim();
        SharedPreferences prefs = context.getApplicationContext()
            .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        if (uriString == null || uriString.trim().isEmpty()) {
            REGISTRY.remove(key);
            prefs.edit().remove(key).apply();
            return;
        }
        String val = uriString.trim();
        REGISTRY.put(key, val);
        prefs.edit().putString(key, val).apply();
    }

    public static void registerBatch(Context context, Map<String, String> entries) {
        if (context == null || entries == null || entries.isEmpty()) return;
        ensureLoaded(context);
        SharedPreferences prefs = context.getApplicationContext()
            .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        SharedPreferences.Editor editor = prefs.edit();
        for (Map.Entry<String, String> e : entries.entrySet()) {
            String k = e.getKey() != null ? e.getKey().trim() : "";
            String v = e.getValue() != null ? e.getValue().trim() : "";
            if (!k.isEmpty() && !v.isEmpty()) {
                REGISTRY.put(k, v);
                editor.putString(k, v);
            }
        }
        editor.apply();
    }

    public static void unregisterUri(Context context, String bookId) {
        if (context == null || bookId == null || bookId.trim().isEmpty()) return;
        ensureLoaded(context);
        String key = bookId.trim();
        REGISTRY.remove(key);
        context.getApplicationContext()
            .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .remove(key)
            .apply();
    }

    public static String getRegisteredUri(Context context, String bookId) {
        if (context == null || bookId == null) return null;
        ensureLoaded(context);
        return REGISTRY.get(bookId.trim());
    }

    public static boolean isAllowedExternalScheme(Context context, Uri uri) {
        if (uri == null) return false;
        String scheme = uri.getScheme();
        if ("content".equals(scheme)) return true;
        if ("file".equals(scheme)) {
            String path = uri.getPath();
            if (path == null || path.isEmpty()) return false;
            String pkg = context != null ? context.getPackageName() : "";
            if (!pkg.isEmpty() && (path.contains("/data/" + pkg) || path.contains("/data/data/" + pkg))) {
                return false;
            }
            return true;
        }
        return false;
    }

    public static WebResourceResponse maybeIntercept(Context context, WebResourceRequest request) {
        if (context == null || request == null) return null;
        Uri url = request.getUrl();
        if (url == null) return null;

        String host = url.getHost();
        if (host == null || (!"localhost".equalsIgnoreCase(host) && !"127.0.0.1".equals(host))) {
            return null;
        }
        String path = url.getPath();
        if (path == null || !path.startsWith(BOOK_PATH_PREFIX)) {
            return null;
        }

        String rawId = path.substring(BOOK_PATH_PREFIX.length());
        int slashIdx = rawId.indexOf('/');
        if (slashIdx >= 0) {
            rawId = rawId.substring(0, slashIdx);
        }
        String bookId = Uri.decode(rawId);

        String method = request.getMethod() != null
            ? request.getMethod().toUpperCase(Locale.US)
            : "GET";

        if ("OPTIONS".equals(method)) {
            return new WebResourceResponse(
                "text/plain",
                "utf-8",
                200,
                "OK",
                baseCorsHeaders(),
                new ByteArrayInputStream(new byte[0])
            );
        }

        if (bookId == null || bookId.isEmpty()) {
            return errorResponse(404, "Not Found");
        }

        String uriStr = getRegisteredUri(context, bookId);
        if (uriStr == null || uriStr.isEmpty()) {
            return errorResponse(404, "Book URI not registered");
        }

        Uri sourceUri = Uri.parse(uriStr);
        if (!isAllowedExternalScheme(context, sourceUri)) {
            return errorResponse(403, "Forbidden URI scheme");
        }

        return serveUriWithRange(context.getApplicationContext(), sourceUri, method, request.getRequestHeaders());
    }

    private static WebResourceResponse serveUriWithRange(
        Context context,
        Uri uri,
        String method,
        Map<String, String> requestHeaders
    ) {
        ContentResolver resolver = context.getContentResolver();
        String mimeType = resolveMimeType(resolver, uri);
        long totalSize = resolveContentLength(resolver, uri);

        if ("HEAD".equals(method)) {
            Map<String, String> headers = baseCorsHeaders();
            if (totalSize > 0) {
                headers.put("Accept-Ranges", "bytes");
                headers.put("Content-Length", String.valueOf(totalSize));
            }
            return new WebResourceResponse(
                mimeType,
                null,
                200,
                "OK",
                headers,
                new ByteArrayInputStream(new byte[0])
            );
        }

        String rangeHeader = findHeaderIgnoreCase(requestHeaders, "Range");
        if (rangeHeader != null && !rangeHeader.trim().isEmpty() && totalSize > 0) {
            long[] range = parseByteRange(rangeHeader, totalSize);
            if (range == null) {
                Map<String, String> h416 = baseCorsHeaders();
                h416.put("Content-Range", "bytes */" + totalSize);
                return new WebResourceResponse(
                    "text/plain",
                    "utf-8",
                    416,
                    "Range Not Satisfiable",
                    h416,
                    new ByteArrayInputStream(new byte[0])
                );
            }

            long start = range[0];
            long end = range[1];
            long contentLen = (end - start) + 1L;

            InputStream rangeStream = openStreamAtOffset(resolver, uri, start, contentLen);
            if (rangeStream == null) {
                return errorResponse(404, "Could not open source book");
            }

            Map<String, String> headers = baseCorsHeaders();
            headers.put("Accept-Ranges", "bytes");
            headers.put("Content-Range", "bytes " + start + "-" + end + "/" + totalSize);
            headers.put("Content-Length", String.valueOf(contentLen));
            return new WebResourceResponse(
                mimeType,
                null,
                206,
                "Partial Content",
                headers,
                rangeStream
            );
        }

        // Full stream fallback (200 OK)
        InputStream fullStream = openFullStream(resolver, uri);
        if (fullStream == null) {
            return errorResponse(404, "Could not open source book");
        }
        Map<String, String> headers = baseCorsHeaders();
        if (totalSize > 0) {
            headers.put("Accept-Ranges", "bytes");
            headers.put("Content-Length", String.valueOf(totalSize));
        }
        return new WebResourceResponse(mimeType, null, 200, "OK", headers, fullStream);
    }

    private static InputStream openStreamAtOffset(
        ContentResolver resolver,
        Uri uri,
        long offset,
        long maxBytes
    ) {
        ParcelFileDescriptor pfd = null;
        try {
            pfd = resolver.openFileDescriptor(uri, "r");
            if (pfd != null) {
                FileInputStream fis = new FileInputStream(pfd.getFileDescriptor());
                try {
                    FileChannel ch = fis.getChannel();
                    ch.position(offset);
                    return new BoundedClosingInputStream(
                        new BufferedInputStream(fis, 65536),
                        pfd,
                        maxBytes
                    );
                } catch (Exception seekEx) {
                    closeQuietly(fis);
                    closeQuietly(pfd);
                    pfd = null;
                }
            }
        } catch (Exception ignored) {
            closeQuietly(pfd);
        }

        // Fallback: non-seekable InputStream + skip
        try {
            InputStream is = resolver.openInputStream(uri);
            if (is == null) return null;
            skipFully(is, offset);
            return new BoundedClosingInputStream(new BufferedInputStream(is, 65536), null, maxBytes);
        } catch (Exception e) {
            return null;
        }
    }

    private static InputStream openFullStream(ContentResolver resolver, Uri uri) {
        try {
            ParcelFileDescriptor pfd = resolver.openFileDescriptor(uri, "r");
            if (pfd != null) {
                FileInputStream fis = new FileInputStream(pfd.getFileDescriptor());
                return new BoundedClosingInputStream(
                    new BufferedInputStream(fis, 65536),
                    pfd,
                    Long.MAX_VALUE
                );
            }
        } catch (Exception ignored) {
        }
        try {
            InputStream is = resolver.openInputStream(uri);
            return is != null ? new BufferedInputStream(is, 65536) : null;
        } catch (Exception e) {
            return null;
        }
    }

    private static void skipFully(InputStream is, long offset) throws IOException {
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
    }

    private static long resolveContentLength(ContentResolver resolver, Uri uri) {
        if ("file".equals(uri.getScheme()) && uri.getPath() != null) {
            File f = new File(uri.getPath());
            if (f.isFile() && f.length() > 0) return f.length();
        }
        try (ParcelFileDescriptor pfd = resolver.openFileDescriptor(uri, "r")) {
            if (pfd != null) {
                long stat = pfd.getStatSize();
                if (stat > 0) return stat;
                try (FileInputStream fis = new FileInputStream(pfd.getFileDescriptor())) {
                    long chSize = fis.getChannel().size();
                    if (chSize > 0) return chSize;
                } catch (Exception ignored) {
                }
            }
        } catch (Exception ignored) {
        }
        try (AssetFileDescriptor afd = resolver.openAssetFileDescriptor(uri, "r")) {
            if (afd != null && afd.getLength() > 0) {
                return afd.getLength();
            }
        } catch (Exception ignored) {
        }
        try (Cursor c = resolver.query(uri, new String[] { OpenableColumns.SIZE }, null, null, null)) {
            if (c != null && c.moveToFirst() && !c.isNull(0)) {
                long sz = c.getLong(0);
                if (sz > 0) return sz;
            }
        } catch (Exception ignored) {
        }
        return -1L;
    }

    private static String resolveMimeType(ContentResolver resolver, Uri uri) {
        String mime = null;
        try {
            mime = resolver.getType(uri);
        } catch (Exception ignored) {
        }
        if (mime == null || mime.isEmpty() || "application/octet-stream".equals(mime)) {
            String path = uri.getPath();
            String lower = path != null ? path.toLowerCase(Locale.US) : "";
            if (lower.endsWith(".pdf")) return "application/pdf";
            if (lower.endsWith(".epub")) return "application/epub+zip";
            if (lower.endsWith(".docx")) {
                return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
            }
            if (lower.endsWith(".txt")) return "text/plain";
            if (lower.endsWith(".png")) return "image/png";
            if (lower.endsWith(".webp")) return "image/webp";
            if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
            return "application/pdf";
        }
        return mime;
    }

    private static long[] parseByteRange(String header, long totalSize) {
        String val = header.trim().toLowerCase(Locale.US);
        if (!val.startsWith("bytes=")) return null;
        String spec = val.substring(6).trim();
        int comma = spec.indexOf(',');
        if (comma >= 0) spec = spec.substring(0, comma).trim();
        int dash = spec.indexOf('-');
        if (dash < 0) return null;

        String startPart = spec.substring(0, dash).trim();
        String endPart = spec.substring(dash + 1).trim();

        long start;
        long end;
        try {
            if (startPart.isEmpty()) {
                long suffixLen = Long.parseLong(endPart);
                if (suffixLen <= 0) return null;
                start = Math.max(0L, totalSize - suffixLen);
                end = totalSize - 1L;
            } else {
                start = Long.parseLong(startPart);
                end = endPart.isEmpty() ? (totalSize - 1L) : Long.parseLong(endPart);
            }
        } catch (NumberFormatException e) {
            return null;
        }

        if (start < 0 || start >= totalSize) return null;
        if (end >= totalSize) end = totalSize - 1L;
        if (end < start) return null;
        return new long[] { start, end };
    }

    private static String findHeaderIgnoreCase(Map<String, String> headers, String target) {
        if (headers == null || target == null) return null;
        for (Map.Entry<String, String> e : headers.entrySet()) {
            if (e.getKey() != null && e.getKey().equalsIgnoreCase(target)) {
                return e.getValue();
            }
        }
        return null;
    }

    private static Map<String, String> baseCorsHeaders() {
        Map<String, String> headers = new HashMap<>();
        headers.put("Access-Control-Allow-Origin", "*");
        headers.put("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
        headers.put("Access-Control-Allow-Headers", "Range, Content-Type");
        headers.put("Access-Control-Expose-Headers", "Accept-Ranges, Content-Range, Content-Length");
        headers.put("Cache-Control", "no-store");
        return headers;
    }

    private static WebResourceResponse errorResponse(int statusCode, String reason) {
        return new WebResourceResponse(
            "text/plain",
            "utf-8",
            statusCode,
            reason,
            baseCorsHeaders(),
            new ByteArrayInputStream(new byte[0])
        );
    }

    private static void closeQuietly(ParcelFileDescriptor pfd) {
        if (pfd != null) {
            try {
                pfd.close();
            } catch (Exception ignored) {
            }
        }
    }

    private static void closeQuietly(InputStream is) {
        if (is != null) {
            try {
                is.close();
            } catch (Exception ignored) {
            }
        }
    }

    private static final class BoundedClosingInputStream extends InputStream {
        private final InputStream delegate;
        private final ParcelFileDescriptor pfd;
        private long remaining;
        private boolean closed = false;

        BoundedClosingInputStream(InputStream delegate, ParcelFileDescriptor pfd, long maxBytes) {
            this.delegate = delegate;
            this.pfd = pfd;
            this.remaining = maxBytes;
        }

        @Override
        public int read() throws IOException {
            if (closed || remaining <= 0) return -1;
            int b = delegate.read();
            if (b >= 0 && remaining != Long.MAX_VALUE) {
                remaining--;
            }
            return b;
        }

        @Override
        public int read(byte[] b, int off, int len) throws IOException {
            if (closed || remaining <= 0) return -1;
            int toRead = remaining == Long.MAX_VALUE ? len : (int) Math.min(len, remaining);
            if (toRead <= 0) return -1;
            int n = delegate.read(b, off, toRead);
            if (n > 0 && remaining != Long.MAX_VALUE) {
                remaining -= n;
            }
            return n;
        }

        @Override
        public void close() throws IOException {
            if (closed) return;
            closed = true;
            try {
                delegate.close();
            } finally {
                closeQuietly(pfd);
            }
        }
    }
}
