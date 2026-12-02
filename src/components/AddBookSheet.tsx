import React, { useRef, useState } from "react";
import { Capacitor } from "@capacitor/core";
import {
  Camera,
  FileText,
  FolderPlus,
  Image as ImageIcon,
  Loader2,
  Type,
  X,
} from "lucide-react";
import { BottomSheet } from "./BottomSheet";
import { useAppStore } from "../store/useAppStore";
import { t } from "../i18n";
import { triggerHaptic } from "../lib/rtl";

export const AddBookSheet: React.FC = () => {
  const isOpen = useAppStore((s) => s.addSheetOpen);
  const setAddSheetOpen = useAppStore((s) => s.setAddSheetOpen);
  const handleIncomingFile = useAppStore((s) => s.handleIncomingFile);
  const importPickedNativeFiles = useAppStore((s) => s.importPickedNativeFiles);
  const addLinkedFolder = useAppStore((s) => s.addLinkedFolder);
  const cancelActiveFolderScan = useAppStore((s) => s.cancelActiveFolderScan);
  const folderScanState = useAppStore((s) => s.folderScanState);
  const createTextBookAndOpen = useAppStore((s) => s.createTextBookAndOpen);
  const uiLang = useAppStore((s) => s.settings.uiLanguage);

  const [pasteMode, setPasteMode] = useState(false);
  const [pasteTitle, setPasteTitle] = useState("");
  const [pasteBody, setPasteBody] = useState("");

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);

  const isNative =
    typeof window !== "undefined" && Capacitor.isNativePlatform();

  const closeSheet = () => {
    setPasteMode(false);
    setAddSheetOpen(false);
  };

  const onFileSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    triggerHaptic("medium");
    void handleIncomingFile(file);
  };

  const handleSavePaste = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pasteBody.trim()) return;
    triggerHaptic("medium");
    await createTextBookAndOpen(
      pasteTitle.trim() || "Pasted Note",
      pasteBody.trim()
    );
    setPasteTitle("");
    setPasteBody("");
    setPasteMode(false);
  };

  return (
    <BottomSheet
      isOpen={isOpen}
      onClose={closeSheet}
      title={t(uiLang, "addBookTitle")}
      closeLabel={t(uiLang, "close")}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept=".pdf,.docx,.epub,.txt,application/pdf,application/epub+zip,text/plain,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        onChange={onFileSelected}
        className="hidden"
      />
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={onFileSelected}
        className="hidden"
      />
      <input
        ref={galleryInputRef}
        type="file"
        accept="image/*"
        onChange={onFileSelected}
        className="hidden"
      />

      {folderScanState?.active && (
        <div className="mb-3 rounded-2xl border border-[var(--ks-accent)]/35 bg-[var(--ks-accent-soft)] p-3.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Loader2 className="w-4 h-4 animate-spin text-[var(--ks-accent)] shrink-0" />
              <span className="text-xs font-bold truncate">
                {t(uiLang, "folderScanningTitle", {
                  folder: folderScanState.folderName,
                })}
              </span>
            </div>
            <button
              type="button"
              onClick={() => void cancelActiveFolderScan()}
              aria-label={t(uiLang, "cancel")}
              className="min-h-[34px] px-2.5 rounded-lg border border-[var(--ks-border-strong)] bg-[var(--ks-bg-elevated)] text-xs font-semibold flex items-center gap-1 shrink-0"
            >
              <X className="w-3.5 h-3.5" />
              <span>{t(uiLang, "cancel")}</span>
            </button>
          </div>
          <div className="text-[11px] text-[var(--ks-text-secondary)] font-mono-tabular truncate">
            {t(uiLang, "folderScanningStats", {
              dirs: folderScanState.scannedDirs,
              found: folderScanState.foundCount,
              imported: folderScanState.importedCount,
            })}
          </div>
        </div>
      )}

      {!pasteMode ? (
        <div className="space-y-2.5">
          <button
            type="button"
            onClick={() => {
              triggerHaptic("selection");
              if (isNative) {
                void importPickedNativeFiles();
              } else {
                fileInputRef.current?.click();
              }
            }}
            className="w-full min-h-[60px] p-3.5 rounded-2xl border border-[var(--ks-border)] bg-[var(--ks-bg)] hover:bg-[var(--ks-bg-subtle)] flex items-center gap-3.5 text-start transition-colors"
          >
            <span className="w-11 h-11 rounded-xl bg-[var(--ks-accent-soft)] text-[var(--ks-accent)] flex items-center justify-center shrink-0">
              <FileText className="w-5 h-5" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold">
                {t(uiLang, "addChooseFile")}
              </span>
              <span className="block text-xs text-[var(--ks-text-muted)]">
                {t(uiLang, "addChooseFileHint")}
              </span>
            </span>
          </button>

          {isNative && (
            <button
              type="button"
              disabled={Boolean(folderScanState?.active)}
              onClick={() => {
                triggerHaptic("selection");
                void addLinkedFolder();
              }}
              className="w-full min-h-[60px] p-3.5 rounded-2xl border border-[var(--ks-border)] bg-[var(--ks-bg)] hover:bg-[var(--ks-bg-subtle)] flex items-center gap-3.5 text-start transition-colors disabled:opacity-50"
            >
              <span className="w-11 h-11 rounded-xl bg-[var(--ks-accent-soft)] text-[var(--ks-accent)] flex items-center justify-center shrink-0">
                <FolderPlus className="w-5 h-5" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold">
                  {t(uiLang, "addFolderBtn")}
                </span>
                <span className="block text-xs text-[var(--ks-text-muted)]">
                  {t(uiLang, "addFolderHint")}
                </span>
              </span>
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              triggerHaptic("selection");
              cameraInputRef.current?.click();
            }}
            className="w-full min-h-[60px] p-3.5 rounded-2xl border border-[var(--ks-border)] bg-[var(--ks-bg)] hover:bg-[var(--ks-bg-subtle)] flex items-center gap-3.5 text-start transition-colors"
          >
            <span className="w-11 h-11 rounded-xl bg-[var(--ks-accent-soft)] text-[var(--ks-accent)] flex items-center justify-center shrink-0">
              <Camera className="w-5 h-5" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold">
                {t(uiLang, "addScanCamera")}
              </span>
              <span className="block text-xs text-[var(--ks-text-muted)]">
                {t(uiLang, "addScanCameraHint")}
              </span>
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              triggerHaptic("selection");
              galleryInputRef.current?.click();
            }}
            className="w-full min-h-[60px] p-3.5 rounded-2xl border border-[var(--ks-border)] bg-[var(--ks-bg)] hover:bg-[var(--ks-bg-subtle)] flex items-center gap-3.5 text-start transition-colors"
          >
            <span className="w-11 h-11 rounded-xl bg-[var(--ks-accent-soft)] text-[var(--ks-accent)] flex items-center justify-center shrink-0">
              <ImageIcon className="w-5 h-5" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold">
                {t(uiLang, "addImportGallery")}
              </span>
              <span className="block text-xs text-[var(--ks-text-muted)]">
                {t(uiLang, "addImportGalleryHint")}
              </span>
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              triggerHaptic("selection");
              setPasteMode(true);
            }}
            className="w-full min-h-[60px] p-3.5 rounded-2xl border border-[var(--ks-border)] bg-[var(--ks-bg)] hover:bg-[var(--ks-bg-subtle)] flex items-center gap-3.5 text-start transition-colors"
          >
            <span className="w-11 h-11 rounded-xl bg-[var(--ks-accent-soft)] text-[var(--ks-accent)] flex items-center justify-center shrink-0">
              <Type className="w-5 h-5" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold">
                {t(uiLang, "addPasteText")}
              </span>
              <span className="block text-xs text-[var(--ks-text-muted)]">
                {t(uiLang, "addPasteTextHint")}
              </span>
            </span>
          </button>
        </div>
      ) : (
        <form onSubmit={(e) => void handleSavePaste(e)} className="space-y-3">
          <div>
            <label
              htmlFor="paste-book-title"
              className="block text-xs font-medium text-[var(--ks-text-secondary)] mb-1"
            >
              {t(uiLang, "pasteTitleLabel")}
            </label>
            <input
              id="paste-book-title"
              type="text"
              value={pasteTitle}
              onChange={(e) => setPasteTitle(e.target.value)}
              placeholder="e.g. Urdu Notes"
              className="w-full min-h-[48px] px-3.5 rounded-xl border border-[var(--ks-border-strong)] bg-[var(--ks-bg)] text-sm"
            />
          </div>

          <div>
            <label
              htmlFor="paste-book-body"
              className="block text-xs font-medium text-[var(--ks-text-secondary)] mb-1"
            >
              {t(uiLang, "pasteTextLabel")}
            </label>
            <textarea
              id="paste-book-body"
              rows={6}
              dir="auto"
              value={pasteBody}
              onChange={(e) => setPasteBody(e.target.value)}
              required
              className="w-full p-3.5 rounded-xl border border-[var(--ks-border-strong)] bg-[var(--ks-bg)] text-sm leading-relaxed"
            />
          </div>

          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => setPasteMode(false)}
              className="min-h-[48px] px-4 rounded-xl border border-[var(--ks-border-strong)] text-sm font-medium"
            >
              {t(uiLang, "back")}
            </button>
            <button
              type="submit"
              disabled={!pasteBody.trim()}
              className="flex-1 min-h-[48px] px-4 rounded-xl bg-[var(--ks-accent)] hover:bg-[var(--ks-accent-hover)] text-[var(--ks-accent-fg)] text-sm font-semibold disabled:opacity-50"
            >
              {t(uiLang, "pasteSaveBtn")}
            </button>
          </div>
        </form>
      )}
    </BottomSheet>
  );
};

