/* i18n structure (D175: Phase 0 ships the structure, English only; Portuguese comes later, D159).
   Each package registers its messages per language; t() falls back to English, then to the key. */
export type Lang = "en" | "pt";
type Messages = Record<string, string>;

export const catalogs: Record<Lang, Messages> = { en: {}, pt: {} };
let current: Lang = "en";

export function register(lang: Lang, messages: Messages): void {
  Object.assign(catalogs[lang], messages);
}

export function setLang(lang: Lang): void {
  current = lang;
}

export function t(key: string, vars?: Record<string, string | number>): string {
  const raw = catalogs[current][key] ?? catalogs.en[key] ?? key;
  return vars ? raw.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? `{${k}}`)) : raw;
}
