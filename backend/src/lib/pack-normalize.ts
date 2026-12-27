/**
 * Pure pack normalisation and manifest bookkeeping.
 *
 * No storage or network imports, so this runs in unit tests and in the route
 * alike. Anything that touches R2 lives in `r2-packs.ts`.
 */

import { z } from "zod";

const languageSchema = z.enum(["am", "om", "ti", "en", "auto"]);

const rawEntrySchema = z.object({
  id: z.union([z.string(), z.number()]),
  category: z.string().max(80).optional(),
  language: z.string().max(8).optional(),
  title: z.string().min(1).max(300),
  keywords: z.union([z.array(z.string()), z.string()]).optional(),
  content: z.string().min(1).max(20_000),
  attribution: z.string().max(300).optional(),
});

export interface NormalizedEntry {
  id: string;
  category: string;
  language: string;
  title: string;
  keywords: string[];
  content: string;
  attribution?: string;
}

export interface ManifestPack {
  id: string;
  key: string;
  url?: string;
  title: string;
  language: string;
  count: number;
  sha256: string;
  sizeBytes: number;
  updatedAt: string;
}

export interface Manifest {
  version: number;
  updatedAt: string;
  totalEntries: number;
  packs: ManifestPack[];
}

export function packIdFromName(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/\.jsonl?(\.gz)?$/, "")
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^[-.]+|[-.]+$/g, "")
      .slice(0, 64) || "pack"
  );
}

/** Validates and flattens entries from an array, `{ entries }` or a single object. */
export function normalizeEntries(input: unknown): NormalizedEntry[] {
  const list = Array.isArray(input)
    ? input
    : input && typeof input === "object" && Array.isArray((input as { entries?: unknown }).entries)
      ? (input as { entries: unknown[] }).entries
      : null;
  if (!list) {
    throw new Error("Payload must be a JSON array or an object with an `entries` array.");
  }

  const seen = new Set<string>();
  const entries: NormalizedEntry[] = [];
  for (const [index, candidate] of list.entries()) {
    const parsed = rawEntrySchema.safeParse(candidate);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new Error(
        `Entry ${index} is invalid at ${issue?.path.join(".") ?? "unknown"}: ${issue?.message ?? "bad shape"}`,
      );
    }
    const value = parsed.data;
    const id = String(value.id).trim();
    if (!id) {
      throw new Error(`Entry ${index} has an empty id`);
    }
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    const keywords = Array.isArray(value.keywords)
      ? value.keywords
      : (value.keywords ?? "")
          .split(",")
          .map((keyword) => keyword.trim())
          .filter(Boolean);
    const language = languageSchema.catch("auto").parse((value.language ?? "auto").toLowerCase());
    const attribution = value.attribution?.trim();
    entries.push({
      id,
      category: (value.category ?? "general").trim() || "general",
      ...(attribution ? { attribution } : {}),
      language,
      title: value.title.trim(),
      keywords: keywords
        .map((keyword) => keyword.trim())
        .filter(Boolean)
        .slice(0, 32),
      content: value.content.trim(),
    });
  }
  return entries;
}

/** Accepts a JSON array, `{ entries: [...] }`, a single entry, or JSONL. */
export function parsePackPayload(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("Request body is empty.");
  }
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed) || (parsed && typeof parsed === "object" && "entries" in parsed)) {
        return parsed;
      }
      return [parsed];
    } catch {
      // Not a single JSON document; treat it as JSONL below.
    }
  }
  const lines = trimmed.split(/\r?\n/).filter((line) => line.trim());
  return lines.map((line, index) => {
    try {
      return JSON.parse(line) as unknown;
    } catch {
      throw new Error(`Line ${index + 1} is not valid JSON.`);
    }
  });
}

export function nextManifest(existing: Manifest | null, pack: ManifestPack): Manifest {
  const packs = (existing?.packs ?? []).filter((entry) => entry.id !== pack.id);
  packs.push(pack);
  packs.sort((a, b) => a.id.localeCompare(b.id));
  return {
    version: (existing?.version ?? 0) + 1,
    updatedAt: new Date().toISOString(),
    totalEntries: packs.reduce((total, entry) => total + entry.count, 0),
    packs,
  };
}

export function withoutPack(existing: Manifest, key: string): Manifest {
  const packs = existing.packs.filter((pack) => pack.key !== key);
  return {
    version: existing.version + 1,
    updatedAt: new Date().toISOString(),
    totalEntries: packs.reduce((total, pack) => total + pack.count, 0),
    packs,
  };
}

export function parseManifest(raw: string): Manifest | null {
  try {
    const parsed = JSON.parse(raw) as Partial<Manifest>;
    return {
      version: typeof parsed.version === "number" ? parsed.version : 0,
      updatedAt: parsed.updatedAt ?? new Date(0).toISOString(),
      totalEntries: typeof parsed.totalEntries === "number" ? parsed.totalEntries : 0,
      packs: Array.isArray(parsed.packs) ? parsed.packs : [],
    };
  } catch {
    return null;
  }
}
