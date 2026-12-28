#!/usr/bin/env node
/**
 * Uploads the QLoRA sample to R2 so a Kaggle notebook (or anyone with the keys)
 * can pull the exact dataset a run used.
 *
 *   node --experimental-strip-types scripts/export-dataset-r2.mjs
 *   node --experimental-strip-types scripts/export-dataset-r2.mjs --data data/qlora-dataset.jsonl
 *
 * Reuses the backend's SigV4 client rather than duplicating signing code; the
 * file is gzipped first because JSONL of Amharic text compresses ~4x.
 */
import { gzipSync } from "node:zlib";
import { readFileSync, statSync } from "node:fs";
import { putR2Object, r2Configured, describeR2 } from "../backend/src/lib/r2-storage.ts";

const args = process.argv.slice(2);
const flag = (name, fallback = "") => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const DATA = flag("data", "data/qlora-dataset.jsonl");
const KEY = flag("key", "datasets/qlora/minch-qlora-v1.jsonl.gz");
const MANIFEST_KEY = "datasets/qlora/manifest.json";

if (!r2Configured()) {
  console.error(
    [
      "R2 is not configured. Set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID,",
      "R2_SECRET_ACCESS_KEY and R2_BUCKET, then rerun.",
    ].join("\n"),
  );
  process.exit(1);
}

const raw = readFileSync(DATA);
const rows = raw.toString("utf8").split("\n").filter(Boolean).length;
const languages = {};
for (const line of raw.toString("utf8").split("\n")) {
  if (!line) continue;
  try {
    const language = JSON.parse(line).metadata?.language ?? "unknown";
    languages[language] = (languages[language] ?? 0) + 1;
  } catch {
    // A malformed row is counted by the trainer, not here.
  }
}

const body = gzipSync(raw, { level: 9 });
const result = await putR2Object(KEY, body, "application/gzip");
const manifest = {
  dataset: "minch-qlora-v1",
  key: KEY,
  rows,
  languages,
  bytesRaw: statSync(DATA).size,
  bytesGzip: body.byteLength,
  etag: result.etag,
  uploadedAt: new Date().toISOString(),
  note: "Instruction pairs for QLoRA; regenerate with backend/scripts/export-qlora.mjs",
};
await putR2Object(MANIFEST_KEY, Buffer.from(JSON.stringify(manifest, null, 2)), "application/json");

console.log(`bucket: ${describeR2().bucket}`);
console.log(`uploaded ${KEY} (${rows} rows, ${(body.byteLength / 1024).toFixed(0)} KB gzipped)`);
console.log("by language:", languages);
console.log(`manifest: ${MANIFEST_KEY}`);
