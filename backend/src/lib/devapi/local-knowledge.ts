/**
 * Offline knowledge retrieval for the developer API.
 *
 * Deliberately not embedding-based: `knowledge/` JSONL shards are scored by
 * token overlap so grounding works with no database, no model and no network.
 * That is what lets the API answer when the GPU nodes are down.
 */

import { readFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";

export interface LocalEntry {
  id: string;
  category: string;
  language: string;
  title: string;
  keywords: string[];
  content: string;
  source: string;
}

export interface LocalHit extends LocalEntry {
  score: number;
  /** Share of the query's terms found in this entry's title (0-1). */
  coverage?: number;
}

const CACHE_TTL_MS = 60_000;
const MAX_CONTENT_PER_HIT = 1200;
/**
 * Question words and copulas carry no retrieval signal in any of the three
 * languages, and left in place they dilute the score of the words that do.
 */
const STOPWORDS = new Set([
  // English
  "the", "and", "for", "what", "who", "when", "where", "how", "why", "is", "are",
  "of", "to", "in", "on", "a", "an", "do", "does", "with", "about", "tell", "me",
  // Amharic
  "ምን", "ምንድን", "ማን", "ነው", "ናት", "ናቸው", "የት", "ወዴት", "መቼ", "ለምን", "እንዴት", "ስንት",
  "እነማን", "ይህ", "ይህች", "ያ", "ይህን", "እና", "ወይም", "ግን", "እባክህ", "እባክሽ", "እባክዎ", "ስለ",
  "እንደ", "ነኝ", "ነህ", "ነሽ", "አለ", "አለች", "አሉ", "ምነው", "እንዳችሁ",
  // Afaan Oromoo (apostrophes are stripped before lookup, so keep both forms)
  "maal", "maali", "maaliif", "fa'a", "faa", "eenyu", "eessa", "yoom", "akkam",
  "akkamitti", "meeqa", "kana", "sana", "fi", "yookaan", "garuu", "waa'ee", "waaee",
  "keessa", "irra", "jira", "ta'a", "taa", "kan", "isa", "isheen", "ani", "ati",
  "nuti", "isaan", "hin", "miti", "jedhu", "jedha", "of",
  // Tigrinya
  "እንታይ", "መን", "ኣበይ", "መዓስ", "ስለምንታይ", "ከመይ", "ክንደይ", "እዚ", "እቲ", "እዛ", "እዞም",
  "እዩ", "እያ", "እዮም", "እየን", "ናብ", "ካብ", "ኣብ", "ምስ", "ወይ", "ብዛዕባ", "ውሽጢ", "ላዕሊ",
]);

/**
 * Ethiopic letters that modern speech merges. Folding them means a word spelled
 * with ሀ and the same word spelled with ኀ collide instead of missing.
 */
const ETHIOPIC_FOLD: Record<string, string> = {};
for (const [canonical, variants] of Object.entries({
  "ሀ": "ሃሐሓኀኃኻኸኽ",
  "ሰ": "ሠ",
  "አ": "ዐዓ",
  "ጸ": "ፀፃ",
  "ጰ": "ፐ",
})) {
  for (const variant of variants) {
    ETHIOPIC_FOLD[variant] = canonical;
  }
}

const AMHARIC_PREFIXES = ["የ", "በ", "ለ", "ከ", "ወ", "እ", "ት", "ይ", "ን", "ስ"];
const AMHARIC_SUFFIXES = ["ዎችን", "ዎች", "ዎቹ", "ኦች", "ኦቹ"];
const OROMO_SUFFIXES = ["ootni", "oota", "iin", "een", "dha", "ni", "ti"];
const ETHIOPIC = /^[\u1200-\u137F]+$/u;

function stripAffixes(token: string): string {
  if (ETHIOPIC.test(token)) {
    let stem = token;
    for (const prefix of AMHARIC_PREFIXES) {
      // "ከተማ" must not become "ተማ": only strip when a real stem remains.
      if (stem.startsWith(prefix) && stem.length - prefix.length >= 4) {
        stem = stem.slice(prefix.length);
        break;
      }
    }
    for (const suffix of AMHARIC_SUFFIXES) {
      if (stem.endsWith(suffix) && stem.length - suffix.length >= 4) {
        stem = stem.slice(0, -suffix.length);
        break;
      }
    }
    return stem;
  }

  let stem = token;
  for (const suffix of OROMO_SUFFIXES) {
    if (stem.endsWith(suffix) && stem.length - suffix.length >= 4) {
      stem = stem.slice(0, -suffix.length);
      break;
    }
  }
  return stem;
}

/** Folds spelling variants so "Oromiyaa", "oromiya" and "Oromia" converge. */
export function normalizeToken(token: string): string {
  let value = token.normalize("NFC").toLowerCase().replace(/[’'ʼ`]/g, "");
  if (ETHIOPIC.test(value)) {
    value = [...value].map((char) => ETHIOPIC_FOLD[char] ?? char).join("");
    return stripAffixes(value);
  }
  // No vowel collapsing: it mangles English ("coffee" -> "coffe") and the
  // fuzzy pass already bridges doubled vowels like Oromiyaa/Oromia.
  return stripAffixes(value);
}

/**
 * Pre-tokenised view of an entry. The corpus is scored on every request, so
 * tokenising 20 MB of text per query is the difference between 5 ms and 500 ms.
 */
interface IndexedEntry extends LocalEntry {
  titleTokens: Set<string>;
  keywordTokens: Set<string>;
  categoryTokens: Set<string>;
  contentTokens: Set<string>;
}

function indexEntry(entry: LocalEntry): IndexedEntry {
  return {
    ...entry,
    titleTokens: new Set(tokenize(entry.title)),
    keywordTokens: new Set(entry.keywords.flatMap((keyword) => tokenize(keyword))),
    categoryTokens: new Set(tokenize(entry.category)),
    contentTokens: new Set(tokenize(entry.content)),
  };
}

let cache: { loadedAt: number; dir: string; entries: IndexedEntry[] } | null = null;

/**
 * Every token in the corpus, bucketed by first character. Query tokens that miss
 * exactly are matched against the nearest bucket entry, so a spelling variant
 * costs one comparison pass instead of a corpus scan.
 */
let vocabulary = new Set<string>();
let vocabularyByInitial = new Map<string, string[]>();
const FUZZY_WEIGHT = 0.75;
const MAX_FUZZY_CANDIDATES = 4000;

function buildVocabulary(entries: IndexedEntry[]): void {
  vocabulary = new Set();
  vocabularyByInitial = new Map();
  for (const entry of entries) {
    for (const set of [entry.titleTokens, entry.keywordTokens, entry.categoryTokens, entry.contentTokens]) {
      for (const token of set) {
        if (vocabulary.has(token)) continue;
        vocabulary.add(token);
        const initial = token[0] ?? "";
        const bucket = vocabularyByInitial.get(initial);
        if (bucket) bucket.push(token);
        else vocabularyByInitial.set(initial, [token]);
      }
    }
  }
}

/** Levenshtein distance, abandoned once it exceeds `max`. */
function boundedDistance(a: string, b: string, max: number): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const value = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + cost);
      current.push(value);
      if (value < rowMin) rowMin = value;
    }
    if (rowMin > max) return max + 1;
    previous = current;
  }
  return previous[b.length]!;
}

