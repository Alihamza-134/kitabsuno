import { useEffect, useRef } from "react";
import { App } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";

export interface BackDismissEntry {
  id: number;
  handler: () => boolean | void;
}

let nextDismissId = 1;
const overlayDismissStack: BackDismissEntry[] = [];

export function registerBackDismiss(
  handler: () => boolean | void
): () => void {
  const id = nextDismissId++;
  overlayDismissStack.push({ id, handler });
  return () => {
    const idx = overlayDismissStack.findIndex((item) => item.id === id);
    if (idx !== -1) {
      overlayDismissStack.splice(idx, 1);
    }
  };
}

export function useRegisterBackDismiss(
  active: boolean,
  onDismiss: () => void
): void {
  const callbackRef = useRef(onDismiss);
  callbackRef.current = onDismiss;

  useEffect(() => {
    if (!active) return;
    return registerBackDismiss(() => {
      callbackRef.current();
      return true;
    });
  }, [active]);
}

export function clearAllBackDismissOverlaysForTest(): void {
  overlayDismissStack.length = 0;
}

export function getRegisteredOverlayCount(): number {
  return overlayDismissStack.length;
}

export interface BackNavigationSnapshot {
  hasCropPrompt: boolean;
  hasPasswordPrompt: boolean;
  hasDuplicatePrompt: boolean;
  hasDeletePrompt: boolean;
  hasRestoreSummary: boolean;
  addSheetOpen: boolean;
  hasLegalRoute: boolean;
  hasSubScreen: boolean;
  activeTab: "library" | "tools" | "nowPlaying" | "settings";
}

export interface BackNavigationActions {
  dismissTopOverlay?: () => boolean;
  cancelCropPrompt: () => void;
  cancelPasswordPrompt: () => void;
  cancelDuplicatePrompt: () => void;
  cancelDeletePrompt: () => void;
  dismissRestoreSummary: () => void;
  closeAddSheet: () => void;
  closeLegalRoute: () => void;
  popSubScreen: () => void;
  goToLibraryTab: () => void;
  showExitPromptToast: () => void;
  minimizeApp: () => void;
}

export type BackPressOutcome =
  | "dismissed_overlay"
  | "dismissed_modal"
  | "closed_add_sheet"
  | "closed_legal"
  | "popped_subscreen"
  | "returned_to_library"
  | "exit_toast_shown"
  | "minimized_app";

let lastRootBackAt = 0;
export const ROOT_BACK_WINDOW_MS = 2000;

export function resetRootBackWindowForTest(): void {
  lastRootBackAt = 0;
}

export function tryDismissRegisteredOverlay(): boolean {
  for (let i = overlayDismissStack.length - 1; i >= 0; i--) {
    const entry = overlayDismissStack[i];
    try {
      const handled = entry.handler();
      if (handled !== false) {
        return true;
      }
    } catch {
      return true;
    }
  }
  return false;
}

export function executeBackNavigation(
  state: BackNavigationSnapshot,
  actions: BackNavigationActions,
  nowMs = Date.now()
): BackPressOutcome {
  const overlayHandled = actions.dismissTopOverlay
    ? actions.dismissTopOverlay()
    : tryDismissRegisteredOverlay();
  if (overlayHandled) {
    lastRootBackAt = 0;
    return "dismissed_overlay";
  }

  if (state.hasCropPrompt) {
    lastRootBackAt = 0;
    actions.cancelCropPrompt();
    return "dismissed_modal";
  }
  if (state.hasPasswordPrompt) {
    lastRootBackAt = 0;
    actions.cancelPasswordPrompt();
    return "dismissed_modal";
  }
  if (state.hasDuplicatePrompt) {
    lastRootBackAt = 0;
    actions.cancelDuplicatePrompt();
    return "dismissed_modal";
  }
  if (state.hasDeletePrompt) {
    lastRootBackAt = 0;
    actions.cancelDeletePrompt();
    return "dismissed_modal";
  }
  if (state.hasRestoreSummary) {
    lastRootBackAt = 0;
    actions.dismissRestoreSummary();
    return "dismissed_modal";
  }
  if (state.addSheetOpen) {
    lastRootBackAt = 0;
    actions.closeAddSheet();
    return "closed_add_sheet";
  }
  if (state.hasLegalRoute) {
    lastRootBackAt = 0;
    actions.closeLegalRoute();
    return "closed_legal";
  }
  if (state.hasSubScreen) {
    lastRootBackAt = 0;
    actions.popSubScreen();
    return "popped_subscreen";
  }
  if (state.activeTab !== "library") {
    lastRootBackAt = 0;
    actions.goToLibraryTab();
    return "returned_to_library";
  }

  if (lastRootBackAt > 0 && nowMs - lastRootBackAt <= ROOT_BACK_WINDOW_MS) {
    lastRootBackAt = 0;
    actions.minimizeApp();
    return "minimized_app";
  }

  lastRootBackAt = nowMs;
  actions.showExitPromptToast();
  return "exit_toast_shown";
}

export function minimizeApplication(): void {
  if (typeof window === "undefined") return;
  try {
    if (window.KitabSunoAppBridge?.minimizeApp?.()) {
      return;
    }
  } catch {
    // Fallback to Capacitor App.minimizeApp
  }
  if (Capacitor.isNativePlatform()) {
    void App.minimizeApp().catch(() => {});
  }
}

export function buildAppRouteHash(
  activeTab: "library" | "tools" | "nowPlaying" | "settings",
  subScreen:
    | { type: "reader"; bookId: string; pageNumber?: number }
    | { type: "search"; bookId?: string }
    | { type: "annotations"; bookId?: string }
    | { type: "voices" }
    | { type: "ocrManager"; bookId?: string }
    | { type: "stats" }
    | null
): string {
  if (subScreen) {
    switch (subScreen.type) {
      case "reader":
        return `#reader/${encodeURIComponent(subScreen.bookId)}/p/${subScreen.pageNumber ?? 1}`;
      case "search":
        return subScreen.bookId
          ? `#search/${encodeURIComponent(subScreen.bookId)}`
          : "#search";
      case "annotations":
        return subScreen.bookId
          ? `#annotations/${encodeURIComponent(subScreen.bookId)}`
          : "#annotations";
      case "voices":
        return "#voices";
      case "ocrManager":
        return subScreen.bookId
          ? `#ocr-manager/${encodeURIComponent(subScreen.bookId)}`
          : "#ocr-manager";
      case "stats":
        return "#stats";
    }
  }
  if (activeTab === "tools") return "#tools";
  if (activeTab === "nowPlaying") return "#now-playing";
  if (activeTab === "settings") return "#settings";
  return "#library";
}
