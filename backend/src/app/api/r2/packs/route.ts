/**
 * Knowledge pack publishing (admin only).
 *
 *   GET  /api/r2/packs?admin=1  → bucket config, objects and manifest
 *   POST /api/r2/packs          → publish_builtin | upload_pack | replace_manifest
 *
 * Packs are gzipped JSONL: one `{ id, category, language, title, keywords[], content }`
 * object per line. There is no public manifest or shard proxy any more: Minch is
 * always-online and answers from the server-side index, so no client syncs packs.
 */

import type { Manifest, ManifestPack } from "@/lib/r2-packs";
import { readdir, readFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { NextResponse, type NextRequest } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import {
  nextManifest,
  normalizeEntries,
  packIdFromName,
  parsePackPayload,
  readManifest,
  storePack,
  writeManifest,
} from "@/lib/r2-packs";
import {
  MANIFEST_KEY,
  PACK_PREFIX,
  R2Error,
  R2KeyError,
  describeR2,
  listR2Objects,
} from "@/lib/r2-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function jsonError(code: string, message: string, status: number, extra?: Record<string, unknown>) {
  return NextResponse.json(
    { error: { code, message, ...extra } },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

function denied(status: number, message?: string) {
  return jsonError(status === 401 ? "UNAUTHORIZED" : "ADMIN_DISABLED", message ?? "Denied", status);
}


export async function GET(request: NextRequest): Promise<Response> {
  const params = request.nextUrl.searchParams;

  if (params.get("admin") === "1") {
    const admin = requireAdmin(request.headers);
    if (!admin.ok) {
      return denied(admin.status, admin.message);
    }
    if (!describeR2().configured) {
      return jsonError("R2_NOT_CONFIGURED", "R2 is not configured on this deployment.", 503, {
        required: ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET"],
      });
    }
    try {
      const [objects, manifest] = await Promise.all([listR2Objects(PACK_PREFIX), readManifest()]);
      return NextResponse.json(
        {
          config: describeR2(),
          manifestKey: MANIFEST_KEY,
          objects,
          manifest,
          generatedAt: new Date().toISOString(),
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    } catch (error) {
      const status = error instanceof R2Error ? error.status : 502;
      return jsonError("R2_ERROR", "Could not inspect the bucket.", status);
    }
  }

  return jsonError(
    "ADMIN_ONLY",
    "Pack distribution is admin-only. Pass ?admin=1 with an admin token; clients answer from the server API.",
    403,
  );
}

export async function POST(request: NextRequest): Promise<Response> {
  const admin = requireAdmin(request.headers);
  if (!admin.ok) {
    return denied(admin.status, admin.message);
  }
  if (!describeR2().configured) {
    return jsonError("R2_NOT_CONFIGURED", "R2 is not configured on this deployment.", 503);
  }

  const raw = await request.text();
  let body: Record<string, unknown>;
  try {
    body = (raw ? JSON.parse(raw) : {}) as Record<string, unknown>;
  } catch {
    return jsonError("INVALID_JSON", "Request body must be JSON.", 400);
  }

  const action = String(body.action ?? "").trim();
  try {
    if (action === "publish_builtin") {
      const directory = resolve(process.env.MINCH_BUILTIN_KNOWLEDGE_DIR ?? "knowledge");
      let files: string[];
      try {
        files = (await readdir(directory)).filter(
          (name) => name.endsWith(".jsonl") || name.endsWith(".jsonl.gz") || name.endsWith(".json"),
        );
      } catch {
        return jsonError(
          "BUILTIN_MISSING",
          `No built-in knowledge directory at ${directory}. Set MINCH_BUILTIN_KNOWLEDGE_DIR or upload packs directly.`,
          400,
        );
      }
      if (files.length === 0) {
        return jsonError("BUILTIN_EMPTY", `No .jsonl files found in ${directory}.`, 400);
      }

      let manifest = await readManifest();
      const published = [];
      for (const file of files.sort()) {
        const contents = await readFile(join(directory, file), "utf8");
        const entries = normalizeEntries(parsePackPayload(contents));
        if (entries.length === 0) {
          continue;
        }
        const pack = await storePack(packIdFromName(basename(file)), entries, {
          title: basename(file).replace(/\.jsonl?(\.gz)?$/, ""),
          language: entries[0]?.language ?? "auto",
          gzip: true,
        });
        published.push(pack);
        manifest = nextManifest(manifest, pack);
      }
      if (published.length === 0 || !manifest) {
        return jsonError("BUILTIN_EMPTY", "Built-in knowledge files produced no entries.", 400);
      }
      await writeManifest(manifest);
      return NextResponse.json(
        { ok: true, action, published, manifest },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    if (action === "upload_pack") {
      const packId = packIdFromName(String(body.id ?? body.packId ?? ""));
      if (packId === "pack") {
        return jsonError(
          "INVALID_PACK_ID",
          "Provide a pack `id` containing letters, digits, dots or dashes.",
          400,
        );
      }
      const payload = body.entries ?? body.data ?? body.pack ?? body;
      const entries = normalizeEntries(
        parsePackPayload(typeof payload === "string" ? payload : JSON.stringify(payload)),
      );
      if (entries.length === 0) {
        return jsonError("EMPTY_PACK", "The pack contains no entries.", 400);
      }
      const pack = await storePack(packId, entries, {
        title: String(body.title ?? packId),
        language: String(body.language ?? entries[0]?.language ?? "auto"),
        gzip: body.gzip !== false,
      });
      const manifest = nextManifest(await readManifest(), pack);
      await writeManifest(manifest);
      return NextResponse.json(
        { ok: true, action, pack, manifest },
        { status: 201, headers: { "Cache-Control": "no-store" } },
      );
    }

    if (action === "replace_manifest") {
      const incoming = (body as { packs?: unknown }).packs;
      if (!Array.isArray(incoming) || incoming.length === 0) {
        return jsonError("INVALID_REQUEST", "`packs` must be a non-empty array.", 400);
      }
      const packs: ManifestPack[] = [];
      for (const candidate of incoming) {
        const item = candidate as Partial<ManifestPack>;
        if (
          typeof item.id !== "string" ||
          typeof item.key !== "string" ||
          typeof item.count !== "number" ||
          typeof item.sha256 !== "string" ||
          item.count < 0
        ) {
          return jsonError("INVALID_REQUEST", "Each pack needs id, key, count and sha256.", 400);
        }
        packs.push({
          id: packIdFromName(item.id),
          key: item.key,
          ...(item.url ? { url: item.url } : {}),
          title: String(item.title ?? item.id),
          language: String(item.language ?? "auto"),
          count: item.count,
          sha256: item.sha256,
          sizeBytes: Number(item.sizeBytes ?? 0),
          updatedAt: String(item.updatedAt ?? new Date().toISOString()),
        });
      }
      const manifest: Manifest = {
        version: 1,
        updatedAt: new Date().toISOString(),
        totalEntries: packs.reduce((sum, pack) => sum + pack.count, 0),
        packs,
      };
      await writeManifest(manifest);
      return NextResponse.json(
        { ok: true, action, manifest },
        { headers: { "Cache-Control": "no-store" } },
      );
    }
    return jsonError("UNKNOWN_ACTION", "Supported actions: publish_builtin, upload_pack, replace_manifest.", 400);
  } catch (error) {
    if (error instanceof R2KeyError) {
      return jsonError("INVALID_KEY", error.message, 400);
    }
    if (error instanceof R2Error) {
      return jsonError("R2_ERROR", error.message, error.status);
    }
    return jsonError("INVALID_PAYLOAD", error instanceof Error ? error.message : "Bad request", 400);
  }
}
