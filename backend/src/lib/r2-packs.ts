/**
 * R2-backed knowledge pack storage: manifest read/write, shard writing and URL
 * resolution. Normalisation lives in `pack-normalize.ts` so it stays testable.
 */

import { gzipSync } from "node:zlib";
import {
  MANIFEST_KEY,
  PACK_PREFIX,
  createR2PresignedGetUrl,
  getR2Object,
  publicUrlFor,
  putR2Object,
  sanitizeR2Key,
  sha256Hex,
} from "@/lib/r2-storage";
import { parseManifest, type Manifest, type ManifestPack, type NormalizedEntry } from "@/lib/pack-normalize";

export type { Manifest, ManifestPack, NormalizedEntry } from "@/lib/pack-normalize";
export {
  nextManifest,
  normalizeEntries,
  packIdFromName,
  parsePackPayload,
  withoutPack,
} from "@/lib/pack-normalize";

export const PRESIGN_SECONDS = 3600;

export async function readManifest(): Promise<Manifest | null> {
  const object = await getR2Object(MANIFEST_KEY);
  if (!object) {
    return null;
  }
  return parseManifest(object.body.toString("utf8"));
}

export async function writeManifest(manifest: Manifest): Promise<void> {
  await putR2Object(
    MANIFEST_KEY,
    Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8"),
    "application/json; charset=utf-8",
  );
}

export interface StoreOptions {
  title: string;
  language: string;
  gzip: boolean;
}

/** Serialises entries to JSONL, gzips at level 9, uploads, returns manifest metadata. */
export async function storePack(
  packId: string,
  entries: NormalizedEntry[],
  options: StoreOptions,
): Promise<ManifestPack> {
  const key = sanitizeR2Key(`${PACK_PREFIX}${packId}.jsonl${options.gzip ? ".gz" : ""}`);
  const jsonl = `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`;
  const raw = Buffer.from(jsonl, "utf8");
  const body = options.gzip ? gzipSync(raw, { level: 9 }) : raw;

  await putR2Object(key, body, options.gzip ? "application/gzip" : "application/x-ndjson");

  return {
    id: packId,
    key,
    title: options.title,
    language: options.language,
    count: entries.length,
    sha256: sha256Hex(raw),
    sizeBytes: body.byteLength,
    updatedAt: new Date().toISOString(),
  };
}

export type UrlMode = "public" | "presign" | "proxy";

export function resolvePackUrl(mode: UrlMode, key: string, origin: string): string {
  if (mode === "presign") {
    return createR2PresignedGetUrl(key, PRESIGN_SECONDS);
  }
  if (mode === "public") {
    const url = publicUrlFor(key);
    if (url) {
      return url;
    }
  }
  return `${origin}/api/r2/packs?key=${encodeURIComponent(key)}`;
}

export function defaultUrlMode(requested: string): UrlMode {
  if (requested === "presign") return "presign";
  if (requested === "proxy") return "proxy";
  return publicUrlFor("packs/manifest.json") ? "public" : "proxy";
}
