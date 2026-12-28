/**
 * Answers a human wrote in the /teach portal.
 *
 * Unanswered questions already land in R2 under `memory/unanswered/`; the portal
 * turns one of them into a citable entry under `memory/learned/`, one object per
 * entry (R2 has no append). The search path merges these entries into the live
 * index on the next request, so a taught answer is answerable within seconds
 * without a redeploy, and the learned pack is republished for the record.
 */
import { sha256Hex } from "@/lib/r2-storage";
import {
  deleteR2Object,
  getR2Object,
  listR2Objects,
  putR2Object,
  r2Configured,
} from "@/lib/r2-storage";
import { readManifest, storePack, writeManifest } from "@/lib/r2-packs";
import type { NormalizedEntry } from "@/lib/pack-normalize";
import { LEARNED_PACK_ID } from "@/lib/devapi/memory";

const LEARNED_PREFIX = "memory/learned/";
const UNANSWERED_PREFIX = "memory/unanswered/";
const RESOLVED_PREFIX = "memory/resolved/";
const CACHE_TTL_MS = 30_000;
const MAX_ANSWER_CHARS = 8_000;

export interface LearnedEntry extends NormalizedEntry {
  /** Required by the search layer's entry shape. */
  source: string;
  learnedAt: string;
  sourceQuestionId?: string;
}

export interface UnansweredItem {
  key: string;
  id: string;
  question: string;
  language: string;
  ts: string;
  suggestions: Array<{ id: string; title: string }>;
}

let cache: { loadedAt: number; entries: LearnedEntry[] } | null = null;
let version = 0;

/** Bumped on every write so the search layer knows its merge is stale. */
export function learnedVersion(): number {
  return version;
}

export function invalidateLearnedCache(): void {
  cache = null;
  version += 1;
}

async function getJson<T>(key: string): Promise<T | null> {
  try {
    const object = await getR2Object(key);
    return object ? (JSON.parse(object.body.toString("utf8")) as T) : null;
  } catch {
    return null;
  }
}

function isLearned(value: unknown): value is LearnedEntry {
  const entry = value as LearnedEntry | null;
  return Boolean(
    entry &&
      typeof entry.id === "string" &&
      typeof entry.title === "string" &&
      typeof entry.content === "string" &&
      Array.isArray(entry.keywords),
  );
}

/** Cached for 30 s: a warm lambda must not list R2 on every question. */
export async function loadLearnedEntries(force = false): Promise<LearnedEntry[]> {
  if (!r2Configured()) {
    return [];
  }
  if (!force && cache && Date.now() - cache.loadedAt < CACHE_TTL_MS) {
    return cache.entries;
  }
  const entries: LearnedEntry[] = [];
  try {
    const objects = await listR2Objects(LEARNED_PREFIX);
    const records = await Promise.all(objects.map((object) => getJson<unknown>(object.key)));
    for (const record of records) {
      if (isLearned(record)) {
        entries.push(record);
      }
    }
  } catch {
    return cache?.entries ?? [];
  }
  cache = { loadedAt: Date.now(), entries };
  return entries;
}

export interface TeachInput {
  question: string;
  answer: string;
  language?: string;
  title?: string;
  sourceQuestionId?: string;
}

/**
 * Stores one taught answer. The id is derived from the question so re-teaching
 * the same question replaces the answer instead of duplicating it.
 */
export async function recordLearnedEntry(input: TeachInput): Promise<LearnedEntry> {
  if (!r2Configured()) {
    throw new Error("R2 is not configured; taught answers need the bucket.");
  }
  const answer = input.answer.trim().slice(0, MAX_ANSWER_CHARS);
  const question = input.question.trim();
  if (answer.length < 20) {
    throw new Error("The answer is too short to be useful (minimum 20 characters).");
  }
  if (question.length < 4) {
    throw new Error("The question is too short.");
  }
  const id = `learned-${sha256Hex(`${question}|${input.language ?? "auto"}`).slice(0, 16)}`;
  const entry: LearnedEntry = {
    id,
    category: "learned",
    language: input.language || "auto",
    title: (input.title?.trim() || question).slice(0, 140),
    keywords: question.split(/\s+/).filter((word) => word.length > 2).slice(0, 10),
    content: answer,
    attribution: "Written by a Minch editor through the /teach portal",
    source: "teach-portal",
    learnedAt: new Date().toISOString(),
    ...(input.sourceQuestionId ? { sourceQuestionId: input.sourceQuestionId } : {}),
  };
  await putR2Object(`${LEARNED_PREFIX}${id}.json`, Buffer.from(JSON.stringify(entry)), "application/json");
  invalidateLearnedCache();
  await publishLearnedPack().catch(() => undefined);
  return entry;
}

/** Republish `memory-learned` so the pack mirrors what the portal has taught. */
export async function publishLearnedPack(): Promise<{ packId: string; count: number } | null> {
  const entries = await loadLearnedEntries(true);
  if (entries.length === 0) {
    return null;
  }
  const pack = await storePack(
    LEARNED_PACK_ID,
    entries.map(({ learnedAt: _learnedAt, sourceQuestionId: _source, ...entry }) => entry),
    { title: "Taught through the /teach portal", language: "auto", gzip: true },
  );
  const manifest = await readManifest();
  const packs = [...(manifest?.packs ?? []).filter((item) => item.id !== LEARNED_PACK_ID), pack];
  await writeManifest({
    version: 1,
    updatedAt: new Date().toISOString(),
    totalEntries: packs.reduce((sum, item) => sum + item.count, 0),
    packs,
  });
  return { packId: LEARNED_PACK_ID, count: pack.count };
}

/** Newest first: the portal is a work queue, not an archive. */
export async function listUnanswered(limit = 100): Promise<UnansweredItem[]> {
  if (!r2Configured()) {
    return [];
  }
  const objects = await listR2Objects(UNANSWERED_PREFIX);
  const items: UnansweredItem[] = [];
  for (const object of objects.slice(-limit * 3)) {
    const record = await getJson<{
      ts?: string;
      messageId?: string;
      question?: string;
      language?: string;
      suggestions?: Array<{ id: string; title: string }>;
    }>(object.key);
    if (!record?.question) continue;
    items.push({
      key: object.key,
      id: record.messageId ?? object.key.split("/").pop()?.replace(/\.json$/, "") ?? object.key,
      question: record.question,
      language: record.language ?? "auto",
      ts: record.ts ?? "",
      suggestions: record.suggestions ?? [],
    });
  }
  items.sort((a, b) => (a.ts < b.ts ? 1 : -1));
  return items.slice(0, limit);
}

/** Marks a question handled and drops it from the queue. */
export async function markUnansweredResolved(id: string, learnedId: string): Promise<boolean> {
  if (!r2Configured() || !id) {
    return false;
  }
  const marker = { resolvedAt: new Date().toISOString(), learnedId };
  let removed = false;
  for (const object of await listR2Objects(UNANSWERED_PREFIX)) {
    if (object.key.endsWith(`/${id}.json`)) {
      await putR2Object(
        `${RESOLVED_PREFIX}${id}.json`,
        Buffer.from(JSON.stringify({ id, ...marker })),
        "application/json",
      ).catch(() => undefined);
      await deleteR2Object(object.key).catch(() => undefined);
      removed = true;
    }
  }
  return removed;
}
