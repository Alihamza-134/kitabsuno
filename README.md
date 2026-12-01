# KitabSuno — 100% Offline Multilingual Book Reader

**KitabSuno** (`com.kitabsuno.app`) is a **100% offline, zero-cloud, open-source** Android & web book reader built for **Urdu (Nastaliq & Naskh), Arabic, English, and mixed-script books**. It parses PDF, EPUB, DOCX, TXT, and camera/gallery images directly on your phone and reads them aloud using your phone's built-in Android `TextToSpeech` engine.

- **Zero Paid Services & Zero Accounts:** No backend server, no API keys, no logins, no tracking, no analytics, no ads.
- **Strict Offline Android APK:** `android.permission.INTERNET` is completely removed from `AndroidManifest.xml`. Every font (`Noto Nastaliq Urdu`, `Noto Naskh Arabic`, `Outfit`, `Lora`, `JetBrains Mono`), PDF worker/cmaps, Tesseract OCR WASM, and `urd`/`ara`/`eng` fast traineddata files are bundled locally inside the app.

## Features

- **Local File & Share Support:** PDF (`pdfjs-dist` with password-protected & corrupt file handling), DOCX (`mammoth`), EPUB (`jszip`), TXT, and JPG/PNG/WebP images with interactive crop & 90° rotation (`ImageCropModal`). Supports Android **Open With / Share To KitabSuno** from WhatsApp, Files, and Gallery.
- **Intelligent On-Device OCR:** Attempts the PDF text layer first and falls back per-page to offline Tesseract.js OCR (`urd+eng` / `ara+eng` / `eng`) only when needed. Queues background OCR with **Cancel**, **Pause/Resume**, **2–3 page prefetching**, **Auto / Urdu / Arabic / English language override**, and permanent **IndexedDB OCR caching**.
- **Native Android Text-to-Speech:**
  - Lists installed voices grouped by language with **Urdu (`ur-PK`) prioritized first**.
  - Includes a bilingual **Urdu Voice Install Guide** that opens Android TTS Settings and auto-rechecks when you return.
  - Gapless sentence queueing (`QUEUE_FLUSH` / `QUEUE_ADD`), **0.5x–3.0x** speed, **pitch**, **volume**, optional diacritic stripping, mixed-script voice switching, and local **Pronunciation Dictionary**.
  - Genuine sentence & word highlighting synchronized strictly to real OS events (`onRangeStart` / `onboundary`) without fake timers.
- **Background Playback & Lock-Screen Controls:** `KitabSunoPlaybackService` (`mediaPlayback`) provides notification & lock-screen controls (`Play/Pause/Next/Previous/Stop`), headphone unplug handling, audio focus duck/pause, and CPU wake lock strictly during active playback.
- **Library, Themes & Backups:** Light / Dark / Sepia themes, **EN / اردو** RTL-aware UI toggle, sort controls, page notes/bookmarks/color highlights, sleep timer (`15/30/60m`, `End of Page`, `End of Chapter`), and `.zip` library export/import backups.

## Open-Source Dependencies & Licenses

| Dependency / Asset | Version | License |
| --- | --- | --- |
| `react` / `react-dom` | `^19.0.1` | MIT |
| `@capacitor/core` / `@capacitor/android` | `^8.6.2` | MIT |
| `pdfjs-dist` | `^6.5.438` | Apache-2.0 |
| `tesseract.js` + `urd`/`ara`/`eng` fast traineddata | `^7.0.0` | Apache-2.0 |
| `mammoth` | `^1.13.0` | BSD-2-Clause |
| `jszip` | `^3.10.2` | MIT / GPLv3 dual (MIT elected) |
| `lucide-react` | `^0.546.0` | ISC |
| `motion` | `^12.23.24` | MIT |
| `vite` / `tailwindcss` / `vite-plugin-pwa` | `8.3.0` / `4.3.3` / `2.0.0` | MIT |
| `androidx.media:media` | `1.7.0` | Apache-2.0 |
| Fonts (`Noto Nastaliq Urdu`, `Noto Naskh Arabic`, `Outfit`, `Lora`, `JetBrains Mono`) | Bundled TTF | SIL OFL-1.1 |

## Local Development & Android Build

```bash
npm install
npm run lint
npm run build
npx cap sync android
```

### Generating an Android Release Keystore & GitHub Secrets

Generate a release signing keystore locally using Java `keytool`:

```bash
keytool -genkeypair -v -keystore kitabsuno-release.jks -keyalg RSA -keysize 2048 -validity 10000 -alias kitabsuno
base64 -w 0 kitabsuno-release.jks
```

Add these 4 repository secrets in **GitHub → Settings → Secrets and variables → Actions** for `.github/workflows/build-apk.yml` to produce signed release `.apk` & `.aab` builds:

- `ANDROID_KEYSTORE_BASE64`: Base64 string of `kitabsuno-release.jks`
- `ANDROID_KEYSTORE_PASSWORD`: Keystore password
- `ANDROID_KEY_ALIAS`: `kitabsuno`
- `ANDROID_KEY_PASSWORD`: Key password (usually same as keystore password)

## Installing Urdu Offline Voice on Android

1. Open **Settings → Accessibility → Text-to-speech output** (or tap **Install Urdu Voice** inside KitabSuno).
2. Ensure **Speech Recognition and Synthesis from Google** is selected as the preferred engine.
3. Open engine Settings (gear icon) → **Install voice data** → **Urdu (Pakistan)** and download the offline voice pack.
4. Return to KitabSuno — the Urdu voice will be detected automatically.

## Known On-Device Nastaliq Limitations

- **Scanned Urdu Nastaliq OCR Accuracy:** Tesseract LSTM (`urd.traineddata` fast) was trained primarily on printed Urdu fonts rather than multi-level calligraphic Nastaliq ligatures; crisp 300 DPI Naskh or modern book typography extracts accurately, whereas ornate overlapping Nastaliq scans may have word-level typos (editable directly per page and saved permanently in IndexedDB).
- **Android Word-Level Highlighting (`onRangeStart`):** Some OEM Android TTS engines do not emit `onRangeStart` word offsets for `ur-PK` voices; when unsupported by the OS engine, KitabSuno cleanly highlights the active sentence (`#E5F463`) rather than guessing word offsets with synthetic timers.

## License

Created by **Ali Hamza**. Licensed under **Apache-2.0**.
