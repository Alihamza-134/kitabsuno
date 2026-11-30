package com.kitabsuno.app;

import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.view.View;
import android.view.Window;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import java.util.Locale;
import org.json.JSONArray;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    private TextToSpeech nativeTts;
    private volatile boolean ttsReady = false;
    private volatile String lastAppliedLangTag = "";
    private volatile float lastAppliedRate = -1f;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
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
        attachWebViewTtsBridge();
    }

    private void initNativeTts() {
        try {
            nativeTts = new TextToSpeech(this, status -> {
                if (status == TextToSpeech.SUCCESS && nativeTts != null) {
                    ttsReady = true;
                    nativeTts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                        @Override
                        public void onStart(String utteranceId) {
                            dispatchTtsEvent("start", utteranceId, 0, 0, "");
                        }

                        @Override
                        public void onRangeStart(String utteranceId, int start, int end, int frame) {
                            dispatchTtsEvent("range", utteranceId, start, end, "");
                        }

                        @Override
                        public void onDone(String utteranceId) {
                            dispatchTtsEvent("done", utteranceId, 0, 0, "");
                        }

                        @Override
                        @Deprecated
                        public void onError(String utteranceId) {
                            dispatchTtsEvent("error", utteranceId, 0, 0, "TTS_ERROR");
                        }

                        @Override
                        public void onError(String utteranceId, int errorCode) {
                            dispatchTtsEvent("error", utteranceId, 0, 0, "TTS_ERROR_" + errorCode);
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

    private void attachWebViewTtsBridge() {
        try {
            if (getBridge() == null) return;
            WebView webView = getBridge().getWebView();
            if (webView == null) return;
            WebSettings settings = webView.getSettings();
            if (settings != null) {
                settings.setMediaPlaybackRequiresUserGesture(false);
            }
            webView.addJavascriptInterface(new NativeTtsBridge(), "KitabSunoNativeTts");
        } catch (Exception ignored) {
        }
    }

    private void dispatchTtsEvent(
        String type,
        String utteranceId,
        int start,
        int end,
        String message
    ) {
        try {
            if (getBridge() == null) return;
            WebView webView = getBridge().getWebView();
            if (webView == null) return;

            JSONObject payload = new JSONObject();
            payload.put("type", type);
            payload.put("utteranceId", utteranceId != null ? utteranceId : "");
            payload.put("start", start);
            payload.put("end", end);
            payload.put("message", message != null ? message : "");

            final String script =
                "window.__kitabsunoNativeTtsEvent && window.__kitabsunoNativeTtsEvent(" +
                payload.toString() +
                ");";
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

        if (safe.toLowerCase(Locale.US).startsWith("ur")) {
            Locale urPk = Locale.forLanguageTag("ur-PK");
            if (isLocaleAvailable(urPk)) return urPk;
            Locale urIn = Locale.forLanguageTag("ur-IN");
            if (isLocaleAvailable(urIn)) return urIn;
            Locale urBase = Locale.forLanguageTag("ur");
            if (isLocaleAvailable(urBase)) return urBase;
        } else if (safe.toLowerCase(Locale.US).startsWith("ar")) {
            Locale arSa = Locale.forLanguageTag("ar-SA");
            if (isLocaleAvailable(arSa)) return arSa;
            Locale arBase = Locale.forLanguageTag("ar");
            if (isLocaleAvailable(arBase)) return arBase;
        } else if (safe.toLowerCase(Locale.US).startsWith("en")) {
            Locale enUs = Locale.US;
            if (isLocaleAvailable(enUs)) return enUs;
        }
        return primary;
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
        public boolean speak(String utteranceId, String text, String langTag, float rate) {
            if (!ttsReady || nativeTts == null || text == null || text.trim().isEmpty()) {
                return false;
            }
            try {
                float clampedRate = Math.max(0.5f, Math.min(2.5f, rate > 0 ? rate : 1.0f));
                Locale targetLocale = resolveBestLocale(langTag);
                String targetTag = targetLocale.toLanguageTag();
                if (!targetTag.equals(lastAppliedLangTag)) {
                    nativeTts.setLanguage(targetLocale);
                    lastAppliedLangTag = targetTag;
                }
                if (Math.abs(clampedRate - lastAppliedRate) > 0.01f) {
                    nativeTts.setSpeechRate(clampedRate);
                    lastAppliedRate = clampedRate;
                }

                Bundle params = new Bundle();
                params.putString(TextToSpeech.Engine.KEY_PARAM_UTTERANCE_ID, utteranceId);
                int result;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                    result = nativeTts.speak(text, TextToSpeech.QUEUE_FLUSH, params, utteranceId);
                } else {
                    result = TextToSpeech.ERROR;
                }
                return result == TextToSpeech.SUCCESS;
            } catch (Exception ignored) {
                return false;
            }
        }

        @JavascriptInterface
        public void stop() {
            lastAppliedLangTag = "";
            if (nativeTts != null) {
                try {
                    nativeTts.stop();
                } catch (Exception ignored) {
                }
            }
        }
    }

    @Override
    public void onDestroy() {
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
