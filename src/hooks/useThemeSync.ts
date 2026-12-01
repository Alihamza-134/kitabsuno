import { useEffect, useState } from "react";
import { useAppStore } from "../store/useAppStore";
import { setVolumeButtonNavigationEnabled } from "../lib/ttsEngine";

export function useThemeSync(): "light" | "dark" | "sepia" | "amoled" {
  const settings = useAppStore((s) => s.settings);
  const [systemDark, setSystemDark] = useState<boolean>(() => {
    if (typeof window === "undefined" || !window.matchMedia) return false;
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  });

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const listener = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener?.("change", listener);
    return () => mq.removeEventListener?.("change", listener);
  }, []);

  const resolvedTheme: "light" | "dark" | "sepia" | "amoled" =
    settings.theme === "system"
      ? systemDark
        ? "dark"
        : "light"
      : settings.theme;

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle(
      "dark",
      resolvedTheme === "dark" || resolvedTheme === "amoled"
    );
    root.classList.toggle("amoled", resolvedTheme === "amoled");
    root.classList.toggle("sepia", resolvedTheme === "sepia");
    root.classList.toggle("reduce-motion", Boolean(settings.reduceMotion));
    root.dataset.highlight = settings.highlightColor || "gold";
    root.dir = settings.uiLanguage === "ur" ? "rtl" : "ltr";
    root.lang = settings.uiLanguage === "ur" ? "ur" : "en";
    root.style.setProperty(
      "--reader-font-scale",
      String((settings.fontScalePct || 100) / 100)
    );
    setVolumeButtonNavigationEnabled(Boolean(settings.volumeButtonPageTurn));
  }, [
    resolvedTheme,
    settings.reduceMotion,
    settings.highlightColor,
    settings.uiLanguage,
    settings.fontScalePct,
    settings.volumeButtonPageTurn,
  ]);

  return resolvedTheme;
}
