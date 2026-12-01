package com.kitabsuno.app;

import android.content.BroadcastReceiver;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.database.Cursor;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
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
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.core.content.ContextCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import java.io.ByteArrayOutputStream;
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
    private static final int MAX_INCOMING_FILE_BYTES = 64 * 1024 * 1024;

    private TextToSpeech nativeTts;
    private volatile boolean ttsReady = false;
    private volatile String lastAppliedLangTag = "";
    private volatile String lastAppliedVoiceName = "";
    private volatile float lastAppliedRate = -1f;
    private volatile float lastAppliedPitch = -1f;
    private volatile boolean volumeButtonTurnEnabled = false;
    private boolean mediaReceiverRegistered = false;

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
            if (getBridge() == null) return;
            WebView webView = getBridge().getWebView();
            if (webView == null) return;
            WebSettings settings = webView.getSettings();
            if (settings != null) {
                settings.setMediaPlaybackRequiresUserGesture(false);
            }
            webView.addJavascriptInterface(new NativeTtsBridge(), "KitabSunoNativeTts");
            webView.addJavascriptInterface(new MediaBridge(), "KitabSunoMedia");
            webView.addJavascriptInterface(new FileSaverBridge(), "KitabSunoFileSaver");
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

        String lower = safe.toLowerCase(Locale.US);
        if (lower.startsWith("ur")) {
            Locale urPk = Locale.forLanguageTag("ur-PK");
            if (isLocaleAvailable(urPk)) return urPk;
            Locale urIn = Locale.forLanguageTag("ur-IN");
            if (isLocaleAvailable(urIn)) return urIn;
            Locale urBase = Locale.forLanguageTag("ur");
            if (isLocaleAvailable(urBase)) return urBase;
        } else if (lower.startsWith("ar")) {
            Locale arSa = Locale.forLanguageTag("ar-SA");
            if (isLocaleAvailable(arSa)) return arSa;
            Locale arBase = Locale.forLanguageTag("ar");
            if (isLocaleAvailable(arBase)) return arBase;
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
        if (uri == null) return;

        final Uri targetUri = uri;
        new Thread(() -> {
            try {
                ContentResolver resolver = getContentResolver();
                String fileName = resolveFileNameFromUri(resolver, targetUri);
                String mimeType = resolver.getType(targetUri);
                if (mimeType == null || mimeType.isEmpty()) {
                    mimeType = "application/octet-stream";
                }

                boolean tooLargeForBase64 = false;
                byte[] bytes = null;
                try (InputStream is = resolver.openInputStream(targetUri)) {
                    if (is == null) return;
                    ByteArrayOutputStream baos = new ByteArrayOutputStream();
                    byte[] buf = new byte[16384];
                    int total = 0;
                    int read;
                    while ((read = is.read(buf)) != -1) {
                        total += read;
                        if (total > MAX_INCOMING_FILE_BYTES) {
                            tooLargeForBase64 = true;
                            break;
                        }
                        baos.write(buf, 0, read);
                    }
                    if (!tooLargeForBase64) {
                        bytes = baos.toByteArray();
                    }
                }

                JSONObject payload = new JSONObject();
                payload.put("name", fileName);
                payload.put("mimeType", mimeType);
                if (tooLargeForBase64) {
                    payload.put("contentUri", targetUri.toString());
                } else {
                    String b64 = Base64.encodeToString(bytes != null ? bytes : new byte[0], Base64.NO_WRAP);
                    payload.put("base64", b64);
                }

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
                                    nativeTts.setVoice(v);
                                    lastAppliedVoiceName = requestedVoice;
                                    lastAppliedLangTag = v.getLocale() != null ? v.getLocale().toLanguageTag() : "";
                                    appliedVoice = true;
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
                    String targetTag = targetLocale.toLanguageTag();
                    if (!targetTag.equals(lastAppliedLangTag) || !lastAppliedVoiceName.isEmpty()) {
                        nativeTts.setLanguage(targetLocale);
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
        ttsReady = false;
        super.onDestroy();
    }
}
