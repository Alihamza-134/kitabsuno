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

### Update Without Uninstall: Release & Debug Keystore Setup

All GitHub Actions APK builds (`debug` and `release`) sign with the **exact same keystore** and keep a constant `applicationId` (`com.kitabsuno.app`) alongside a monotonically increasing `versionCode` (automatically computed from `GITHUB_RUN_NUMBER + 10` or `version_code_offset` in `.github/workflows/build-apk.yml`). Installing a newer APK over an older build preserves all app data without uninstalling.

Generate your signing keystore **once** locally using Java `keytool` and keep it backed up safely:

```bash
keytool -genkeypair -v -keystore kitabsuno-release.jks -keyalg RSA -keysize 2048 -validity 10000 -alias kitabsuno
base64 -w 0 kitabsuno-release.jks
```

Add these 4 repository secrets in **GitHub → Settings → Secrets and variables → Actions**:

- `ANDROID_KEYSTORE_BASE64`: Single-line Base64 output of `kitabsuno-release.jks`
- `ANDROID_KEYSTORE_PASSWORD`: Keystore password you entered in `keytool`
- `ANDROID_KEY_ALIAS`: `kitabsuno` (or the alias you passed to `-alias`)
- `ANDROID_KEY_PASSWORD`: Key password (same as keystore password if unchanged)

> **Note:** Android refuses to update an APK in place if the signing certificate changes. Once your repository secrets are set, every CI APK (both debug and release) shares that single certificate so upgrades always install smoothly over older versions.

## Android Permissions & Privacy Guarantee

KitabSuno declares **zero tracking, zero analytics, zero ads, and zero network permissions**:

| Permission | Purpose |
| --- | --- |
| *(None)* `INTERNET` | **Not declared.** Impossible to transmit data off-device. |
| *(None)* `MANAGE_EXTERNAL_STORAGE` | **Not declared.** Uses standard scoped `Android/media` + Android SAF picker. |
| `CAMERA` (optional) | Scan book pages directly with the device camera. |
| `FOREGROUND_SERVICE` + `FOREGROUND_SERVICE_MEDIA_PLAYBACK` | Keep offline TTS read-aloud running with lock-screen media controls. |
| `WAKE_LOCK` + `MODIFY_AUDIO_SETTINGS` | Prevent CPU sleep strictly during active playback and handle audio focus. |
| `POST_NOTIFICATIONS` | Show interactive Play/Pause/Next/Prev/Stop lock-screen notification on Android 13+. |

### Verify APK Integrity & Signing Fingerprint

Every GitHub Actions build publishes `SHA256SUMS.txt` and `SIGNING_FINGERPRINT.txt`. Verify any downloaded APK before installing:

```bash
sha256sum -c SHA256SUMS.txt
keytool -printcert -jarfile KitabSuno-*-release.apk
# or with Android SDK build-tools:
apksigner verify --print-certs KitabSuno-*-release.apk
```

## WhatsApp-Style Persistent Storage & In-Place Reading (No Picker Required)

KitabSuno **never** asks the user to choose a folder at install or first launch. Instead, on Android it automatically initializes two clean tiers:

1. **Persistent Library Root** (`/storage/emulated/0/Android/media/com.kitabsuno.app/KitabSuno/` via `Context.getExternalMediaDirs()`):
   - Preserved by Android across app uninstall & reinstall without requiring permissions.
   - Automatically detected on reinstall (`Restoring your library...` progress screen) without prompting the user.
```text
KitabSuno/
  library.json                   # Atomic index (schemaVersion, books, settings, linkedFolders)
  books/<bookId>/meta.json       # Book metadata, sourceUri, fingerprint, cover path
  books/<bookId>/ocr.jsonl       # Compact append-only JSONL OCR text per page + diagnostics
  books/<bookId>/state.json      # Reading progress, bookmarks, notes, highlights
  covers/<bookId>.jpg            # Cached cover thumbnail
```
2. **Managed Cache Tier** (`getExternalCacheDir()/KitabSunoCache/`):
   - Stores temporary rendered page bitmaps & imported/shared copies within the configurable `cacheMaxMb` limit (LRU eviction + one-tap **Clear cache** in **Settings → Storage**).
