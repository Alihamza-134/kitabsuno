package com.kitabsuno.app;

import android.content.BroadcastReceiver;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintManager;
import android.provider.DocumentsContract;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.provider.Settings;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;
import android.util.Base64;
import android.view.KeyEvent;
import android.view.View;
import android.view.Window;
import android.webkit.JavascriptInterface;
import android.webkit.ServiceWorkerClient;
import android.webkit.ServiceWorkerController;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.core.content.ContextCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    private static final String[] SUPPORTED_INCOMING_EXTS = new String[] {
        ".pdf", ".docx", ".epub", ".txt", ".jpg", ".jpeg", ".png", ".webp"
    };

    private TextToSpeech nativeTts;
    private volatile boolean ttsReady = false;
    private volatile String lastAppliedLangTag = "";
    private volatile String lastAppliedVoiceName = "";
    private volatile float lastAppliedRate = -1f;
    private volatile float lastAppliedPitch = -1f;
    private volatile boolean volumeButtonTurnEnabled = false;
    private boolean mediaReceiverRegistered = false;
    private WebView activePrintWebView = null;

    private final BroadcastReceiver mediaActionReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (intent == null) return;
            String action = intent.getStringExtra(KitabSunoPlaybackService.EXTRA_ACTION);
            if (action == null || action.isEmpty()) return;
            try {
                if (getBridge() == null) return;
                WebView webView = getBridge().getWebView();
                if (webView == null) return;
                String safeAction = JSONObject.quote(action);
                String js = "window.__kitabsunoMediaAction && window.__kitabsunoMediaAction(" + safeAction + ");";
                webView.post(() -> webView.evaluateJavascript(js, null));
            } catch (Exception ignored) {
            }
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(LibraryFolderPlugin.class);
        super.onCreate(savedInstanceState);

        Window window = getWindow();
        if (window != null) {
            WindowCompat.setDecorFitsSystemWindows(window, true);
            window.setStatusBarColor(Color.parseColor("#FAF8F2"));
            window.setNavigationBarColor(Color.parseColor("#FAF8F2"));
            WindowInsetsControllerCompat controller =
                WindowCompat.getInsetsController(window, window.getDecorView());
            if (controller != null) {
                controller.setAppearanceLightStatusBars(true);
                controller.setAppearanceLightNavigationBars(true);
            }
        }

        View content = findViewById(android.R.id.content);
        if (content != null) {
            ViewCompat.setOnApplyWindowInsetsListener(content, (v, windowInsets) -> {
                Insets bars = windowInsets.getInsets(
                    WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
                );
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return WindowInsetsCompat.CONSUMED;
            });
            ViewCompat.requestApplyInsets(content);
        }

        initNativeTts();
        attachWebViewBridges();

        ContextCompat.registerReceiver(
            this,
            mediaActionReceiver,
            new IntentFilter(KitabSunoPlaybackService.BROADCAST_MEDIA_ACTION),
            ContextCompat.RECEIVER_NOT_EXPORTED
        );
        mediaReceiverRegistered = true;

        handleIncomingIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIncomingIntent(intent);
    }

    @Override
    public void onResume() {
        super.onResume();
        try {
            if (getBridge() != null && getBridge().getWebView() != null) {
                WebView webView = getBridge().getWebView();
                webView.post(() ->
                    webView.evaluateJavascript(
                        "window.dispatchEvent(new CustomEvent('kitabsunoResume'));",
                        null
                    )
                );
            }
        } catch (Exception ignored) {
        }
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (volumeButtonTurnEnabled &&
            (keyCode == KeyEvent.KEYCODE_VOLUME_UP || keyCode == KeyEvent.KEYCODE_VOLUME_DOWN)) {
            final String dir = (keyCode == KeyEvent.KEYCODE_VOLUME_UP) ? "prev" : "next";
            try {
                if (getBridge() != null && getBridge().getWebView() != null) {
                    WebView webView = getBridge().getWebView();
                    webView.post(() ->
                        webView.evaluateJavascript(
                            "window.dispatchEvent(new CustomEvent('kitabsunoVolumeKey', { detail: '" + dir + "' }));",
                            null
                        )
                    );
                    return true;
                }
            } catch (Exception ignored) {
            }
        }
        return super.onKeyDown(keyCode, event);
    }

    private void initNativeTts() {
        try {
            nativeTts = new TextToSpeech(this, status -> {
                if (status == TextToSpeech.SUCCESS && nativeTts != null) {
                    ttsReady = true;
                    nativeTts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                        @Override
                        public void onStart(String utteranceId) {
                            dispatchTtsEvent("start", utteranceId, 0, 0, 0);
                        }

                        @Override
                        public void onRangeStart(String utteranceId, int start, int end, int frame) {
                            dispatchTtsEvent("range", utteranceId, start, end, 0);
                        }

                        @Override
                        public void onDone(String utteranceId) {
                            dispatchTtsEvent("done", utteranceId, 0, 0, 0);
                        }

                        @Override
                        @Deprecated
                        public void onError(String utteranceId) {
                            dispatchTtsEvent("error", utteranceId, 0, 0, -1);
                        }

                        @Override
                        public void onError(String utteranceId, int errorCode) {
                            dispatchTtsEvent("error", utteranceId, 0, 0, errorCode);
                        }
                    });
                } else {
                    ttsReady = false;
                }
            });
        } catch (Exception ignored) {
            ttsReady = false;
        }
    }

    private void attachWebViewBridges() {
        try {
            boolean isDebuggable = (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
            WebView.setWebContentsDebuggingEnabled(isDebuggable);
            if (getBridge() == null) return;
            WebView webView = getBridge().getWebView();
            if (webView == null) return;
            WebSettings settings = webView.getSettings();
            if (settings != null) {
                settings.setMediaPlaybackRequiresUserGesture(false);
                settings.setAllowFileAccess(false);
                settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
            }
            webView.addJavascriptInterface(new NativeTtsBridge(), "KitabSunoNativeTts");
            webView.addJavascriptInterface(new MediaBridge(), "KitabSunoMedia");
            webView.addJavascriptInterface(new FileSaverBridge(), "KitabSunoFileSaver");
            webView.addJavascriptInterface(new AppBridge(), "KitabSunoAppBridge");
            webView.addJavascriptInterface(new PrintBridge(), "KitabSunoPrint");

            getBridge().setWebViewClient(new BridgeWebViewClient(getBridge()) {
                @Override
                public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                    WebResourceResponse bookResp = BookStreamServer.maybeIntercept(MainActivity.this, request);
                    if (bookResp != null) {
                        return bookResp;
                    }
                    return super.shouldInterceptRequest(view, request);
                }
            });

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                try {
                    ServiceWorkerController.getInstance().setServiceWorkerClient(new ServiceWorkerClient() {
                        @Override
                        public WebResourceResponse shouldInterceptRequest(WebResourceRequest request) {
                            WebResourceResponse bookResp = BookStreamServer.maybeIntercept(MainActivity.this, request);
                            if (bookResp != null) {
                                return bookResp;
                            }
                            return getBridge().getLocalServer().shouldInterceptRequest(request);
                        }
                    });
                } catch (Exception ignored) {
                }
            }
        } catch (Exception ignored) {
        }
    }

    private void dispatchTtsEvent(
        String type,
        String utteranceId,
        int start,
        int end,
        int code
    ) {
        try {
            if (getBridge() == null) return;
            WebView webView = getBridge().getWebView();
            if (webView == null) return;

            JSONObject payload = new JSONObject();
            payload.put("id", utteranceId != null ? utteranceId : "");
            payload.put("type", type);
            payload.put("start", start);
            payload.put("end", end);
            payload.put("code", code);

            final String script =
                "window.dispatchEvent(new CustomEvent('kitabsunoNativeTts', { detail: " +
                payload.toString() +
                " }));";
            webView.post(() -> webView.evaluateJavascript(script, null));
        } catch (Exception ignored) {
        }
    }

    private boolean isLocaleAvailable(Locale locale) {
        if (nativeTts == null || !ttsReady || locale == null) return false;
        try {
            int res = nativeTts.isLanguageAvailable(locale);
            return res == TextToSpeech.LANG_AVAILABLE
                || res == TextToSpeech.LANG_COUNTRY_AVAILABLE
                || res == TextToSpeech.LANG_COUNTRY_VAR_AVAILABLE;
        } catch (Exception ignored) {
            return false;
        }
    }

    private Locale resolveBestLocale(String langTag) {
        String safe = langTag != null ? langTag.trim() : "en-US";
        Locale primary = Locale.forLanguageTag(safe);
        if (isLocaleAvailable(primary)) return primary;

        String lower = safe.toLowerCase(Locale.US).replace("_", "-");
        if (lower.startsWith("ur")) {
            Locale urPk = Locale.forLanguageTag("ur-PK");
            if (isLocaleAvailable(urPk)) return urPk;
            Locale urIn = Locale.forLanguageTag("ur-IN");
            if (isLocaleAvailable(urIn)) return urIn;
            Locale urBase = Locale.forLanguageTag("ur");
            if (isLocaleAvailable(urBase)) return urBase;
        } else if (lower.startsWith("ar")) {
            for (String tag : new String[] { "ar-SA", "ar-EG", "ar-AE", "ar" }) {
                Locale candidate = Locale.forLanguageTag(tag);
                if (isLocaleAvailable(candidate)) return candidate;
            }
        } else if (lower.startsWith("en")) {
            Locale enUs = Locale.US;
            if (isLocaleAvailable(enUs)) return enUs;
        }
        return primary;
    }

    private static int rankLocaleForUi(String langTag) {
        String lower = langTag != null ? langTag.toLowerCase(Locale.US).replace("_", "-") : "";
        if (lower.equals("ur-pk")) return 0;
        if (lower.startsWith("ur")) return 1;
        if (lower.equals("ar-sa")) return 2;
        if (lower.startsWith("ar")) return 3;
        if (lower.equals("en-us") || lower.equals("en-gb")) return 4;
        if (lower.startsWith("en")) return 5;
        return 6;
    }

    private boolean isSafeIncomingUri(Uri uri) {
        if (uri == null) return false;
        String scheme = uri.getScheme();
        if (!"content".equals(scheme) && !"file".equals(scheme)) {
            return false;
        }
        String path = uri.getPath();
        if (path != null) {
            String lower = path.toLowerCase(Locale.US);
            String pkg = getPackageName().toLowerCase(Locale.US);
            if (lower.contains("/data/data/" + pkg)
                || lower.contains("/data/user/") && lower.contains("/" + pkg + "/")
                || lower.endsWith(".apk")
                || lower.endsWith(".dex")
                || lower.endsWith(".so")) {
                return false;
            }
        }
        if ("file".equals(scheme) && path != null) {
            try {
                File f = new File(path).getCanonicalFile();
                File filesDir = getFilesDir().getCanonicalFile();
                File cacheDir = getCacheDir().getCanonicalFile();
                if (f.getPath().startsWith(filesDir.getPath()) || f.getPath().startsWith(cacheDir.getPath())) {
                    return false;
                }
            } catch (Exception ignored) {
                return false;
            }
        }
        return true;
    }

    private boolean isSupportedIncomingDocument(String fileName, String mimeType) {
        String lowerName = fileName != null ? fileName.toLowerCase(Locale.US) : "";
        for (String ext : SUPPORTED_INCOMING_EXTS) {
            if (lowerName.endsWith(ext)) return true;
        }
        String lowerMime = mimeType != null ? mimeType.toLowerCase(Locale.US) : "";
        return lowerMime.equals("application/pdf")
            || lowerMime.equals("application/epub+zip")
            || lowerMime.equals("application/vnd.openxmlformats-officedocument.wordprocessingml.document")
            || lowerMime.startsWith("text/")
            || lowerMime.startsWith("image/");
    }

    private void handleIncomingIntent(Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        Uri uri = null;
        if (Intent.ACTION_VIEW.equals(action)) {
            uri = intent.getData();
        } else if (Intent.ACTION_SEND.equals(action)) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                uri = intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class);
            } else {
                uri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            }
        }
        if (!isSafeIncomingUri(uri)) return;

        final Uri targetUri = uri;
        new Thread(() -> {
            try {
                ContentResolver resolver = getContentResolver();
                String fileName = resolveFileNameFromUri(resolver, targetUri);
                String mimeType = resolver.getType(targetUri);
                if (mimeType == null || mimeType.isEmpty()) {
                    mimeType = "application/octet-stream";
                }
                if (!isSupportedIncomingDocument(fileName, mimeType)) {
                    return;
                }

                boolean persisted = false;
                if ("content".equals(targetUri.getScheme())) {
                    try {
                        resolver.takePersistableUriPermission(
                            targetUri,
                            Intent.FLAG_GRANT_READ_URI_PERMISSION
                        );
                        persisted = true;
                    } catch (Exception ignored) {
                        persisted = false;
                    }
                }

                long fileSize = 0L;
                long lastModified = 0L;
                boolean canDeleteOriginal = false;
                if ("content".equals(targetUri.getScheme())) {
                    try (Cursor cursor = resolver.query(targetUri, null, null, null, null)) {
                        if (cursor != null && cursor.moveToFirst()) {
                            int sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE);
                            if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) {
                                fileSize = cursor.getLong(sizeIdx);
                            }
                            int modIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_LAST_MODIFIED);
                            if (modIdx >= 0 && !cursor.isNull(modIdx)) {
                                lastModified = cursor.getLong(modIdx);
                            }
                            int flagsIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_FLAGS);
                            if (flagsIdx >= 0 && !cursor.isNull(flagsIdx)) {
                                canDeleteOriginal =
                                    (cursor.getInt(flagsIdx) & DocumentsContract.Document.FLAG_SUPPORTS_DELETE) != 0;
                            }
                        }
                    } catch (Exception ignored) {
                    }
                } else if ("file".equals(targetUri.getScheme()) && targetUri.getPath() != null) {
                    File f = new File(targetUri.getPath());
                    if (f.isFile()) {
                        fileSize = f.length();
                        lastModified = f.lastModified();
                    }
                }

                // Verify stream can actually be opened before passing to WebView
                try (InputStream is = resolver.openInputStream(targetUri)) {
                    if (is == null) return;
                }

                JSONObject payload = new JSONObject();
                payload.put("name", fileName);
                payload.put("mimeType", mimeType);
                payload.put("size", fileSize);
                payload.put("contentUri", targetUri.toString());
                payload.put("scheme", targetUri.getScheme() != null ? targetUri.getScheme() : "content");
                payload.put("persisted", persisted);
                payload.put("lastModified", lastModified);
                payload.put("canDeleteOriginal", canDeleteOriginal);

                String js =
                    "(function(p){" +
                    "if(typeof window.__kitabsunoOpenIncomingFile==='function'){window.__kitabsunoOpenIncomingFile(p);}" +
                    "else{window.__kitabsunoPendingIncomingFiles=window.__kitabsunoPendingIncomingFiles||[];window.__kitabsunoPendingIncomingFiles.push(p);}" +
                    "})(" + payload.toString() + ");";

                if (getBridge() != null && getBridge().getWebView() != null) {
                    WebView webView = getBridge().getWebView();
                    webView.post(() -> webView.evaluateJavascript(js, null));
                }
            } catch (Exception ignored) {
            }
        }).start();
    }

    private String resolveFileNameFromUri(ContentResolver resolver, Uri uri) {
        String result = null;
        if ("content".equals(uri.getScheme())) {
            try (Cursor cursor = resolver.query(uri, null, null, null, null)) {
                if (cursor != null && cursor.moveToFirst()) {
                    int idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                    if (idx >= 0) {
                        result = cursor.getString(idx);
                    }
                }
            } catch (Exception ignored) {
            }
        }
        if (result == null || result.isEmpty()) {
            String path = uri.getPath();
            if (path != null) {
                int cut = path.lastIndexOf('/');
                if (cut != -1) {
                    result = path.substring(cut + 1);
                }
            }
        }
        return (result == null || result.isEmpty()) ? "Document" : result;
    }

    private class NativeTtsBridge {
        @JavascriptInterface
        public boolean isSupported() {
            return ttsReady && nativeTts != null;
        }

        @JavascriptInterface
        public boolean hasLanguage(String langTag) {
            Locale resolved = resolveBestLocale(langTag);
            return isLocaleAvailable(resolved);
        }

        @JavascriptInterface
        public boolean openTtsSettings() {
            try {
                Intent ttsIntent = new Intent("com.android.settings.TTS_SETTINGS");
                ttsIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(ttsIntent);
                return true;
            } catch (Exception ignored) {
                try {
                    Intent accIntent = new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS);
                    accIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(accIntent);
                    return true;
                } catch (Exception ignored2) {
                    try {
                        Intent sysIntent = new Intent(Settings.ACTION_SETTINGS);
                        sysIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(sysIntent);
                        return true;
                    } catch (Exception ignored3) {
                        return false;
                    }
                }
            }
        }

        @JavascriptInterface
        public String getStatusJson() {
            JSONObject obj = new JSONObject();
            try {
                obj.put("ready", ttsReady && nativeTts != null);
                obj.put("engine", nativeTts != null ? nativeTts.getDefaultEngine() : "");
                JSONArray langs = new JSONArray();
                String[] checks = new String[] { "ur-PK", "ar-SA", "en-US" };
                for (String tag : checks) {
                    if (isLocaleAvailable(resolveBestLocale(tag))) {
                        langs.put(tag);
                    }
                }
                obj.put("languages", langs);
            } catch (Exception ignored) {
            }
            return obj.toString();
        }

        @JavascriptInterface
        public String getVoicesJson() {
            JSONArray out = new JSONArray();
            if (!ttsReady || nativeTts == null) {
                return out.toString();
            }
            try {
                String engine = nativeTts.getDefaultEngine();
                Set<Voice> voiceSet = nativeTts.getVoices();
                if (voiceSet == null) {
                    return out.toString();
                }
                List<Voice> list = new ArrayList<>(voiceSet);
                Collections.sort(list, new Comparator<Voice>() {
                    @Override
                    public int compare(Voice a, Voice b) {
                        String tagA = a.getLocale() != null ? a.getLocale().toLanguageTag() : "";
                        String tagB = b.getLocale() != null ? b.getLocale().toLanguageTag() : "";
                        int rDiff = Integer.compare(rankLocaleForUi(tagA), rankLocaleForUi(tagB));
                        if (rDiff != 0) return rDiff;
                        int localDiff = Boolean.compare(a.isNetworkConnectionRequired(), b.isNetworkConnectionRequired());
                        if (localDiff != 0) return localDiff;
                        int qualDiff = Integer.compare(b.getQuality(), a.getQuality());
                        if (qualDiff != 0) return qualDiff;
                        return a.getName().compareToIgnoreCase(b.getName());
                    }
                });

                for (Voice v : list) {
                    if (v == null || v.getLocale() == null) continue;
                    Set<String> features = v.getFeatures();
                    if (features != null && features.contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED)) {
                        continue;
                    }
                    JSONObject item = new JSONObject();
                    item.put("name", v.getName());
                    item.put("lang", v.getLocale().toLanguageTag());
                    item.put("isLocal", !v.isNetworkConnectionRequired());
                    item.put("quality", v.getQuality());
                    item.put("engine", engine != null ? engine : "");
                    out.put(item);
                }
            } catch (Exception ignored) {
            }
            return out.toString();
        }

        @JavascriptInterface
        public boolean speak(
            String utteranceId,
            String text,
            String langTag,
            String voiceName,
            float rate,
            float pitch,
            float volume,
            int queueMode
        ) {
            if (!ttsReady || nativeTts == null || text == null || text.trim().isEmpty()) {
                return false;
            }
            try {
                float clampedRate = Math.max(0.5f, Math.min(3.0f, rate > 0 ? rate : 1.0f));
                float clampedPitch = Math.max(0.5f, Math.min(2.0f, pitch > 0 ? pitch : 1.0f));
                float clampedVolume = Math.max(0.0f, Math.min(1.0f, volume));

                boolean appliedVoice = false;
                String requestedVoice = voiceName != null ? voiceName.trim() : "";
                if (!requestedVoice.isEmpty()) {
                    if (!requestedVoice.equals(lastAppliedVoiceName)) {
                        Set<Voice> voices = nativeTts.getVoices();
                        if (voices != null) {
                            for (Voice v : voices) {
                                if (v != null && requestedVoice.equals(v.getName())) {
                                    int vRes = nativeTts.setVoice(v);
                                    if (vRes == TextToSpeech.SUCCESS) {
                                        lastAppliedVoiceName = requestedVoice;
                                        lastAppliedLangTag = v.getLocale() != null ? v.getLocale().toLanguageTag() : "";
                                        appliedVoice = true;
                                    }
                                    break;
                                }
                            }
                        }
                    } else {
                        appliedVoice = true;
                    }
                }

                if (!appliedVoice) {
                    Locale targetLocale = resolveBestLocale(langTag);
                    int avail = nativeTts.isLanguageAvailable(targetLocale);
                    if (avail == TextToSpeech.LANG_MISSING_DATA || avail == TextToSpeech.LANG_NOT_SUPPORTED) {
                        return false;
                    }
                    String targetTag = targetLocale.toLanguageTag();
                    if (!targetTag.equals(lastAppliedLangTag) || !lastAppliedVoiceName.isEmpty()) {
                        int langRes = nativeTts.setLanguage(targetLocale);
                        if (langRes == TextToSpeech.LANG_MISSING_DATA || langRes == TextToSpeech.LANG_NOT_SUPPORTED) {
                            return false;
                        }
                        lastAppliedLangTag = targetTag;
                        lastAppliedVoiceName = "";
                    }
                }

                if (Math.abs(clampedRate - lastAppliedRate) > 0.01f) {
                    nativeTts.setSpeechRate(clampedRate);
                    lastAppliedRate = clampedRate;
                }
                if (Math.abs(clampedPitch - lastAppliedPitch) > 0.01f) {
                    nativeTts.setPitch(clampedPitch);
                    lastAppliedPitch = clampedPitch;
                }

                Bundle params = new Bundle();
                params.putString(TextToSpeech.Engine.KEY_PARAM_UTTERANCE_ID, utteranceId);
                params.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, clampedVolume);

                int androidQueueMode =
                    queueMode == 0 ? TextToSpeech.QUEUE_FLUSH : TextToSpeech.QUEUE_ADD;
                int result = nativeTts.speak(text, androidQueueMode, params, utteranceId);
                return result == TextToSpeech.SUCCESS;
            } catch (Exception ignored) {
                return false;
            }
        }

        @JavascriptInterface
        public void setVolumeButtonNavigationEnabled(boolean enabled) {
            volumeButtonTurnEnabled = enabled;
        }

        @JavascriptInterface
        public void stop() {
            lastAppliedLangTag = "";
            lastAppliedVoiceName = "";
            if (nativeTts != null) {
                try {
                    nativeTts.stop();
                } catch (Exception ignored) {
                }
            }
        }
    }

    private class MediaBridge {
        @JavascriptInterface
        public void updateState(String title, String subtitle, boolean isPlaying) {
            try {
                Intent serviceIntent = new Intent(MainActivity.this, KitabSunoPlaybackService.class);
                serviceIntent.setAction(KitabSunoPlaybackService.ACTION_UPDATE);
                serviceIntent.putExtra(KitabSunoPlaybackService.EXTRA_TITLE, title != null ? title : "KitabSuno");
                serviceIntent.putExtra(KitabSunoPlaybackService.EXTRA_SUBTITLE, subtitle != null ? subtitle : "");
                serviceIntent.putExtra(KitabSunoPlaybackService.EXTRA_IS_PLAYING, isPlaying);
                if (isPlaying) {
                    ContextCompat.startForegroundService(MainActivity.this, serviceIntent);
                } else {
                    startService(serviceIntent);
                }
            } catch (Exception ignored) {
            }
        }

        @JavascriptInterface
        public void clearNotification() {
            try {
                Intent serviceIntent = new Intent(MainActivity.this, KitabSunoPlaybackService.class);
                serviceIntent.setAction(KitabSunoPlaybackService.ACTION_CLEAR);
                startService(serviceIntent);
            } catch (Exception ignored) {
            }
        }
    }

    private class FileSaverBridge {
        @JavascriptInterface
        public boolean saveBase64File(String fileName, String mimeType, String base64Data) {
            if (fileName == null || base64Data == null || base64Data.isEmpty()) {
                return false;
            }
            try {
                byte[] bytes = Base64.decode(base64Data, Base64.DEFAULT);
                String safeMime = (mimeType == null || mimeType.isEmpty())
                    ? "application/octet-stream"
                    : mimeType;

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Downloads.DISPLAY_NAME, fileName);
                    values.put(MediaStore.Downloads.MIME_TYPE, safeMime);
                    values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                    ContentResolver resolver = getContentResolver();
                    Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                    if (uri == null) return false;
                    try (OutputStream os = resolver.openOutputStream(uri)) {
                        if (os == null) return false;
                        os.write(bytes);
                        os.flush();
                    }
                    return true;
                } else {
                    File dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
                    if (!dir.exists()) {
                        dir.mkdirs();
                    }
                    File target = new File(dir, fileName);
                    try (FileOutputStream fos = new FileOutputStream(target)) {
                        fos.write(bytes);
                        fos.flush();
                    }
                    return true;
                }
            } catch (Exception ignored) {
                return false;
            }
        }
    }

    private class AppBridge {
        @JavascriptInterface
        public String getAppInfoJson() {
            JSONObject obj = new JSONObject();
            try {
                PackageManager pm = getPackageManager();
                String pkg = getPackageName();
                PackageInfo info = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                    ? pm.getPackageInfo(pkg, PackageManager.PackageInfoFlags.of(0))
                    : pm.getPackageInfo(pkg, 0);
                long versionCode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                    ? info.getLongVersionCode()
                    : info.versionCode;
                obj.put("packageName", pkg);
                obj.put("versionName", info.versionName != null ? info.versionName : "");
                obj.put("versionCode", versionCode);
            } catch (Exception ignored) {
            }
            return obj.toString();
        }

        @JavascriptInterface
        public boolean minimizeApp() {
            try {
                runOnUiThread(() -> moveTaskToBack(true));
                return true;
            } catch (Exception ignored) {
                return false;
            }
        }
    }

    private class PrintBridge {
        @JavascriptInterface
        public boolean isSupported() {
            return true;
        }

        @JavascriptInterface
        public boolean printHtml(String jobName, String htmlContent) {
            if (htmlContent == null || htmlContent.trim().isEmpty()) {
                return false;
            }
            final String safeJobName = (jobName == null || jobName.trim().isEmpty())
                ? "KitabSuno-Document"
                : jobName.replaceAll("[\\\\/:*?\"<>|]+", "_").trim();
            try {
                runOnUiThread(() -> {
                    try {
                        if (activePrintWebView != null) {
                            try {
                                activePrintWebView.destroy();
                            } catch (Exception ignored) {
                            }
                            activePrintWebView = null;
                        }
                        final WebView printWebView = new WebView(MainActivity.this);
                        activePrintWebView = printWebView;
                        WebSettings ps = printWebView.getSettings();
                        ps.setJavaScriptEnabled(false);
                        ps.setAllowFileAccess(false);
                        ps.setAllowContentAccess(false);
                        ps.setLoadWithOverviewMode(true);
                        ps.setUseWideViewPort(true);
                        ps.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);

                        final String localBase = (getBridge() != null && getBridge().getLocalUrl() != null)
                            ? getBridge().getLocalUrl() + "/"
                            : "https://localhost/";

                        printWebView.setWebViewClient(new WebViewClient() {
                            private boolean printed = false;

                            @Override
                            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                                try {
                                    if (getBridge() != null && getBridge().getLocalServer() != null) {
                                        return getBridge().getLocalServer().shouldInterceptRequest(request);
                                    }
                                } catch (Exception ignored) {
                                }
                                return super.shouldInterceptRequest(view, request);
                            }

                            @Override
                            public void onPageFinished(WebView view, String url) {
                                if (printed) return;
                                printed = true;
                                view.postDelayed(() -> {
                                    try {
                                        PrintManager pm = (PrintManager) getSystemService(Context.PRINT_SERVICE);
                                        if (pm == null) return;
                                        PrintDocumentAdapter adapter = view.createPrintDocumentAdapter(safeJobName);
                                        PrintAttributes attrs = new PrintAttributes.Builder()
                                            .setMediaSize(PrintAttributes.MediaSize.ISO_A4)
                                            .setColorMode(PrintAttributes.COLOR_MODE_COLOR)
                                            .setMinMargins(PrintAttributes.Margins.NO_MARGINS)
                                            .build();
                                        pm.print(safeJobName, adapter, attrs);
                                    } catch (Exception ignored) {
                                    }
                                }, 350);
                            }
                        });

                        printWebView.loadDataWithBaseURL(
                            localBase,
                            htmlContent,
                            "text/html",
                            "UTF-8",
                            null
                        );
                    } catch (Exception ignored) {
                    }
                });
                return true;
            } catch (Exception ignored) {
                return false;
            }
        }
    }

    @Override
    public void onDestroy() {
        if (mediaReceiverRegistered) {
            try {
                unregisterReceiver(mediaActionReceiver);
            } catch (Exception ignored) {
            }
            mediaReceiverRegistered = false;
        }
        if (nativeTts != null) {
            try {
                nativeTts.stop();
                nativeTts.shutdown();
            } catch (Exception ignored) {
            }
            nativeTts = null;
        }
        if (activePrintWebView != null) {
            try {
                activePrintWebView.destroy();
            } catch (Exception ignored) {
            }
            activePrintWebView = null;
        }
        ttsReady = false;
        super.onDestroy();
    }
}
