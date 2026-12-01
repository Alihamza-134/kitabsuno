import en from "./en.json";
import ur from "./ur.json";
import type { UiLanguage } from "../types/book";

export type I18nKey = keyof typeof en;

const BUNDLES: Record<UiLanguage, Record<I18nKey, string>> = {
  en,
  ur,
};

export function translate(
  lang: UiLanguage | undefined,
  key: I18nKey,
  vars?: Record<string, string | number>
): string {
  const dict = lang === "en" ? BUNDLES.en : BUNDLES.ur;
  let template = dict[key] ?? BUNDLES.en[key] ?? String(key);
  if (vars) {
    for (const [varName, value] of Object.entries(vars)) {
      template = template.replace(
        new RegExp(`\\{${varName}\\}`, "g"),
        String(value)
      );
    }
  }
  return template;
}

export function t(
  lang: UiLanguage | undefined,
  key: I18nKey,
  vars?: Record<string, string | number>
): string {
  return translate(lang, key, vars);
}

export { en, ur };
