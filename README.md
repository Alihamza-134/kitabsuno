# KitabSuno — Multilingual Document Reader & Audio Sync

**KitabSuno** is an offline-ready, mobile-first document reader and audio-sync PWA (with an Android Capacitor wrapper) built for **Urdu (Nastaliq & Naskh), Arabic, English, and mixed-script books**. Upload digital PDFs, Word (`.docx`) files, scanned book PDFs, or camera photos, inspect extracted text with synchronized word-by-word highlighting, and listen online or offline.

## Key Features

- **Multilingual & Mixed-Script Auto-Detection:** Automatically detects Urdu, Arabic, English, and mixed/multilingual pages (such as Urdu books containing Arabic verses or English terms) without forcing single-language lock-in.
- **Digital & Scanned Document Support:**
  - **PDFs & DOCX:** Fast text extraction powered by `pdfjs-dist` and `mammoth`.
  - **Scanned Pages & Camera Capture:** Server-side Gemini Vision OCR (`/api/ocr` & `/api/ocr-batch`) for Nastaliq Urdu, Arabic diacritics, and English pages, with on-page editing and strict re-scan support.
- **Synchronized Read-Aloud & Word Highlighting:**
  - Tap any word in the horizontal transcript or page body to start reading from that position with live yellow word tracking.
  - **Voice Engines:** Built-in natural neural voices (`ur-PK`, `ar-SA`, `en-US` via server `/api/tts`), Gemini AI voices, browser speech synthesis, and a **native Android `TextToSpeech` bridge** (`MainActivity.java`) for offline playback in Capacitor APK builds.
  - **Offline Audio & Book Storage:** Books, reading positions, bookmarks, and cached TTS audio are stored locally in IndexedDB.
- **Reader Productivity & Accessibility:**
  - **Bookmarks & Shelves:** Bookmark chapters/pages directly from the reader and filter your library by **All Books**, **Reading**, **Scanned**, and **Bookmarks**.
  - **Reading & Sleep Timer:** Track session duration, daily goals, and set auto-pause sleep countdowns.
  - **Typography & Comfort Controls:** Urdu Nastaliq (`Noto Nastaliq Urdu`) & Naskh fonts, adjustable text size, line spacing, page width, Focus Ruler, Dyslexia spacing, Light/Sepia/Dark themes, and Keep-Screen-Awake toggle.
- **Self-Learning Pronunciation & Calibration:** Teach custom word pronunciations and adapt reading-speed timing calibration locally on-device.

## Tech Stack

- **Frontend:** React 19, TypeScript, Vite, Tailwind CSS v4, Lucide Icons
- **Backend Proxy:** Express (`server.ts`), `@google/genai`, `msedge-tts`
- **Document & PWA Tooling:** `pdfjs-dist`, `mammoth`, `vite-plugin-pwa` (Workbox offline cache & Web App Manifest)
- **Mobile Wrapper:** Capacitor 8 (`android/`) with custom native `TextToSpeech` JavaScript bridge (`KitabSunoNativeTts`)

## Getting Started

### 1. Prerequisites

- Node.js 20+
- A Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey) (used strictly on the server side)

### 2. Installation

```bash
npm install
```

### 3. Environment Variables

Copy `.env.example` to `.env` and configure your server environment variables:

```env
GEMINI_API_KEY=your_gemini_api_key_here
GOOGLE_CLOUD_TTS_API_KEY=optional_google_cloud_tts_key
```

> **Security Note:** Never prefix secret keys with `VITE_` or expose them in browser code. All Gemini OCR and TTS requests proxy through `/api/*` in `server.ts`.

### 4. Run Locally

```bash
# Development server (Express + Vite middleware on port 3000)
npm run dev

# Type-check
npm run lint

# Production build & server
npm run build
npm start
```

## Building for Android (Capacitor)

```bash
# Build dist/ and sync web assets into android/
npm run build:android

# Open Android Studio to compile APK / AAB
npm run cap:open
```

- **Offline Speech:** The Android wrapper includes a native `TextToSpeech` bridge for offline Urdu, Arabic, and English playback.
- **Optional Server Link:** Inside **Setup & Voices** in an installed APK, you can optionally link your hosted KitabSuno server URL to use server OCR and Studio AI voices remotely.

## Project Structure

```text
├── server.ts                 # Express server, /api/ocr, /api/ocr-batch, /api/tts & static serving
├── src/
│   ├── App.tsx               # App state, routing, PWA install & setup prompt orchestration
│   ├── components/           # LibraryView, ReaderView, DeviceSetupModal, BrandMark, etc.
│   └── lib/                  # Document extractor, textProcessor, ttsEngine, storage, PWA hooks
├── public/                   # App icons, OG cover, manifest & static assets
├── android/                  # Capacitor Android native project & TextToSpeech bridge
├── vite.config.ts            # Vite + Workbox PWA configuration
└── .env.example              # Environment variable template
```

## License & Author

Created by **Ali Hamza**. Licensed under the **Apache-2.0** license.
