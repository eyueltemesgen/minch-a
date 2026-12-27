/**
 * Conversation memory: the part of "learning" that needs no GPU and no Postgres.
 *
 * Every answered turn is written to R2 as its own object, and ratings are
 * written next to it. Promotion turns positively rated pairs into a `learned`
 * knowledge pack, which devices sync like any other pack — so an answer that
 * satisfied one user becomes a citable passage for the next.
 *
 * One object per record, not one append-only file: R2 has no append and two
 * concurrent lambdas rewriting the same daily file would silently drop writes.
 */
import { sha256Hex } from "@/lib/r2-storage";
import { getR2Object, listR2Objects, putR2Object, r2Configured } from "@/lib/r2-storage";
import type { NormalizedEntry } from "@/lib/pack-normalize";
import { readManifest, storePack, writeManifest } from "@/lib/r2-packs";

const EXCHANGE_PREFIX = "memory/exchanges/";
const RATING_PREFIX = "memory/ratings/";
const UNANSWERED_PREFIX = "memory/unanswered/";
export const LEARNED_PACK_ID = "memory-learned";

export interface ExchangeRecord {
  ts: string;
  messageId: string;
  conversationId: string;
  question: string;
  answer: string;
  provider: string;
  language: string;
}

export interface RatingRecord {
  ts: string;
  messageId: string;
  rating: "up" | "down";
  comment?: string;
}

function dayKey(iso: string): string {
  return iso.slice(0, 10);
}

async function putJson(key: string, value: unknown): Promise<boolean> {
  if (!r2Configured()) return false;
  try {
    await putR2Object(key, Buffer.from(JSON.stringify(value)), "application/json");
    return true;
  } catch (error) {
    console.error("[minch] memory write failed:", (error as Error).message);
    return false;
  }
}

function isExchange(value: unknown): value is ExchangeRecord {
  const record = value as ExchangeRecord | null;
  return Boolean(
    record &&
      typeof record.answer === "string" &&
      typeof record.question === "string" &&
      typeof record.messageId === "string",
  );
}

function isRating(value: unknown): value is RatingRecord {
  const record = value as RatingRecord | null;
  return Boolean(record && (record.rating === "up" || record.rating === "down"));
}

async function getJson<T>(key: string): Promise<T | null> {
  try {
    const object = await getR2Object(key);
    if (!object) return null;
    return JSON.parse(object.body.toString("utf8")) as T;
  } catch {
    return null;
  }
}

export async function recordExchange(record: ExchangeRecord): Promise<boolean> {
  const key = `${EXCHANGE_PREFIX}${dayKey(record.ts)}/${record.messageId}.json`;
  return putJson(key, record);
}

export interface UnansweredRecord {
  ts: string;
  messageId: string;
  conversationId: string;
  question: string;
  language: string;
  suggestions: Array<{ id: string; title: string }>;
}

/**
 * Questions the packs could not answer. This is the demand signal for the next
 * ingestion run: what people actually asked for and we did not have.
 */
export async function recordUnanswered(record: UnansweredRecord): Promise<boolean> {
  const key = `${UNANSWERED_PREFIX}${dayKey(record.ts)}/${record.messageId}.json`;
  return putJson(key, record);
}

export async function recordRating(record: RatingRecord): Promise<boolean> {
  const key = `${RATING_PREFIX}${dayKey(record.ts)}/${record.messageId}.json`;
  return putJson(key, record);
}

const REFUSAL = /could not reach|not covered by|found nothing in|i don't know|አላገኘሁም/i;

export interface PromoteResult {
  promoted: number;
  skipped: number;
  packId?: string;
  totalEntries?: number;
}

/**
 * Turns positively rated exchanges into a knowledge pack.
 *
 * Only thumbs-up survives: an unrated answer might be wrong, and a wrong answer
 * promoted into the corpus would be cited confidently forever. Refusals are
 * filtered for the same reason — they carry no knowledge to reuse.
 */
export async function promoteMemory(options: { limit?: number } = {}): Promise<PromoteResult> {
  if (!r2Configured()) {
    return { promoted: 0, skipped: 0 };
  }
  const limit = Math.max(1, Math.min(options.limit ?? 500, 2000));

  const exchanges = await listR2Objects(EXCHANGE_PREFIX);
  const ratings = await listR2Objects(RATING_PREFIX);
  const ratedUp = new Map<string, RatingRecord>();

  for (const object of ratings) {
    const messageId = object.key.split("/").pop()?.replace(/\.json$/, "");
    if (!messageId) continue;
    const rating = await getJson<unknown>(object.key);
    if (isRating(rating) && rating.rating === "up") ratedUp.set(messageId, rating);
  }

  const entries: NormalizedEntry[] = [];
  let skipped = 0;
  const seen = new Set<string>();

  for (const object of exchanges) {
    if (entries.length >= limit) break;
    const messageId = object.key.split("/").pop()?.replace(/\.json$/, "");
    if (!messageId || !ratedUp.has(messageId)) {
      skipped += 1;
      continue;
    }
    const exchange = await getJson<unknown>(object.key);
    if (!isExchange(exchange)) {
      skipped += 1;
      continue;
    }
    // A one-line cloud answer is still worth keeping; anything shorter is noise.
    if (exchange.answer.length < 60 || exchange.question.length < 8 || REFUSAL.test(exchange.answer)) {
      skipped += 1;
      continue;
    }
    const id = `mem-${sha256Hex(messageId).slice(0, 16)}`;
    if (seen.has(id)) continue;
    seen.add(id);
    entries.push({
      id,
      category: "learned",
      language: exchange.language || "auto",
      title: exchange.question.slice(0, 140),
      keywords: exchange.question.split(/\s+/).filter((word) => word.length > 3).slice(0, 8),
      content: exchange.answer,
      attribution: `Learned from a conversation on ${dayKey(exchange.ts)} (thumbs-up)`,
    });
  }

  if (entries.length === 0) {
    return { promoted: 0, skipped };
  }

  const pack = await storePack(LEARNED_PACK_ID, entries, {
    title: "Learned from conversations",
    language: "auto",
    gzip: true,
  });
  const manifest = await readManifest();
  const packs = [...(manifest?.packs ?? []).filter((item) => item.id !== LEARNED_PACK_ID), pack];
  await writeManifest({
    version: 1,
    updatedAt: new Date().toISOString(),
    totalEntries: packs.reduce((sum, item) => sum + item.count, 0),
    packs,
  });

  return { promoted: entries.length, skipped, packId: LEARNED_PACK_ID, totalEntries: pack.count };
}
