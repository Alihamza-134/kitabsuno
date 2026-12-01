/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { Book, ReaderSettings, ReadingProgress } from "./types/book";
import {
  DEFAULT_SETTINGS,
  deleteBook,
  eraseAllUserData,
  getAllBooks,
  loadSettings,
  saveBook,
  saveSettings,
  updateBookProgress,
} from "./lib/storage";
import { PdfPasswordRequiredError } from "./lib/pdfConfig";
import {
  createBookFromText,
  extractBookFromFile,
  extractImageBookFromDataUrl,
  fileToPreviewDataUrl,
  type ExtractionProgress,
} from "./lib/documentExtractor";
import { LibraryView } from "./components/LibraryView";
import { ReaderView } from "./components/ReaderView";
import { DeviceSetupModal } from "./components/DeviceSetupModal";
import { ImageCropModal } from "./components/ImageCropModal";
import { PdfPasswordModal } from "./components/PdfPasswordModal";
import { BrandMark } from "./components/BrandMark";
import { PublicLegalPage } from "./components/PublicLegalPage";
import {
  inspectDeviceReadiness,
  isDeviceSetupMarkedDone,
  markDeviceSetupDone,
  type DeviceReadinessReport,
} from "./lib/deviceReadiness";
import { usePWAInstall } from "./lib/usePwa";

interface IncomingAndroidFilePayload {
  name: string;
  mimeType?: string;
  base64: string;
}

declare global {
  interface Window {
    __kitabsunoPendingIncomingFiles?: IncomingAndroidFilePayload[];
    __kitabsunoOpenIncomingFile?: (payload: IncomingAndroidFilePayload) => void;
  }
}

function decodeBase64ToFile(payload: IncomingAndroidFilePayload): File {
  const cleanB64 = (payload.base64 || "").replace(/\s+/g, "");
  const binStr = atob(cleanB64);
  const bytes = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i++) {
    bytes[i] = binStr.charCodeAt(i);
  }
  return new File([bytes], payload.name || "SharedDocument", {
    type: payload.mimeType || "application/octet-stream",
  });
}

function isImageUploadFile(file: File): boolean {
  const ext = file.name.split(".").pop()?.toLowerCase() || "";
  return (
    file.type.startsWith("image/") ||
    ["png", "jpg", "jpeg", "webp", "bmp", "gif", "heic", "heif"].includes(ext)
  );
}

