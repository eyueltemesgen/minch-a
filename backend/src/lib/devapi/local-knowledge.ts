/**
 * Offline knowledge retrieval for the developer API.
 *
 * Deliberately not embedding-based: `knowledge/` JSONL shards are scored by
 * token overlap so grounding works with no database, no model and no network.
 * That is what lets the API answer when the GPU nodes are down.
 */

import { readFile, readdir, stat } from "node:fs/promises";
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
}

const CACHE_TTL_MS = 60_000;
const MAX_CONTENT_PER_HIT = 1200;
const STOPWORDS = new Set([
  "the", "and", "for", "what", "who", "when", "where", "how", "why", "is", "are",
  "of", "to", "in", "on", "a", "an", "do", "does", "with", "about", "tell", "me",
]);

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

export function knowledgeDir(): string {
  return resolve(process.env.MINCH_BUILTIN_KNOWLEDGE_DIR?.trim() || "knowledge");
}

export function tokenize(text: string): string[] {
  // NFC first: Amharic text from different keyboards can arrive decomposed.
  return text
    .normalize("NFC")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .map((token) => token.trim())
    .filter((token) => token.length >= 2 && !STOPWORDS.has(token));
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

export async function loadLocalKnowledge(force = false): Promise<IndexedEntry[]> {
  const dir = knowledgeDir();
  if (!force && cache && cache.dir === dir && Date.now() - cache.loadedAt < CACHE_TTL_MS) {
    return cache.entries;
  }

  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    cache = { loadedAt: Date.now(), dir, entries: [] };
    return [];
  }

  const entries: LocalEntry[] = [];
  for (const name of names.sort()) {
    if (!name.endsWith(".jsonl") && !name.endsWith(".json")) {
      continue;
    }
    try {
      const path = join(dir, name);
      const info = await stat(path);
      if (!info.isFile()) {
        continue;
      }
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
  cache = { loadedAt: Date.now(), dir, entries: indexed };
  return indexed;
}

export function scoreEntry(entry: LocalEntry | IndexedEntry, tokens: string[]): number {
  if (tokens.length === 0) {
    return 0;
  }
  const indexed = "titleTokens" in entry ? entry : indexEntry(entry);
  const title = indexed.titleTokens;
  const keywords = indexed.keywordTokens;
  const category = indexed.categoryTokens;
  const content = indexed.contentTokens;

  let score = 0;
  for (const token of tokens) {
    if (title.has(token)) score += 3;
    if (keywords.has(token)) score += 2.5;
    if (category.has(token)) score += 1.5;
    if (content.has(token)) score += 1;
  }
  return score;
}

export interface SearchOptions {
  limit?: number;
  language?: string;
  minScore?: number;
}

export async function searchLocalKnowledge(query: string, options: SearchOptions = {}): Promise<LocalHit[]> {
  const { limit = 4, language = "auto", minScore = 2 } = options;
  const entries = await loadLocalKnowledge();
  if (entries.length === 0) {
    return [];
  }
  const tokens = tokenize(query);
  const hits: LocalHit[] = [];
  for (const entry of entries) {
    if (language !== "auto" && entry.language !== "auto" && entry.language !== language) {
      continue;
    }
    const score = scoreEntry(entry, tokens);
    if (score >= minScore) {
      hits.push({ ...entry, score });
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
