export const UI_LANGUAGES = ["auto", "am", "om", "ti", "en"] as const;
export type UiLanguage = (typeof UI_LANGUAGES)[number];

export const DB_LANGUAGES = ["AUTO", "AM", "OM", "TI", "EN"] as const;
export type DbLanguage = (typeof DB_LANGUAGES)[number];

const ETHIOPIC_SCRIPT = /[\u1200-\u137F\u1380-\u139F\u2D80-\u2DDF\uAB00-\uAB2F]/;

// Script alone cannot separate Amharic from Tigrinya; these frequent function
// words are a deliberately small heuristic used only when the user picks "Auto".
const TIGRINYA_MARKERS = ["እዩ", "እዮም", "ኣብ", "ናብ", "ንምንታይ", "ክት", "ዝኾነ", "ኣለዎ", "ስለዚ"];
const AMHARIC_MARKERS = ["ነው", "ናቸው", "ለምን", "እንዴት", "ይህ", "ያ", "ስለ", "አለ", "ውስጥ"];

export function normalizeUiLanguage(value: unknown): UiLanguage {
  if (typeof value !== "string") return "auto";
  const normalized = value.trim().toLowerCase();
  return (UI_LANGUAGES as readonly string[]).includes(normalized)
    ? (normalized as UiLanguage)
    : "auto";
}

export function toDbLanguage(language: UiLanguage): DbLanguage {
  return language.toUpperCase() as DbLanguage;
}

export function hasEthiopicScript(text: string): boolean {
  return ETHIOPIC_SCRIPT.test(text);
}

/**
 * Best-effort language detection for auto mode and Telegram, where the client
 * does not send an explicit language. Latin script is reported as English
 * because Afaan Oromoo (Qubee) and English share the same alphabet.
 */
export function detectLanguage(text: string): Exclude<UiLanguage, "auto"> {
  if (!hasEthiopicScript(text)) return "en";
  const tigrinyaScore = TIGRINYA_MARKERS.filter((word) => text.includes(word)).length;
  const amharicScore = AMHARIC_MARKERS.filter((word) => text.includes(word)).length;
  return tigrinyaScore > amharicScore ? "ti" : "am";
}

export const LANGUAGE_LABELS: Record<UiLanguage, string> = {
  auto: "the user's language",
  am: "Amharic (አማርኛ, Ethiopic script)",
  om: "Afaan Oromoo (Qubee Latin script)",
  ti: "Tigrinya (ትግርኛ, Ethiopic script)",
  en: "English",
};
