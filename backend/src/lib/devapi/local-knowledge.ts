/**
 * Offline knowledge retrieval for the developer API.
 *
 * Deliberately not embedding-based: `knowledge/` JSONL shards are scored by
 * token overlap so grounding works with no database, no model and no network.
 * That is what lets the API answer when the GPU nodes are down.
 */

import { createHash } from "node:crypto";
import { readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { deserialize, serialize } from "node:v8";

import { isCourtesyWord } from "@/lib/devapi/text";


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
  /** IDF-weighted share of the query's terms found in this entry's title (0-1). */
  coverage?: number;
  /** Whether the question's most distinctive term appears in the title. */
  keyMatched?: boolean;
}

const CACHE_TTL_MS = 60_000;
const MAX_CONTENT_PER_HIT = 1200;
/**
 * Question words and copulas carry no retrieval signal in any of the three
 * languages, and left in place they dilute the score of the words that do.
 */
const STOPWORDS = new Set([
  // English. "you" belongs here: "Who are you?" reduced to ["you"] and matched
  // a Sesame Street article with full title coverage.
  "the", "and", "for", "what", "who", "when", "where", "how", "why", "is", "are",
  "of", "to", "in", "on", "a", "an", "do", "does", "with", "about", "tell", "me",
  "you", "your", "yours", "i", "my", "mine", "we", "our", "us", "they", "them",
  "their", "he", "she", "his", "her", "it", "its", "this", "that", "these", "those",
  "there", "here", "can", "could", "should", "would", "will", "shall", "may",
  "might", "must", "be", "been", "being", "am", "was", "were", "has", "have",
  "did", "done", "not", "no", "yes", "hi", "hello", "hey", "please", "thanks",
  "thank", "minch", "ai", "assistant",
  // Amharic
  "ምን", "ምንድን", "ማን", "ነው", "ናት", "ናቸው", "የት", "ወዴት", "መቼ", "ለምን", "እንዴት", "ስንት",
  "እነማን", "ይህ", "ይህች", "ያ", "ይህን", "እና", "ወይም", "ግን", "እባክህ", "እባክሽ", "እባክዎ", "ስለ",
  "ስምህ", "ስምሽ", "ስሜ", "አንተ", "አንቺ", "እርስዎ", "እኔ",
  "እንደ", "ነኝ", "ነህ", "ነሽ", "አለ", "አለች", "አሉ", "ምነው", "እንዳችሁ",
  // Tigrinya
  "መን", "ሽምካ", "ሽምኪ", "ኢኻ", "ኢኺ",
  // Afaan Oromoo (apostrophes are stripped before lookup, so keep both forms)
  "maal", "maali", "maaliif", "fa'a", "faa", "eenyu", "eessa", "yoom", "akkam",
  "akkamitti", "meeqa", "kana", "sana", "fi", "yookaan", "garuu", "waa'ee", "waaee",
  "keessa", "irra", "jira", "ta'a", "taa", "kan", "isa", "isheen", "ani", "ati",
  "maqaa", "maqaan", "kee",
  "nuti", "isaan", "hin", "miti", "jedhu", "jedha", "of",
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
// The frequency map doubles as the vocabulary: every token in the corpus is a
// key, so no second structure has to be built on load.
let documentFrequency = new Map<string, number>();
let vocabularyByInitial: Map<string, string[]> | null = null;
let corpusSize = 0;
const FUZZY_WEIGHT = 0.75;
const MAX_FUZZY_CANDIDATES = 4000;

function setDocumentFrequency(frequencies: Map<string, number>, size: number): void {
  documentFrequency = frequencies;
  corpusSize = size;
  vocabularyByInitial = null;
}

/** BM25-style inverse document frequency: "world" outweighs "cup". */
function idf(token: string): number {
  const df = documentFrequency.get(token) ?? 0;
  return Math.log(1 + (corpusSize - df + 0.5) / (df + 0.5));
}

function buildVocabulary(entries: IndexedEntry[]): void {
  const tokens = new Set<string>();
  const frequencies = new Map<string, number>();
  for (const entry of entries) {
    const seen = new Set<string>();
    for (const set of [entry.titleTokens, entry.keywordTokens, entry.categoryTokens, entry.contentTokens]) {
      for (const token of set) seen.add(token);
    }
    for (const token of seen) {
      frequencies.set(token, (frequencies.get(token) ?? 0) + 1);
    }
  }
  for (const entry of entries) {
    for (const set of [entry.titleTokens, entry.keywordTokens, entry.categoryTokens, entry.contentTokens]) {
      for (const token of set) {
        tokens.add(token);
      }
    }
  }
  setDocumentFrequency(frequencies, entries.length);
}

/** Buckets are built on the first fuzzy miss, not on every cold start. */
function buckets(): Map<string, string[]> {
  if (vocabularyByInitial) {
    return vocabularyByInitial;
  }
  const built = new Map<string, string[]>();
  for (const token of documentFrequency.keys()) {
    const initial = token[0] ?? "";
    const bucket = built.get(initial);
    if (bucket) bucket.push(token);
    else built.set(initial, [token]);
  }
  vocabularyByInitial = built;
  return built;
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
  const bucket = buckets().get(token[0] ?? "");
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
interface SynonymIndex {
  /** token -> every form of the same concept in any supported language */
  equivalents: Map<string, string[]>;
}

const synonymCache = new Map<string, SynonymIndex>();
const EMPTY_SYNONYMS: SynonymIndex = { equivalents: new Map() };

async function loadSynonyms(dir: string): Promise<SynonymIndex> {
  const cached = synonymCache.get(dir);
  if (cached) {
    return cached;
  }
  let rows: Array<Record<string, unknown>>;
  try {
    const parsed = JSON.parse(await readFile(join(dir, SYNONYM_FILE), "utf8")) as unknown;
    rows = Array.isArray(parsed) ? (parsed as Array<Record<string, unknown>>) : [];
  } catch {
    synonymCache.set(dir, EMPTY_SYNONYMS);
    return EMPTY_SYNONYMS;
  }
  const equivalents = new Map<string, string[]>();
  for (const row of rows) {
    const forms = new Set<string>();
    for (const [key, value] of Object.entries(row)) {
      if (key === "concept" || !Array.isArray(value)) continue;
      for (const form of value) {
        for (const token of tokenize(String(form))) forms.add(token);
      }
    }
    for (const token of forms) {
      const list = equivalents.get(token) ?? [];
      for (const other of forms) {
        if (other !== token && !list.includes(other)) list.push(other);
      }
      equivalents.set(token, list);
    }
  }
  const index: SynonymIndex = { equivalents };
  synonymCache.set(dir, index);
  return index;
}

/**
 * Bridges a question into other languages: "buna" (om) also reaches ቡና (am) and
 * "coffee" (en). Weighted below an exact hit so a native match always wins.
 */
function addSynonyms(
  weights: Map<string, number>,
  queryTokens: string[],
  synonyms: SynonymIndex,
): void {
  // Query tokens too, not just resolved weights: a word absent from the corpus
  // vocabulary ("buna") has no weight yet is exactly what needs bridging.
  for (const token of [...weights.keys(), ...queryTokens]) {
    const weight = (weights.get(token) ?? 1) * SYNONYM_WEIGHT;
    for (const equivalent of synonyms.equivalents.get(token) ?? []) {
      if (!weights.has(equivalent)) {
        weights.set(equivalent, weight);
      }
    }
  }
}

function tokenInTitle(entry: IndexedEntry, token: string, synonyms: SynonymIndex): boolean {
  if (entry.titleTokens.has(token)) {
    return true;
  }
  const candidates = [nearestVocabularyToken(token), ...(synonyms.equivalents.get(token) ?? [])];
  return candidates.some((candidate) => candidate !== null && entry.titleTokens.has(candidate));
}

/**
 * Share of the *asked* terms this entry's title covers, directly or by bridge,
 * weighted by how distinctive each term is. A bare "2018" must not carry a
 * question the way "world" does.
 */
function coverageOf(entry: IndexedEntry, queryTokens: string[], synonyms: SynonymIndex): number {
  if (queryTokens.length === 0) {
    return 0;
  }
  let matched = 0;
  let total = 0;
  for (const token of queryTokens) {
    const weight = idf(token);
    total += weight;
    if (tokenInTitle(entry, token, synonyms)) {
      matched += weight;
    }
  }
  return total === 0 ? 0 : matched / total;
}

/** The question's most distinctive term must appear, or the hit is coincidence. */
function keyTermMatched(entry: IndexedEntry, queryTokens: string[], synonyms: SynonymIndex): boolean {
  let key: string | null = null;
  let best = -1;
  for (const token of queryTokens) {
    const weight = idf(token);
    if (weight > best) {
      best = weight;
      key = token;
    }
  }
  return key === null ? false : tokenInTitle(entry, key, synonyms);
}

export function expandQueryTokens(tokens: string[]): Map<string, number> {
  const weights = new Map<string, number>();
  for (const token of tokens) {
    if (documentFrequency.has(token)) {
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

// Uncompressed: gzip costs ~210 ms per cold start, the file is ~56 MB at 28k entries.
import { learnedVersion, loadLearnedEntries } from "@/lib/devapi/learned";

const INDEX_FILE = "knowledge-index.bin";
const INDEX_VERSION = 1;
const SYNONYM_FILE = "synonyms.json";
const SYNONYM_WEIGHT = 0.85;

interface SerializedIndex {
  version: number;
  builtAt: string;
  signature: string;
  documentFrequency: Map<string, number>;
  entries: IndexedEntry[];
}

/**
 * The index ships next to the shards it describes (`knowledge/generated/`), so a
 * deploy that replaces the corpus also replaces the index. Flat directories used
 * by tests keep working.
 */
async function indexPath(dir: string): Promise<string> {
  const generated = join(dir, "generated");
  try {
    if ((await stat(generated)).isDirectory()) {
      return join(generated, INDEX_FILE);
    }
  } catch {
    // No generated/ directory: fall back to the root.
  }
  return join(dir, INDEX_FILE);
}

/** Cheap fingerprint of the shards, so a stale index is detected, not trusted. */
function signatureOf(files: Array<{ name: string; size: number }>): string {
  const digest = createHash("sha1");
  for (const file of [...files].sort((a, b) => a.name.localeCompare(b.name))) {
    digest.update(`${file.name}:${file.size}|`);
  }
  return digest.digest("hex");
}

async function shardFiles(dir: string): Promise<Array<{ path: string; name: string; size: number }>> {
  const described: Array<{ path: string; name: string; size: number }> = [];
  for (const path of await listShardFiles(dir)) {
    if (path.endsWith(INDEX_FILE) || path.endsWith(SYNONYM_FILE)) continue;
    try {
      const info = await stat(path);
      described.push({ path, name: path.slice(dir.length + 1), size: info.size });
    } catch {
      // A shard that vanished between listing and stat is simply skipped.
    }
  }
  return described;
}

async function readShards(dir: string): Promise<LocalEntry[]> {
  const entries: LocalEntry[] = [];
  for (const file of await shardFiles(dir)) {
    try {
      const contents = await readFile(file.path, "utf8");
      if (file.name.endsWith(".json")) {
        const parsed = JSON.parse(contents) as unknown;
        const list = Array.isArray(parsed) ? parsed : [parsed];
        entries.push(...parseJsonl(list.map((item) => JSON.stringify(item)).join("\n"), file.name));
      } else {
        entries.push(...parseJsonl(contents, file.name));
      }
    } catch {
      // Skip unreadable shards rather than failing the request.
    }
  }
  return entries;
}

/**
 * The serialised index exists because rebuilding it costs ~1.2 s per cold start:
 * tokenising every shard, then bucketing the vocabulary. Written by
 * `npm run knowledge:index`.
 */
async function readIndex(dir: string): Promise<{ entries: IndexedEntry[]; frequencies: Map<string, number> } | null> {
  let raw: Buffer;
  try {
    raw = await readFile(await indexPath(dir));
  } catch {
    return null;
  }
  let parsed: SerializedIndex;
  try {
    // v8's format keeps the token Sets intact and parses far faster than JSON.
    // It is tied to the Node major version, so any mismatch falls back to shards.
    parsed = deserialize(raw) as SerializedIndex;
  } catch {
    return null;
  }
  if (parsed?.version !== INDEX_VERSION || !Array.isArray(parsed.entries)) {
    return null;
  }
  if (parsed.signature !== signatureOf(await shardFiles(dir))) {
    return null;
  }
  return { entries: parsed.entries, frequencies: parsed.documentFrequency ?? new Map() };
}

export type KnowledgeSource = "index" | "shards";

let lastSource: KnowledgeSource | null = null;

/** Which path the last load took; surfaced by /api/health. */
export function knowledgeLoadSource(): KnowledgeSource | null {
  return lastSource;
}

/** Serialises the shards into a ready-to-query index next to them. */
export async function buildKnowledgeIndex(
  dir = knowledgeDir(),
): Promise<{ path: string; entries: number; bytes: number; ms: number }> {
  const started = Date.now();
  const files = await shardFiles(dir);
  const indexed = (await readShards(dir)).map(indexEntry);
  buildVocabulary(indexed);
  const payload: SerializedIndex = {
    version: INDEX_VERSION,
    builtAt: new Date().toISOString(),
    signature: signatureOf(files),
    documentFrequency,
    entries: indexed,
  };
  const path = await indexPath(dir);
  const body = serialize(payload);
  await writeFile(path, body);
  cache = null;
  return { path, entries: indexed.length, bytes: body.length, ms: Date.now() - started };
}

export async function loadLocalKnowledge(force = false): Promise<IndexedEntry[]> {
  const dir = knowledgeDir();
  if (!force && cache && cache.dir === dir && Date.now() - cache.loadedAt < CACHE_TTL_MS) {
    return cache.entries;
  }

  const fromIndex = await readIndex(dir);
  if (fromIndex) {
    setDocumentFrequency(fromIndex.frequencies, fromIndex.entries.length);
    lastSource = "index";
    cache = { loadedAt: Date.now(), dir, entries: fromIndex.entries };
    return fromIndex.entries;
  }

  const indexed = (await readShards(dir)).map(indexEntry);
  buildVocabulary(indexed);
  lastSource = "shards";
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

/**
 * The corpus the search actually sees: shards plus answers taught through the
 * portal. Taught entries go first so an editor's answer outranks a Wikipedia
 * paragraph on the same title, and their vocabulary is folded into the document
 * frequencies once per learned-cache generation.
 */
let mergedFor = -1;

async function searchEntries(): Promise<IndexedEntry[]> {
  const base = await loadLocalKnowledge();
  const learned = await loadLearnedEntries();
  if (learned.length === 0) {
    return base;
  }
  const indexed = learned.map((entry) => indexEntry(entry));
  if (mergedFor !== learnedVersion()) {
    const seen = new Set<string>();
    for (const entry of indexed) {
      for (const set of [entry.titleTokens, entry.keywordTokens, entry.categoryTokens, entry.contentTokens]) {
        for (const token of set) {
          if (seen.has(`${entry.id}|${token}`)) continue;
          seen.add(`${entry.id}|${token}`);
          documentFrequency.set(token, (documentFrequency.get(token) ?? 0) + 1);
        }
      }
    }
    mergedFor = learnedVersion();
  }
  return [...indexed, ...base];
}

export async function searchLocalKnowledge(query: string, options: SearchOptions = {}): Promise<LocalHit[]> {
  const { limit = 4, language = "auto" } = options;
  const entries = await searchEntries();
  if (entries.length === 0) {
    return [];
  }
  const rawTokens = tokenize(query);
  // "ሰላም! ስምህ ማን ነው?" is a greeting plus a question. Keeping the greeting as a
  // search term ranked ፍኖተ ሰላም (a town) above the coffee articles asked for.
  const contentTokens = rawTokens.filter((token) => !isCourtesyWord(token));
  const queryTokens = contentTokens.length > 0 ? contentTokens : rawTokens;
  const weights = expandQueryTokens(queryTokens);
  const synonyms = await loadSynonyms(knowledgeDir());
  addSynonyms(weights, queryTokens, synonyms);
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
      hits.push({
        ...toLocalEntry(entry),
        score,
        coverage: coverageOf(entry, queryTokens, synonyms),
        keyMatched: keyTermMatched(entry, queryTokens, synonyms),
      });
    }
  }
  hits.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
  if (hits.length === 0 && language !== "auto") {
    // Nothing in the asked language: bridge rather than answer nothing. The
    // caller reports which language the answer actually came from.
    return searchLocalKnowledge(query, { ...options, language: "auto" });
  }
  return hits.slice(0, limit);
}

/**
 * Wikipedia scrapes carry citation debris: "reference 1 http://… Archived ማርች
 * 20, 2015 at the Wayback Machine", bare URLs, "[3]". None of it belongs in an
 * answer or in a prompt, so it is removed at render time.
 */
const CITATION_NOISE: Array<[RegExp, string]> = [
  [/\breference\s*\d+\b.*$/gimu, " "],
  [/\bArchived\b[^\n]*?Wayback Machine\b[^\n]*/giu, " "],
  [/\bRetrieved\b[^.\n]*/giu, " "],
  [/\(?\s*https?:\/\/\S+\s*\)?/gu, " "],
  [/\[\s*\d+\s*\]/gu, " "],
];

export function cleanPassage(text: string): string {
  let cleaned = text;
  for (const [pattern, replacement] of CITATION_NOISE) {
    cleaned = cleaned.replace(pattern, replacement);
  }
  return cleaned
    .replace(/[ \t]+/gu, " ")
    .replace(/\s+([.,;:!?።፣])/gu, "$1")
    .replace(/^[\s,;:.፣።-]+/u, "")
    .replace(/\s{2,}/gu, " ")
    .trim();
}

/** Extractive answer: the top passages, attributed. Never invented. */
export function buildKnowledgeAnswer(hits: LocalHit[]): string {
  return hits
    .map((hit) => {
      const body = cleanPassage(hit.content.slice(0, MAX_CONTENT_PER_HIT));
      return body ? `**${hit.title}**\n${body}` : `**${hit.title}**`;
    })
    .join("\n\n");
}

function clipToBudget(text: string, budget: number): string {
  if (budget <= 0) return "";
  if (text.length <= budget) return text;
  const cut = text.slice(0, budget);
  const boundary = cut.lastIndexOf(" ");
  return `${(boundary > budget * 0.6 ? cut.slice(0, boundary) : cut).trimEnd()}…`;
}

export function formatKnowledgeContext(hits: LocalHit[], maxChars = 2000): string {
  if (hits.length === 0) {
    return "";
  }
  const passages: string[] = [];
  let remaining = maxChars;
  for (const [index, hit] of hits.entries()) {
    if (remaining <= 0) break;
    const body = clipToBudget(cleanPassage(hit.content), Math.min(MAX_CONTENT_PER_HIT, remaining));
    if (!body) break;
    passages.push(`[${index + 1}] ${hit.title} (${hit.category})\n${body}`);
    remaining -= body.length;
  }
  return [
    "Ground every factual claim in the passages below. If they do not cover the question, say so plainly instead of guessing.",
    "",
    ...passages,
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
  const queryWords = await queryWordsOf(query);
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
    // Trigram overlap alone matches unrelated biographies; require a shared word
    // unless the strings are nearly identical (a misspelling of the title).
    const related = similarity >= 0.6 || sharesWord(queryWords, `${entry.title} ${entry.keywords.join(" ")}`);
    if (shared >= 3 && similarity >= 0.35 && related) {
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

const LANGUAGE_NAMES: Record<string, Record<string, string>> = {
  en: { en: "English", am: "Amharic", om: "Afaan Oromoo", ti: "Tigrinya" },
  am: { en: "እንግሊዝኛ", am: "አማርኛ", om: "አፋን ኦሮሞ", ti: "ትግርኛ" },
  om: { en: "Ingiliffa", am: "Amaariffa", om: "Afaan Oromoo", ti: "Tigiriffa" },
  ti: { en: "እንግሊዝኛ", am: "ኣምሓርኛ", om: "ኣፋን ኦሮሞ", ti: "ትግርኛ" },
};

/** Tells the reader the answer is quoted from another language's entry. */
export function buildCrossLanguageNote(queryLanguage: string, answerLanguage: string): string {
  const query = LANGUAGE_NAMES[queryLanguage] ? queryLanguage : "en";
  const answer = LANGUAGE_NAMES[query]?.[answerLanguage] ?? answerLanguage;
  switch (query) {
    case "am":
      return `ይህ መልስ ከ${answer} መዝገብ የተገኘ ነው።`;
    case "om":
      return `Deebiin kun galmee ${answer} irraa argame.`;
    case "ti":
      return `እዚ መልሲ ካብ ${answer} መዝገብ እዩ።`;
    default:
      return `This answer comes from an ${answer} entry.`;
  }
}

/** Minimum title coverage before a partial hit is worth showing as a suggestion. */
export const MIN_SUGGESTION_COVERAGE = 0.34;
/** A suggestion has to share a real word, not just a year or a two-letter token. */
const SUGGESTION_WORD_MIN = 3;

/**
 * Words that make a suggestion honest: alphabetic, long enough to mean something,
 * and never a bare year. "Who won the 2018 World Cup?" used to be answered with
 * a 2018 U-20 tournament because "2018" was the only shared token.
 */
function significantWords(tokens: string[]): string[] {
  return tokens.filter((token) => token.length >= SUGGESTION_WORD_MIN && /\p{L}/u.test(token));
}

function sharesWord(queryWords: string[], text: string): boolean {
  if (queryWords.length === 0) {
    return false;
  }
  const words = new Set(tokenize(text));
  return queryWords.some((word) => words.has(word));
}

/**
 * Words a suggestion may be justified by. Deliberately not `expandQueryTokens`:
 * that filters to the corpus vocabulary, which is empty until the shards load,
 * and would make the gate depend on whether the index happened to be warm.
 * Synonyms are included so a cross-language question can still suggest the
 * English article that answers it.
 */
async function queryWordsOf(query: string): Promise<string[]> {
  const tokens = tokenize(query);
  const weights = new Map<string, number>(tokens.map((token) => [token, 1]));
  try {
    addSynonyms(weights, tokens, await loadSynonyms(knowledgeDir()));
  } catch {
    // Synonyms are optional; the literal words still gate the suggestion.
  }
  return significantWords([...weights.keys()]);
}

/**
 * Partial hits worth showing on the no-match path. A hit qualifies only when its
 * title covers enough of the question *and* shares a real word with it; the rest
 * is noise (bare years, unrelated biographies) and returns an empty list.
 */
export async function suggestFromHits(hits: LocalHit[], query: string, limit = 3): Promise<TopicSuggestion[]> {
  const queryWords = await queryWordsOf(query);
  if (queryWords.length === 0) {
    return [];
  }
  return hits
    .filter((hit) => (hit.coverage ?? 0) >= MIN_SUGGESTION_COVERAGE)
    .filter((hit) => sharesWord(queryWords, hit.title))
    .slice(0, limit)
    .map(({ id, title, language, category, score }) => ({
      id,
      title,
      language,
      category,
      score: Number(score.toFixed(2)),
    }));
}