export default function App() {
  const [books, setBooks] = useState<Book[]>([]);
  const [activeBookTarget, setActiveBookTarget] = useState<{
    bookId: string;
    pageNumber?: number;
  } | null>(null);
  const [settings, setSettings] = useState<ReaderSettings>(() =>
    loadSettings()
  );
  const [extractionProgress, setExtractionProgress] =
    useState<ExtractionProgress | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [isLoadingLibrary, setIsLoadingLibrary] = useState(true);
  const [setupModalOpen, setSetupModalOpen] = useState(false);
  const [cropPrompt, setCropPrompt] = useState<{
    imageDataUrl: string;
    title: string;
  } | null>(null);
  const [passwordPrompt, setPasswordPrompt] = useState<{
    file: File;
    incorrectPassword: boolean;
  } | null>(null);
  const [setupAttentionCount, setSetupAttentionCount] = useState(0);
  const [setupBannerDismissed, setSetupBannerDismissed] = useState(() =>
    isDeviceSetupMarkedDone()
  );
  const autoCheckedRef = useRef(false);
  const handledInstallRef = useRef(false);
  const booksRef = useRef<Book[]>(books);
  booksRef.current = books;
  const pendingProgressSaveRef = useRef<Promise<void>>(Promise.resolve());
  const { justInstalled } = usePWAInstall();
  const [legalRoute, setLegalRoute] = useState<"privacy" | "terms" | null>(() => {
    if (typeof window === "undefined") return null;
    const path = window.location.pathname.replace(/\/+$/, "");
    if (path === "/privacy" || path === "/privacy-policy") return "privacy";
    if (path === "/terms") return "terms";
    return null;
  });

  useEffect(() => {
    const onPopState = () => {
      const path = window.location.pathname.replace(/\/+$/, "");
      if (path === "/privacy" || path === "/privacy-policy") {
        setLegalRoute("privacy");
      } else if (path === "/terms") {
        setLegalRoute("terms");
      } else {
        setLegalRoute(null);
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const navigateLegal = useCallback((next: "privacy" | "terms" | null) => {
    setLegalRoute(next);
    if (typeof window !== "undefined") {
      const targetUrl = next ? `/${next}` : "/";
      if (window.location.pathname !== targetUrl) {
        window.history.pushState({}, "", targetUrl);
      }
    }
  }, []);

  // Sync Tailwind dark/sepia classes, RTL/LTR document direction, and reduce-motion on <html>
  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("dark", settings.theme === "dark");
    root.classList.toggle("sepia", settings.theme === "sepia");
    root.classList.toggle("reduce-motion", Boolean(settings.reduceMotion));
    root.dir = settings.uiLanguage === "ur" ? "rtl" : "ltr";
    root.lang = settings.uiLanguage === "ur" ? "ur" : "en";
    saveSettings(settings);
  }, [settings]);

  const reloadBooksFromStorage = useCallback(async () => {
    const loaded = await getAllBooks();
    setBooks(loaded);
  }, []);

  // Initial library load
  useEffect(() => {
    let mounted = true;
    getAllBooks()
      .then((loaded) => {
        if (mounted) {
          setBooks(loaded);
          setIsLoadingLibrary(false);
        }
      })
      .catch(() => {
        if (mounted) setIsLoadingLibrary(false);
      });
    return () => {
      mounted = false;
    };
  }, []);

  // One-shot startup check for device permissions & language voice packs
  useEffect(() => {
    if (isLoadingLibrary || autoCheckedRef.current || legalRoute) return;
    let active = true;

    const timer = window.setTimeout(() => {
      if (!active || autoCheckedRef.current) return;
      autoCheckedRef.current = true;
      void inspectDeviceReadiness(true).then((report: DeviceReadinessReport) => {
        if (!active) return;
        setSetupAttentionCount(report.pendingCount);
        if (
          !isDeviceSetupMarkedDone() &&
          !report.allRecommendedReady &&
          report.pendingCount > 0
        ) {
          setSetupModalOpen(true);
        }
      });
    }, 850);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [isLoadingLibrary, legalRoute]);

  // One-shot prompt when PWA installation completes
  useEffect(() => {
    if (!justInstalled || handledInstallRef.current) return;
    handledInstallRef.current = true;
    autoCheckedRef.current = true;
    setSetupModalOpen(true);
  }, [justInstalled]);

  // Passively keep attention badge count updated on book count / modal close / voice changes
  useEffect(() => {
    if (isLoadingLibrary) return;
    let active = true;

    const updateAttention = () => {
      void inspectDeviceReadiness(false).then((report: DeviceReadinessReport) => {
        if (active) setSetupAttentionCount(report.pendingCount);
      });
    };

    updateAttention();

    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.addEventListener("voiceschanged", updateAttention);
    }

    return () => {
      active = false;
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.removeEventListener(
          "voiceschanged",
          updateAttention
        );
      }
    };
  }, [isLoadingLibrary, books.length, setupModalOpen]);

  const handleUpdateSettings = useCallback((next: ReaderSettings) => {
    setSettings(next);
  }, []);

  const handleMergeSettings = useCallback((patch: Partial<ReaderSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleToggleTheme = useCallback(() => {
    setSettings((prev) => ({
      ...prev,
      theme:
        prev.theme === "light"
          ? "dark"
          : prev.theme === "dark"
            ? "sepia"
            : "light",
    }));
  }, []);

  const extractAndOpenDocument = useCallback(
    async (file: File, password?: string) => {
      setUploadError(null);
      setExtractionProgress({
        stage: "Preparing File",
        currentPage: 0,
        totalPages: 1,
        detail: `Reading ${file.name}...`,
      });

      try {
        const newBook = await extractBookFromFile(
          file,
          (prog) => {
            setExtractionProgress(prog);
          },
          settings.ocrSpeedMode,
          {
            password,
            ocrLanguageOverride: settings.ocrLanguageOverride,
          }
        );
        await saveBook(newBook);
        setBooks((prev) => [newBook, ...prev]);
        setActiveBookTarget({ bookId: newBook.id });
        setPasswordPrompt(null);
      } catch (err) {
        if (err instanceof PdfPasswordRequiredError) {
          setPasswordPrompt({
            file,
            incorrectPassword: err.incorrectPassword,
          });
          return;
        }
        setUploadError(
          err instanceof Error
            ? err.message
            : "Could not read this file. Please try another PDF, EPUB, DOCX, TXT, or image."
        );
      } finally {
        setExtractionProgress(null);
      }
    },
    [settings.ocrLanguageOverride, settings.ocrSpeedMode]
  );

  const handleUploadFile = useCallback(
    async (file: File) => {
      setUploadError(null);
      if (isImageUploadFile(file)) {
        try {
          const previewDataUrl = await fileToPreviewDataUrl(file, 1800);
          const baseTitle =
            file.name
              .replace(/\.[^.]+$/, "")
              .replace(/[_-]+/g, " ")
              .trim() || "Scanned Page";
          setCropPrompt({ imageDataUrl: previewDataUrl, title: baseTitle });
        } catch (err) {
          setUploadError(
            err instanceof Error
              ? err.message
              : "Could not open this image. Please choose a valid JPG, PNG, or WebP photo."
          );
        }
        return;
      }

      await extractAndOpenDocument(file);
    },
    [extractAndOpenDocument]
  );

  const handleConfirmCroppedImage = useCallback(
    async (croppedDataUrl: string) => {
      const targetTitle = cropPrompt?.title || "Scanned Page";
      setCropPrompt(null);
      setUploadError(null);
      setExtractionProgress({
        stage: "Scanning Page Offline",
        currentPage: 1,
        totalPages: 1,
        detail: "Running on-device OCR (Urdu, Arabic, English)...",
      });

      try {
        const newBook = await extractImageBookFromDataUrl(
          targetTitle,
          croppedDataUrl,
          settings.ocrLanguageOverride,
          (prog) => setExtractionProgress(prog)
        );
        await saveBook(newBook);
        setBooks((prev) => [newBook, ...prev]);
        setActiveBookTarget({ bookId: newBook.id });
      } catch (err) {
        setUploadError(
          err instanceof Error
            ? err.message
            : "On-device OCR could not scan this page image."
        );
      } finally {
        setExtractionProgress(null);
      }
    },
    [cropPrompt, settings.ocrLanguageOverride]
  );

  // Android "Open with / Share to KitabSuno" bridge
  useEffect(() => {
    if (isLoadingLibrary || typeof window === "undefined") return;

    const handleIncoming = (payload: IncomingAndroidFilePayload) => {
      if (!payload || !payload.base64) return;
      try {
        const file = decodeBase64ToFile(payload);
        void handleUploadFile(file);
      } catch (err) {
        setUploadError(
          err instanceof Error
            ? err.message
            : "Could not import the shared file."
        );
      }
    };

    window.__kitabsunoOpenIncomingFile = handleIncoming;
    const queued = window.__kitabsunoPendingIncomingFiles;
    if (Array.isArray(queued) && queued.length > 0) {
      const copy = [...queued];
      window.__kitabsunoPendingIncomingFiles = [];
      for (const item of copy) {
        handleIncoming(item);
      }
    }

    return () => {
      if (window.__kitabsunoOpenIncomingFile === handleIncoming) {
        delete window.__kitabsunoOpenIncomingFile;
      }
    };
  }, [isLoadingLibrary, handleUploadFile]);

  const handleBackToLibrary = useCallback(() => {
    setActiveBookTarget(null);
    pendingProgressSaveRef.current
      .catch(() => {})
      .then(() => getAllBooks())
      .then((loaded) => setBooks(loaded))
      .catch(() => {});
  }, []);

  const handleCreateTextBook = useCallback(
    async (title: string, text: string) => {
      setUploadError(null);
      const newBook = createBookFromText(title, text);
      await saveBook(newBook);
      setBooks((prev) => [newBook, ...prev]);
      setActiveBookTarget({ bookId: newBook.id });
    },
    []
  );

  const handleDeleteBook = useCallback(async (bookId: string) => {
    await deleteBook(bookId);
    setBooks((prev) => prev.filter((b) => b.id !== bookId));
    setActiveBookTarget((curr) => (curr?.bookId === bookId ? null : curr));
  }, []);

  const handleSaveProgress = useCallback(
    (bookId: string, progress: ReadingProgress) => {
      setBooks((prev) =>
        prev.map((b) =>
          b.id === bookId
            ? { ...b, lastRead: progress, updatedAt: Date.now() }
            : b
        )
      );
      pendingProgressSaveRef.current = pendingProgressSaveRef.current
        .catch(() => {})
        .then(() => updateBookProgress(bookId, progress))
        .catch(() => {});
    },
    []
  );

  const handleUpdateBook = useCallback(async (updatedBook: Book) => {
    await saveBook(updatedBook);
    setBooks((prev) =>
      prev.map((b) => (b.id === updatedBook.id ? updatedBook : b))
    );
  }, []);

  const handleEraseAllData = useCallback(async () => {
    await eraseAllUserData();
    setSettings(DEFAULT_SETTINGS);
    setActiveBookTarget(null);
    const reloaded = await getAllBooks();
    setBooks(reloaded);
  }, []);

  const openDeviceSetup = useCallback(() => {
    setSetupModalOpen(true);
  }, []);

  const activeBook =
    books.find((b) => b.id === activeBookTarget?.bookId) || null;

  if (legalRoute) {
    return (
      <PublicLegalPage
        mode={legalRoute}
        onBack={() => navigateLegal(null)}
        onSwitchMode={(next) => navigateLegal(next)}
      />
    );
  }

  if (isLoadingLibrary) {
    return (
      <div className="min-h-dvh app-ambient-canvas flex flex-col items-center justify-center gap-3 px-4 text-[#14171A] dark:text-slate-200">
        <BrandMark size={48} className="shadow-sm rounded-xl" />
        <div className="text-base font-bold tracking-tight">KitabSuno</div>
        <div className="text-xs text-slate-600 dark:text-slate-400">
          Preparing your offline library...
        </div>
      </div>
    );
  }

  return (
    <>
      {activeBook ? (
        <>
          <a href="#main-content" className="skip-to-content">
            Skip to reading content
          </a>
          <ReaderView
            book={activeBook}
            initialPageNumber={activeBookTarget?.pageNumber}
            settings={settings}
            onUpdateSettings={handleUpdateSettings}
            onBackToLibrary={handleBackToLibrary}
            onSaveProgress={handleSaveProgress}
            onUpdateBook={handleUpdateBook}
            onOpenDeviceSetup={openDeviceSetup}
          />
        </>
      ) : (
        <>
          <a href="#main-content" className="skip-to-content">
            Skip to document library
          </a>
          <LibraryView
            books={books}
            settings={settings}
            onUpdateSettings={handleUpdateSettings}
            theme={settings.theme}
            onToggleTheme={handleToggleTheme}
            onOpenBook={(book, pageNumber) =>
              setActiveBookTarget({ bookId: book.id, pageNumber })
            }
            onUploadFile={handleUploadFile}
            onCreateTextBook={handleCreateTextBook}
            onDeleteBook={handleDeleteBook}
            onUpdateBook={handleUpdateBook}
            onBooksReloaded={reloadBooksFromStorage}
            onEraseAllData={handleEraseAllData}
            onOpenDeviceSetup={openDeviceSetup}
            setupAttentionCount={setupAttentionCount}
            setupBannerDismissed={setupBannerDismissed}
            onDismissSetupBanner={() => {
              markDeviceSetupDone(true);
              setSetupBannerDismissed(true);
            }}
            extractionProgress={extractionProgress}
            uploadError={uploadError}
            onClearError={() => setUploadError(null)}
          />
        </>
      )}

      <DeviceSetupModal
        isOpen={setupModalOpen}
        settings={settings}
        onUpdateSettings={handleMergeSettings}
        onClose={() => setSetupModalOpen(false)}
      />

      <ImageCropModal
        isOpen={Boolean(cropPrompt)}
        imageDataUrl={cropPrompt?.imageDataUrl || ""}
        title={cropPrompt?.title || "Scanned Page"}
        uiLanguage={settings.uiLanguage}
        onConfirm={(croppedUrl) => void handleConfirmCroppedImage(croppedUrl)}
        onCancel={() => setCropPrompt(null)}
      />

      <PdfPasswordModal
        isOpen={Boolean(passwordPrompt)}
        fileName={passwordPrompt?.file.name || ""}
        incorrectPassword={Boolean(passwordPrompt?.incorrectPassword)}
        uiLanguage={settings.uiLanguage}
        onUnlock={(password) => {
          if (passwordPrompt) {
            void extractAndOpenDocument(passwordPrompt.file, password);
          }
        }}
        onCancel={() => setPasswordPrompt(null)}
      />
    </>
  );
}
