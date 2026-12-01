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
| `zustand` | `^5.1.0` | MIT |
| `pdfjs-dist` | `^6.5.438` | Apache-2.0 |
| `tesseract.js` + `urd`/`ara`/`eng` fast traineddata | `^7.0.0` | Apache-2.0 |
| `mammoth` | `^1.13.0` | BSD-2-Clause |
| `jszip` | `^3.10.2` | MIT / GPLv3 dual (MIT elected) |
| `lucide-react` | `^0.546.0` | ISC |
| `@fontsource/inter` | `^5.3.0` | SIL OFL-1.1 |
| `motion` | `^12.23.24` | MIT |
| `vite` / `tailwindcss` / `vite-plugin-pwa` | `8.3.0` / `4.3.3` / `2.0.0` | MIT |
| `androidx.media:media` | `1.7.0` | Apache-2.0 |
| Fonts (`Noto Nastaliq Urdu`, `Noto Naskh Arabic`, `Outfit`, `Lora`, `JetBrains Mono`) | Bundled TTF | SIL OFL-1.1 |

## Architecture & 12-Screen Wireframes (Mobile 360–430px Portrait & RTL-Ready)

KitabSuno uses a mobile-first, single-hand thumb-zone layout with logical CSS (`margin-inline`, `padding-inline`, `start`/`end`) and `.rtl-flip` directional icons. Tablet/Desktop (`>= 900px`) expands automatically to a 2-pane library + workspace split.

```text
[1. Splash & 3-Step Onboarding]       [2. Library / Home]
+-----------------------------+       +-----------------------------+
| [Skip]         [EN / اردو]  |       | KitabSuno   [Search] [View] |
|                             |       | +-------------------------+ |
|       ( BrandMark )         |       | | [Cover] Continue Card   | |
|   Listen offline & free     |       | | Urdu · PDF · 45%  [Play]| |
|   Urdu Nastaliq / Arabic    |       | +-------------------------+ |
|   Voice Readiness Check     |       | [All][Reading][Finished]... |
|   - Urdu: Ready / Guide     |       | +----------+ +----------+   |
|   - Arabic / English        |       | |  Cover   | |  Cover   |   |
| ● ○ ○        [ Next -> ]    |       | |  Title   | |  Title   |   |
+-----------------------------+       | +----------+ +----------+   |
                                      | [MiniPlayer (if active)   ] |
                                      | [Lib] [+ Add] [Play] [Set]  |
                                      +-----------------------------+

[3. Add Book Bottom Sheet]            [4. Import Preview]
+-----------------------------+       +-----------------------------+
|            ===              |       | <- Import Preview           |
| Add a Book            [X]   |       | [Cover] PDF · 4.2MB · 240p  |
| [ Choose File (PDF/DOCX) ]  |       | Title: [__________________] |
| [ Scan with Camera       ]  |       | Author: [_________________] |
| [ Import from Gallery    ]  |       | [x] Run OCR automatically   |
| [ Paste Text             ]  |       | Lang: [Auto][Ur][Ar][En]    |
+-----------------------------+       | Sample: "...extracted..."   |
                                      | [Add to Library ->]         |
                                      +-----------------------------+

[5. Reader Screen]                    [6. Expanded Player Sheet]
+-----------------------------+       +-----------------------------+
| <- Title (p.12/240) [T][Bm] |       |            ===              |
|                             |       | Audio Controls          [X] |
|   (Clean Reflowable Text    |       | Sentence: ===●======= 4/12  |
|    OR Original PDF Page     |       | [<p] [|<] [ Play ] [>|] [p>]|
|    w/ Gold Active Sentence) |       | Speed: 0.75 1.0 1.25 1.5 2x |
|                             |       | Pitch & Volume Sliders      |
| ----o------ Page 12/240     |       | Voice: [ur-PK Google v]     |
| [1.0x | < Play > | ^ More]  |       | Sleep: [Off][15m][30m][EndP]|
+-----------------------------+       +-----------------------------+

[7. Now Playing Full Screen]          [8. Search Screen]
+-----------------------------+       +-----------------------------+
| Playing    [Go to Reader]   |       | <- [ Search text/titles... ]|
|         +---------+         |       | [This Book] [Library]       |
|         |  Cover  |         |       | +-------------------------+ |
|         +---------+         |       | | Book Title · p. 14      | |
|   Title · Chapter · p.12    |       | | "...<mark>word</mark>..."| |
|   Prev line (muted)         |       | |          [Open] [Play]  | |
|  [ Current Sentence ]       |       | +-------------------------+ |
|   Next line (muted)         |       +-----------------------------+
|   =====●=====  4 / 12       |
|  [<p] [|<] [ Play ] [>|][p>]|
|  [Speed: 1.0x] [Sleep: Off] |
+-----------------------------+

[9. Bookmarks/Notes/Highlights]       [10. Voices & Pronunciation]
+-----------------------------+       +-----------------------------+
| <- Annotations   [Export]   |       | <- Voices & Dictionary      |
| [Bookmarks][Notes][Highlgt] |       | Installed Voices:           |
| Book Title                  |       | [✓] ur-PK      [Preview]    |
| +-------------------------+ |       | [ ] ar-SA      [Preview]    |
| | p. 12 · Dec 1      [Del]| |       | [Install more voices ->]    |
| | Excerpt text snippet... | |       | Pronunciation Dictionary:   |
| +-------------------------+ |       | [Word] -> [Spoken]   [Test] |
+-----------------------------+       +-----------------------------+

[11. OCR Manager]                     [12. Settings]
+-----------------------------+       +-----------------------------+
| <- OCR Manager              |       | Settings                    |
| Quality: [Fast][Bal][Acc]   |       | Appearance: Lang, Theme,    |
| Lang: [Auto][Ur][Ar][En]    |       |   Urdu Font, Scale (200%)   |
| Scanned Book A (45/240)     |       | Reading & Playback: Speed,  |
| [====----------] 19%        |       |   Highlight Color, Vol Keys |
| [OCR All Now] [Pause] [Clr] |       | Links: Voices / OCR / Notes |
+-----------------------------+       | Storage & ZIP Backup/Restore|
                                      | Help FAQ & OSS Licenses     |
                                      +-----------------------------+
```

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
- **Android Word-Level Highlighting (`onRangeStart`):** Some OEM Android TTS engines do not emit `onRangeStart` word offsets for `ur-PK` voices; when unsupported by the OS engine, KitabSuno cleanly highlights the active sentence rather than guessing word offsets with synthetic timers.

