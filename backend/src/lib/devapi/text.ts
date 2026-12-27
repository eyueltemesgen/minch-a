/**
 * Unicode helpers shared by knowledge search and language detection.
 * NFC normalisation matters: Amharic text copied from different keyboards can
 * arrive decomposed, which would silently break keyword matching.
 */

export function unicodedataNormalize(text: string): string {
  return text.normalize("NFC");
}

const ETHIOPIC = /[\u1200-\u139F\u2D80-\u2DDF\uAB00-\uAB2F]/;

export function countScripts(text: string): { geez: number; latin: number } {
  let geez = 0;
  let latin = 0;
  for (const character of text) {
    if (ETHIOPIC.test(character)) {
      geez += 1;
    } else if (/[A-Za-z]/.test(character)) {
      latin += 1;
    }
  }
  return { geez, latin };
}

export type DetectedLanguage = "am" | "ti" | "om" | "en";

/**
 * Script-based guess only. Amharic and Tigrinya share Ge'ez script, so Ge'ez
 * text defaults to Amharic unless Tigrinya-specific lexicon markers appear.
 */
const OROMO_MARKERS =
  /\b(maal|maali|maaliif|fa'a|faa|jira|keessa|irra|akkam|akkamitti|eenyu|eessa|yoom|nuti|isaan|miti|dha|naannoo|godina|magaalaa|guddaa|keessatti)\b/i;

export function detectLanguageHint(text: string): DetectedLanguage {
  const { geez, latin } = countScripts(text);
  if (geez > latin) {
    return /\b(እዩ|እያ|ኣብ|ናይ|ከም|ዝኾነ)\b/.test(text) ? "ti" : "am";
  }
  // Oromo is written in Latin script, so script counting alone calls it English
  // and then the language filter hides every Oromo entry.
  if (OROMO_MARKERS.test(text)) {
    return "om";
  }
  return "en";
}