function nearestVocabularyToken(token: string): string | null {
  const bucket = vocabularyByInitial.get(token[0] ?? "");
  if (!bucket) return null;
  const max = token.length <= 5 ? 1 : 2;
  let best: string | null = null;
  let bestDistance = max + 1;
  const limit = Math.min(bucket.length, MAX_FUZZY_CANDIDATES);
  for (let index = 0; index < limit; index += 1) {
    const candidate = bucket[index]!;
    if (Math.abs(candidate.length - token.length) > max) continue;
    const distance = boundedDistance(token, candidate, max);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = candidate;
      if (distance === 0) break;
    }
  }
  return best;
}

/** Exact tokens keep full weight; fuzzy ones are discounted so they never outrank a real match. */
export function expandQueryTokens(tokens: string[]): Map<string, number> {
  const weights = new Map<string, number>();
  for (const token of tokens) {
    if (vocabulary.has(token)) {
      weights.set(token, 1);
      continue;
    }
    const nearest = nearestVocabularyToken(token);
    if (nearest && !weights.has(nearest)) {
      weights.set(nearest, FUZZY_WEIGHT);
    }
  }
  return weights;
}

export function knowledgeDir(): string {
  return resolve(process.env.MINCH_BUILTIN_KNOWLEDGE_DIR?.trim() || "knowledge");
}