## Verification & QA Test Checklist

- [ ] **RTL & LTR Parity (`ur` / `en`)**: Switch App Language between `اردو (RTL)` and `English (LTR)` in Settings; confirm `html[dir]`, `.rtl-flip` back/next icons, margins, and book reading directions flip seamlessly without horizontal overflow.
- [ ] **All 5 Theme Modes**: Test `Follow System`, `Light`, `Dark`, `Sepia`, and `AMOLED Black` across Library cards, Reader Text Mode, Original PDF frame, and Bottom Sheets; confirm AA contrast.
- [ ] **Font Scaling up to 200% & Nastaliq Line Height**: Slide Font Size up to `200%` in Settings and verify Nastaliq reading text keeps `line-height >= 2.0`, zero clipped lines, and bottom controls remain reachable.
- [ ] **Compact 360px Phone & Tablet Split Pane**: Verify zero overlapping buttons, >= 48px touch targets on 360px width, and automatic 2-pane library sidebar on `>= 900px` screens.
- [ ] **Screen Rotation & Keep Awake**: Rotate between portrait and landscape inside Reader Screen; verify `OriginalPageViewer` re-fits canvas width smoothly without black-canvas flashes.
- [ ] **100% Offline Verification**: Confirm `dist/` contains zero `/api/` routes and zero external Google Fonts/CDN URLs, and that PDF, DOCX, EPUB, TXT, Image Crop + OCR, TTS Playback, Search, Bookmarks/Notes/Highlights, and `.zip` Backup/Restore work offline.

## License

Created by **Ali Hamza**. Licensed under **Apache-2.0**.
