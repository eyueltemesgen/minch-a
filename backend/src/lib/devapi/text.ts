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
// \b is defined against ASCII word characters, so it never matches inside
// Ethiopic script ("እዩ" would never register a boundary). Use explicit
// non-letter lookarounds instead.
const boundary = (alternatives: string) =>
  new RegExp(`(?:^|[^\\p{L}\\p{N}])(?:${alternatives})(?:[^\\p{L}\\p{N}]|$)`, "iu");

const OROMO_MARKERS = boundary(
  "maal|maali|maaliif|fa'a|faa|jira|keessa|irra|akkam|akkamitti|eenyu|eessa|yoom|nuti|isaan|miti|dha|naannoo|godina|magaalaa|guddaa|keessatti",
);
const TIGRINYA_MARKERS = boundary("እዩ|እያ|ኣብ|ናይ|ከም|ዝኾነ|እንታይ|ከመይ|ኣሎ|የለን|እንታይ");

export function detectLanguageHint(text: string): DetectedLanguage {
  const { geez, latin } = countScripts(text);
  if (geez > latin) {
    return TIGRINYA_MARKERS.test(text) ? "ti" : "am";
  }
  // Oromo is written in Latin script, so script counting alone calls it English
  // and then the language filter hides every Oromo entry.
  if (OROMO_MARKERS.test(text)) {
    return "om";
  }
  return "en";
}

/**
 * Greetings and courtesies are not knowledge questions. Without this gate,
 * "ሰላም! እንዴት ነህ?" matches the Amharic article about peace and the user gets a
 * Wikipedia paragraph instead of an answer.
 *
 * The rule is deliberately narrow: every word must be a known courtesy word, so
 * "የሰላም ስምምነት ምን ይባላል?" stays a question.
 */
const COURTESY_WORDS = new Set([
  // Amharic
  "ሰላም", "ሰላምታ", "ሃይ", "ሀይ", "ሄሎ", "እንደምን", "እንዴት", "ነህ", "ነሽ", "አለህ", "አለሽ", "አላችሁ", "ነዎት",
  "ደህና", "ጤና", "ይስጥልኝ", "አመሰግናለሁ", "እናመሰግናለን", "እናመሰግናችኋለን", "ደስ", "ደስተኛ", "ነኝ", "እሺ", "ቻው",
  // Tigrinya
  "ከመይ", "ኣለኻ", "ኣለኺ", "ደሓን", "ዲኻ", "ዲኺ", "የቐንየለይ", "የቐንየለና", "ጽቡቕ", "እወ", "ቻው",
  // Afaan Oromoo
  "akkam", "akkamitti", "nagaa", "asham", "galatoomi", "galatoomaa", "bulte", "oolte", "jirtu", "jirta",
  "dhaabbii", "fayyaa", "tole", "nagaan",
  // English
  "hi", "hii", "hey", "hello", "yo", "greetings", "morning", "afternoon", "evening", "night",
  "how", "are", "you", "doing", "there", "thanks", "thank", "thx", "appreciated", "please",
  "good", "bye", "goodbye", "see", "later", "nice", "to", "meet", "minch", "and", "welcome",
]);

const COURTESY_MAX_WORDS = 6;

export function isSmallTalk(text: string): boolean {
  const words = unicodedataNormalize(text)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0 || words.length > COURTESY_MAX_WORDS) return false;
  return words.every((word) => COURTESY_WORDS.has(word));
}

const GREETING_BY_LANGUAGE: Record<string, string> = {
  am: "ሰላም! እኔ ምንጭ ነኝ። በአሁኑ ጊዜ የራሴ የማሽን መማሪያ አገልጋይ አልተገናኘም፣ ስለዚህ ከእውቀት መጋዘኔ ብቻ መመለስ እችላለሁ። ስለ ኢትዮጵያ ታሪክ፣ ቦታዎች ወይም ቋንቋ ብትጠይቁኝ ደስ ይለኛል።",
  ti: "ሰላም! ኣነ ምንጭ እየ። ሕጂ ናብ ቤት መጽናዕቲ ሞዴለይ ኣይተራኸብኩን፣ ስለዚህ ካብ መኽዘን ፍልጠተይ ጥራይ ክምልስ እኽእል። ብዛዕባ ታሪኽ ኢትዮጵያ፣ ቦታታት ወይ ቋንቋ እንተትሓቱኒ ሕጉስ እኸውን።",
  om: "Akkam! Ani Minch dha. Amma tajaajila moodeela mataa kootii hin argadhu, kanaafuu ogummaa koo irraa qofa deebii kennuu nan danda'a. Waa'ee seenaa Itoophiyaa, bakkeewwan yookaan afaanii na gaafattee na gammachiisa.",
  en: "Hello! I am Minch. My own model server is not connected right now, so I can only answer from my knowledge packs. Ask me about Ethiopian history, places or languages and I will dig in.",
};

export function buildSmallTalkAnswer(language: string): string {
  return GREETING_BY_LANGUAGE[language] ?? GREETING_BY_LANGUAGE.en ?? "";
}

/** Courtesy words are not search terms: "ሰላም! ስምህ ማን ነው?" must not rank a town called ፍኖተ ሰላም. */
export function isCourtesyWord(word: string): boolean {
  return COURTESY_WORDS.has(word.toLowerCase());
}

const IDENTITY_PATTERNS = [
  /ስምህ|ስምሽ|ስምዎ|ማን\s*ነህ|ማን\s*ነሽ|አንተ\s*ማን|እርስዎ\s*ማን|ማን\s*ይባላል|ስምህን/iu,
  /ሽምካ|መን\s*ዲኻ|መን\s*ኢኻ|ኣነ\s*መን/iu,
  /maqaan\s*kee|maqaa\s*kee|eenyu\s*dha|ati\s*eenyu|maqaan\s*kee\s*maal/iu,
  /\b(what('| i)?s?\s+your\s+name|who\s+are\s+you|what\s+are\s+you|introduce\s+yourself|who\s+made\s+you|who\s+built\s+you)\b/iu,
];

/** True when the message asks who Minch AI is, in any of the four languages. */
export function isIdentityQuestion(text: string): boolean {
  return IDENTITY_PATTERNS.some((pattern) => pattern.test(text));
}

const IDENTITY_ANSWER: Record<string, string> = {
  am: "እኔ ምንጭ AI (Minch AI) ነኝ። ለኢትዮጵያና ለአፍሪካ ቀንድ የተሰራ የረዳት አገልግሎት ነኝ።",
  ti: "ኣነ ምንጭ AI (Minch AI) እየ። ንኢትዮጵያን ንቀርኒ ኣፍሪቃን ዝተሰርሐ ሓጋዚ እየ።",
  om: "Ani Minch AI dha. Gargaaraa Itoophiyaa fi Gaanfa Afrikaaf qophaa'e.",
  en: "I am Minch AI, an assistant built for Ethiopia and the Horn of Africa.",
};

/** Offline identity answer, used only when no model can be reached. */
export function buildIdentityAnswer(language: string): string {
  return IDENTITY_ANSWER[language] ?? IDENTITY_ANSWER.en ?? "";
}
