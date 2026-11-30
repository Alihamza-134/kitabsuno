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
import {
  createBookFromText,
  extractBookFromFile,
  type ExtractionProgress,
} from "./lib/documentExtractor";
import { LibraryView } from "./components/LibraryView";
import { ReaderView } from "./components/ReaderView";
import { DeviceSetupModal } from "./components/DeviceSetupModal";
import { BrandMark } from "./components/BrandMark";
import { PublicLegalPage } from "./components/PublicLegalPage";
import {
  getDeviceReadinessSnapshot,
  shouldAutoOpenDeviceSetup,
} from "./lib/deviceReadiness";
import { usePWAInstall } from "./lib/usePwa";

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
  const [setupModal, setSetupModal] = useState<{
    open: boolean;
    focus: "permissions" | "voices";
    justInstalled: boolean;
  }>({ open: false, focus: "permissions", justInstalled: false });
  const [setupAttentionCount, setSetupAttentionCount] = useState(0);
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

  // Sync Tailwind dark class and WCAG reduce-motion class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (settings.theme === "dark") {
      root.classList.add("dark");
    } else {
      root.classList.remove("dark");
    }
    if (settings.reduceMotion) {
      root.classList.add("reduce-motion");
    } else {
      root.classList.remove("reduce-motion");
    }
    saveSettings(settings);
  }, [settings]);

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
      void getDeviceReadinessSnapshot(booksRef.current).then((snapshot) => {
        if (!active) return;
        setSetupAttentionCount(snapshot.attentionCount);
        if (shouldAutoOpenDeviceSetup(snapshot)) {
          setSetupModal({
            open: true,
            focus:
              snapshot.neededMissingCodes.length > 0 &&
              snapshot.storagePersisted !== false
                ? "voices"
                : "permissions",
            justInstalled: snapshot.isStandalone,
          });
        }
      });
    }, 850);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [isLoadingLibrary]);

  // One-shot prompt when PWA installation completes
  useEffect(() => {
    if (!justInstalled || handledInstallRef.current) return;
    handledInstallRef.current = true;
    autoCheckedRef.current = true;
    setSetupModal({
      open: true,
      focus: "permissions",
      justInstalled: true,
    });
  }, [justInstalled]);

  // Passively keep attention badge count updated on book count / modal close / voice changes
  useEffect(() => {
    if (isLoadingLibrary) return;
    let active = true;

    const updateAttention = () => {
      void getDeviceReadinessSnapshot(booksRef.current).then((snap) => {
        if (active) setSetupAttentionCount(snap.attentionCount);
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
  }, [isLoadingLibrary, books.length, setupModal.open]);

  const handleUpdateSettings = useCallback((next: ReaderSettings) => {
    setSettings(next);
  }, []);

  const handleToggleTheme = useCallback(() => {
    setSettings((prev) => ({
      ...prev,
      theme: prev.theme === "dark" ? "light" : "dark",
    }));
  }, []);

  const handleUploadFile = useCallback(
    async (file: File) => {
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
          settings.ocrSpeedMode
        );
        await saveBook(newBook);
        setBooks((prev) => [newBook, ...prev]);
        setActiveBookTarget({ bookId: newBook.id });
      } catch (err) {
        setUploadError(
          err instanceof Error
            ? err.message
            : "Could not read this file. Please try another PDF, DOCX, or image."
        );
      } finally {
        setExtractionProgress(null);
      }
    },
    [settings.ocrSpeedMode]
  );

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

  const openDeviceSetup = useCallback(
    (focus: "permissions" | "voices" = "permissions") => {
      setSetupModal({ open: true, focus, justInstalled: false });
    },
    []
  );

  const activeBook =
    books.find((b) => b.id === activeBookTarget?.bookId) || null;

  if (legalRoute) {
    return (
      <PublicLegalPage
        mode={legalRoute}
        onNavigateHome={() => navigateLegal(null)}
        onSwitchMode={(next) => navigateLegal(next)}
      />
    );
  }

  if (isLoadingLibrary) {
    return (
      <div className="min-h-dvh app-ambient-canvas flex flex-col items-center justify-center gap-3 px-4 text-[#14171A] dark:text-slate-200">
        <BrandMark size={48} className="shadow-sm rounded-xl" />
        <div className="text-base font-bold tracking-tight">
          KitabSuno
        </div>
        <div className="text-xs text-slate-600 dark:text-slate-400">
          Preparing your library...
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
            onEraseAllData={handleEraseAllData}
            onOpenDeviceSetup={openDeviceSetup}
            setupAttentionCount={setupAttentionCount}
            extractionProgress={extractionProgress}
            uploadError={uploadError}
            onClearError={() => setUploadError(null)}
          />
        </>
      )}

      <DeviceSetupModal
        isOpen={setupModal.open}
        initialFocus={setupModal.focus}
        justInstalled={setupModal.justInstalled}
        books={books}
        settings={settings}
        onUpdateSettings={handleUpdateSettings}
        onClose={() =>
          setSetupModal((prev) => ({ ...prev, open: false, justInstalled: false }))
        }
      />
    </>
  );
}