export function tokenize(text: string): string[] {
  // NFC first: Amharic text from different keyboards can arrive decomposed.
  const tokens: string[] = [];
  const seen = new Set<string>();
  // Apostrophes are dropped before splitting: "fa'a" is one word, not "fa"+"a".
  const cleaned = text.normalize("NFC").toLowerCase().replace(/[’'ʼ`]/g, "");
  for (const raw of cleaned.split(/[^\p{L}\p{N}]+/u)) {
    const bare = raw.trim();
    if (bare.length < 2 || STOPWORDS.has(bare)) {
      continue;
    }
    const token = normalizeToken(bare);
    if (token.length < 2 || STOPWORDS.has(token) || seen.has(token)) {
      continue;
    }
    seen.add(token);
    tokens.push(token);
  }
  return tokens;
}

function parseJsonl(contents: string, source: string): LocalEntry[] {
  const entries: LocalEntry[] = [];
  for (const line of contents.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      const title = String(parsed.title ?? "").trim();
      const content = String(parsed.content ?? "").trim();
      if (!title || !content) {
        continue;
      }
      const keywords = Array.isArray(parsed.keywords)
        ? parsed.keywords.map((keyword) => String(keyword))
        : String(parsed.keywords ?? "")
            .split(",")
            .map((keyword) => keyword.trim())
            .filter(Boolean);
      entries.push({
        id: String(parsed.id ?? `${source}:${entries.length}`),
        category: String(parsed.category ?? "general"),
        language: String(parsed.language ?? "auto"),
        title,
        keywords,
        content,
        source,
      });
    } catch {
      // A malformed line must not take the whole knowledge base down.
    }
  }
  return entries;
}

/**
 * Shards live both at the root (`ethiopia-seed.jsonl`) and in subdirectories
 * (`generated/wiki-am-000.jsonl`). Reading only the root silently shipped an API
 * that answered from 14 entries while the manifest advertised 11,536.
 */
async function listShardFiles(dir: string, depth = 2): Promise<string[]> {
  let dirents;
  try {
    dirents = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const files: string[] = [];
  for (const dirent of dirents.sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(dir, dirent.name);
    if (dirent.isDirectory()) {
      if (depth > 1) {
        files.push(...(await listShardFiles(path, depth - 1)));
      }
      continue;
    }
    if (dirent.isFile() && (dirent.name.endsWith(".jsonl") || dirent.name.endsWith(".json"))) {
      files.push(path);
    }
  }
  return files;
}

export async function loadLocalKnowledge(force = false): Promise<IndexedEntry[]> {
  const dir = knowledgeDir();
  if (!force && cache && cache.dir === dir && Date.now() - cache.loadedAt < CACHE_TTL_MS) {
    return cache.entries;
  }

  const entries: LocalEntry[] = [];
  for (const path of await listShardFiles(dir)) {
    const name = path.slice(dir.length + 1);
    try {
      const contents = await readFile(path, "utf8");
      if (name.endsWith(".json")) {
        const parsed = JSON.parse(contents) as unknown;
        const list = Array.isArray(parsed) ? parsed : [parsed];
        entries.push(...parseJsonl(list.map((item) => JSON.stringify(item)).join("\n"), name));
      } else {
        entries.push(...parseJsonl(contents, name));
      }
    } catch {
      // Skip unreadable shards rather than failing the request.
    }
  }

  const indexed = entries.map(indexEntry);
  buildVocabulary(indexed);
  cache = { loadedAt: Date.now(), dir, entries: indexed };
  return indexed;
}

/** Drops the index sets so hits serialise as plain knowledge entries. */
function toLocalEntry(entry: IndexedEntry): LocalEntry {
  return {
    id: entry.id,
    category: entry.category,
    language: entry.language,
    title: entry.title,
    keywords: entry.keywords,
    content: entry.content,
    source: entry.source,
  };
}

function scoreWeights(entry: IndexedEntry, weights: Map<string, number>): number {
  let score = 0;
  for (const [token, weight] of weights) {
    // Best field wins: a token in the title is worth 3, not 3 + 2.5 + 1.
    if (entry.titleTokens.has(token)) score += 3 * weight;
    else if (entry.keywordTokens.has(token)) score += 2.5 * weight;
    else if (entry.categoryTokens.has(token)) score += 1.5 * weight;
    else if (entry.contentTokens.has(token)) score += 1 * weight;
  }
  return score;
}

export function scoreEntry(entry: LocalEntry | IndexedEntry, tokens: string[]): number {
  if (tokens.length === 0) {
    return 0;
  }
  const indexed = "titleTokens" in entry ? entry : indexEntry(entry);
  return scoreWeights(indexed, new Map(tokens.map((token) => [normalizeToken(token), 1])));
}

export interface SearchOptions {
  limit?: number;
  language?: string;
  minScore?: number;
}

export async function searchLocalKnowledge(query: string, options: SearchOptions = {}): Promise<LocalHit[]> {
  const { limit = 4, language = "auto" } = options;
  const entries = await loadLocalKnowledge();
  if (entries.length === 0) {
    return [];
  }
  const queryTokens = tokenize(query);
  const weights = expandQueryTokens(queryTokens);
  if (weights.size === 0) {
    return [];
  }
  // Once the question words are gone a short question can be a single term
  // ("Oromiyaa maal fa'a?" -> "oromiyaa"), so a two-unit bar would reject every
  // hit it can possibly produce.
  const minScore = options.minScore ?? (queryTokens.length <= 1 ? 0.75 : 2);
  const hits: LocalHit[] = [];
  for (const entry of entries) {
    if (language !== "auto" && entry.language !== "auto" && entry.language !== language) {
      continue;
    }
    const score = scoreWeights(entry, weights);
    if (score >= minScore) {
      let titleMatches = 0;
      for (const token of weights.keys()) {
        if (entry.titleTokens.has(token)) titleMatches += 1;
      }
      hits.push({ ...toLocalEntry(entry), score, coverage: weights.size === 0 ? 0 : titleMatches / weights.size });
    }
  }
  hits.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
  return hits.slice(0, limit);
}

/** Extractive answer: the top passages, attributed. Never invented. */
export function buildKnowledgeAnswer(hits: LocalHit[]): string {
  return hits
    .map((hit) => {
      const body = hit.content.slice(0, MAX_CONTENT_PER_HIT).trim();
      return `**${hit.title}**\n${body}`;
    })
    .join("\n\n");
}

export function formatKnowledgeContext(hits: LocalHit[]): string {
  if (hits.length === 0) {
    return "";
  }
  return [
    "Ground every factual claim in the passages below. If they do not cover the question, say so plainly instead of guessing.",
    "",
    ...hits.map((hit, index) => `[${index + 1}] ${hit.title} (${hit.category})\n${hit.content.slice(0, MAX_CONTENT_PER_HIT)}`),
  ].join("\n\n");
}

/** Test-only cache reset. */
export function resetKnowledgeCache(): void {
  cache = null;
}

export interface TopicSuggestion {
  id: string;
  title: string;
  language: string;
  category: string;
  score: number;
}

function trigrams(value: string): Set<string> {
  const compact = ` ${value.toLowerCase().replace(/[’'ʼ`]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
  const grams = new Set<string>();
  for (let index = 0; index + 3 <= compact.length; index += 1) {
    grams.add(compact.slice(index, index + 3));
  }
  return grams;
}

/**
 * Closest articles by character trigram overlap, for questions that do not clear
 * the answer threshold. Deliberately cheap and unindexed: this runs only on the
 * no-match path, where a few tens of milliseconds are acceptable.
 */
export async function suggestLocalTopics(query: string, limit = 3): Promise<TopicSuggestion[]> {
  const entries = await loadLocalKnowledge();
  const queryGrams = trigrams(query);
  if (entries.length === 0 || queryGrams.size === 0) {
    return [];
  }
  const scored: Array<{ entry: IndexedEntry; similarity: number }> = [];
  for (const entry of entries) {
    const grams = trigrams(`${entry.title} ${entry.keywords.join(" ")}`);
    if (grams.size === 0) {
      continue;
    }
    let shared = 0;
    for (const gram of grams) {
      if (queryGrams.has(gram)) shared += 1;
    }
    if (shared === 0) {
      continue;
    }
    // Coverage of the query, not Jaccard: a two-word title can never cover a
    // ten-word question, and Jaccard would reject every real suggestion.
    const similarity = shared / queryGrams.size;
    if (shared >= 3 && similarity >= 0.15) {
      scored.push({ entry, similarity });
    }
  }
  scored.sort((a, b) => b.similarity - a.similarity);
  return scored.slice(0, limit).map(({ entry, similarity }) => ({
    id: entry.id,
    title: entry.title,
    language: entry.language,
    category: entry.category,
    score: Number(similarity.toFixed(3)),
  }));
}

const NO_MATCH_TEXT: Record<string, { body: string; suggestions: string; none: string }> = {
  en: {
    body: "I do not have a verified offline entry for this yet, so I will not guess. The question has been logged so it can be added to the knowledge packs.",
    suggestions: "Closest topics I do have:",
    none: "",
  },
  am: {
    body: "ለዚህ ጥያቄ የተረጋገጠ የእውቀት መረጃ አልተገኘም፤ ስለዚህ አልገምትም። ጥያቄው ተመዝግቦ ወደ እውቀት ጥቅሎች እንዲጨመር ተደርጓል።",
    suggestions: "በቅርብ የሚዛመዱ ርዕሶች፦",
    none: "",
  },
  om: {
    body: "Gaaffii kanaaf ragaa beekumsaa mirkanaa'e hin qabu, kanaaf hin tilmaamu. Gaaffiin galmeeffameera; beekumsi dabalataa akka ida'amuuf.",
    suggestions: "Mata-dureewwan dhihoo:",
    none: "",
  },
  ti: {
    body: "ንዚ ሕቶ ዝተረጋገጸ ናይ ፍልጠት መረዳእታ የብለይን፤ ስለዚ ኣይግምትን። እቲ ሕቶ ተመዝጊቡ ኣሎ።",
    suggestions: "ቀረባ ዝኾኑ ኣርእስቲ፦",
    none: "",
  },
};

/** Answer for a question the packs cannot cover, in the language that was asked. */
export function buildNoMatchAnswer(language: string, suggestions: TopicSuggestion[]): string {
  const copy = NO_MATCH_TEXT[language] ?? NO_MATCH_TEXT.en!;
  const lines = [copy.body];
  if (suggestions.length > 0) {
    lines.push("", copy.suggestions);
    for (const suggestion of suggestions) {
      lines.push(`- ${suggestion.title}`);
    }
  }
  return lines.join("\n");
}