3. **In-Place Reading & Folder Linking (SAF)**:
   - Books opened via **Choose file** or **Add folder** remain in place via persisted Storage Access Framework (`content://`) URIs and byte-range PDF streaming (`openPdfFromExternalUri`), avoiding duplicate large PDF copies.
   - External files opened via **"Open with / Share to KitabSuno"** read in place by default (`keepSharedIntentCopy` is OFF by default).
   - If a user moves or renames an external file, KitabSuno detects it by fingerprint and displays **"Linked file missing — tap to relink"**.
   - **Non-Destructive Delete Default:** Removing a book deletes only KitabSuno's library metadata/cache by default (`appOnly`). Original device files are never deleted unless the source supports SAF deletion AND the user explicitly checks **"Also delete the original file from device storage"**.

## Installing Urdu Offline Voice on Android

1. Open **Settings → Accessibility → Text-to-speech output** (or tap **Install Urdu Voice** inside KitabSuno).
2. Ensure **Speech Recognition and Synthesis from Google** is selected as the preferred engine.
3. Open engine Settings (gear icon) → **Install voice data** → **Urdu (Pakistan)** and download the offline voice pack.
4. Return to KitabSuno — the Urdu voice will be detected automatically.

## Urdu + Arabic OCR Quality, Diagnostics & Offline PC Training

- **Offline Tesseract Bundle (`gzip: false`):** Bundles uncompressed `urd.traineddata`, `ara.traineddata`, and `eng.traineddata` with `OEM.LSTM_ONLY` and zero external CDN requests.
- **Watermark Masking & Strict RTL Routing:** Top/bottom scanner banners are pixel-masked before OCR, Urdu Nastaliq characters (`ٹ ڈ ڑ ں ہ ے گ چ پ ژ ک ی`) strictly lock routing to `urd+eng` (never `ara`), and Arabic Naskh / diacritics route to `ara+eng`.
- **Quality Gate & Recovery:** Garbled/corrupted OCR outputs are marked `"low_quality"` with an explicit recovery banner (**Retry with other engine**, **Set language**, **Crop and retry**, **Edit text manually**) instead of letting TTS read gibberish aloud.
- **On-Device Self-Test & Dictionary Learning:** **OCR Manager** includes **OCR Diagnostics** and an interactive **On-Device OCR Self-Test** computing live CER/WER on synthetic Urdu/Arabic/English/watermarked canvases. User edits save repeatable word corrections (exportable/importable as JSON in **Voices & Dictionary**) and anonymized training pairs.
- **Offline PC / Colab Training Pipeline (`/training/`):** Users who wish to fine-tune `urd.traineddata` / `ara.traineddata` or benchmark CER/WER can run `training/build_dataset.py`, `training/train_tesstrain.sh`, and `training/eval_cer_wer.py` completely offline on PC/Colab (weights are never trained on-device).

## Verification & Android 10–14+ QA Matrix

- [ ] **Zero-Picker Launch & Reinstall Restore (Android 10 / 11 / 12 / 13 / 14+)**: Install APK, verify no folder picker appears, import books + notes + edits, uninstall, reinstall, and verify `"Restoring your library..."` restores books, `ocr.jsonl`, and `state.json` automatically.
- [ ] **In-Place File, Folder Linking & Relinking**: Use **Add folder** and **Choose file**, verify zero duplicate copies in cache, rename/move a linked file on device, confirm **"Linked file missing — tap to relink"** and **Relink all** restore access seamlessly.
- [ ] **Non-Destructive Delete**: Delete a linked book and verify the default action removes only KitabSuno's entry/cache while keeping the original file intact on storage.
- [ ] **Watermark Masking, Script Routing & Quality Gate**: Run OCR on watermarked Urdu Nastaliq, Arabic Naskh, and clean English scans; verify watermark headers are masked, Urdu is not misrouted to `ara`, garbled results raise the `"low_quality"` warning banner, and TTS refuses garbled auto-read.
- [ ] **Release R8 / ProGuard Build & Signature Check**: Run GitHub Actions `Build Android APK & AAB`, verify `minifyEnabled true` + `shrinkResources true` release APK installs, JS bridges (`KitabSunoNativeTts`, `KitabSunoMedia`, `KitabSunoFileSaver`, `LibraryFolder`) all respond, and `SHA256SUMS.txt` / `SIGNING_FINGERPRINT.txt` match.
- [ ] **RTL & LTR Parity (`ur` / `en`) + 5 Themes + 200% Font Scale**: Verify `html[dir]`, `.rtl-flip`, `Light`/`Dark`/`Sepia`/`AMOLED`/`System` themes, and Nastaliq `line-height >= 2.0` at 200% scaling.

## License

Created by **Ali Hamza**. Licensed under **Apache-2.0**.
