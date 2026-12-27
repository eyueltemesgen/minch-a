/**
 * Tests for pack normalisation and manifest bookkeeping (pure logic).
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  nextManifest,
  normalizeEntries,
  packIdFromName,
  parseManifest,
  parsePackPayload,
  withoutPack,
  type Manifest,
} from "../src/lib/pack-normalize.ts";

const ENTRY = {
  id: "e1",
  category: "history",
  language: "am",
  title: "አክሱም",
  keywords: ["አክሱም", "ታሪክ"],
  content: "አክሱም የጥንታዊ ኢትዮጵያ ከተማ ነች።",
};

test("normalizeEntries accepts a bare array and an { entries } wrapper", () => {
  const fromArray = normalizeEntries([ENTRY]);
  const fromWrapper = normalizeEntries({ entries: [ENTRY] });
  assert.deepEqual(fromArray, fromWrapper);
  assert.equal(fromArray[0]?.title, "አክሱም");
});

test("normalizeEntries splits comma keywords and defaults missing fields", () => {
  const [entry] = normalizeEntries([
    { id: "e2", title: "Lalibela", keywords: "lalibela, church ,", content: "Rock-hewn churches." },
  ]);
  assert.deepEqual(entry?.keywords, ["lalibela", "church"]);
  assert.equal(entry?.category, "general");
  assert.equal(entry?.language, "auto");
});

test("normalizeEntries drops duplicate ids and keeps the first", () => {
  const entries = normalizeEntries([ENTRY, { ...ENTRY, title: "duplicate" }]);
  assert.equal(entries.length, 1);
  assert.equal(entries[0]?.title, "አክሱም");
});

test("normalizeEntries rejects malformed entries with a located error", () => {
  assert.throws(() => normalizeEntries([{ id: "x", title: "", content: "c" }]), /Entry 0 is invalid/);
  assert.throws(() => normalizeEntries([{ title: "no id", content: "c" }]), /Entry 0 is invalid.*id/);
  assert.throws(() => normalizeEntries("nope"), /must be a JSON array/);
});

test("normalizeEntries coerces numeric ids and unknown languages", () => {
  const [entry] = normalizeEntries([
    { id: 42, title: "Numbers", content: "Body", language: "sw" },
  ]);
  assert.equal(entry?.id, "42");
  assert.equal(entry?.language, "auto");
});

test("parsePackPayload handles JSON arrays, objects, single entries and JSONL", () => {
  assert.deepEqual(parsePackPayload(JSON.stringify([ENTRY])), [ENTRY]);
  assert.deepEqual(parsePackPayload(JSON.stringify({ entries: [ENTRY] })), { entries: [ENTRY] });
  assert.deepEqual(parsePackPayload(JSON.stringify(ENTRY)), [ENTRY]);
  const jsonl = `${JSON.stringify(ENTRY)}\n${JSON.stringify({ ...ENTRY, id: "e2" })}\n`;
  const parsed = parsePackPayload(jsonl) as unknown[];
  assert.equal(parsed.length, 2);
});

test("parsePackPayload reports the offending JSONL line", () => {
  assert.throws(() => parsePackPayload('{"id":"a"}\nnot json\n'), /Line 2 is not valid JSON/);
  assert.throws(() => parsePackPayload("   "), /empty/);
});

test("packIdFromName sanitises filenames into key-safe ids", () => {
  assert.equal(packIdFromName("Amharic Core.jsonl"), "amharic-core");
  assert.equal(packIdFromName("pack.jsonl.gz"), "pack");
  assert.equal(packIdFromName("../etc/passwd.jsonl"), "etc-passwd");
  assert.equal(packIdFromName(""), "pack");
});

test("nextManifest bumps the version, replaces by id and sums counts", () => {
  const base = nextManifest(null, {
    id: "a",
    key: "packs/a.jsonl.gz",
    title: "A",
    language: "am",
    count: 3,
    sha256: "x",
    sizeBytes: 10,
    updatedAt: "2024-01-01T00:00:00.000Z",
  });
  assert.equal(base.version, 1);
  assert.equal(base.totalEntries, 3);

  const replaced = nextManifest(base, { ...base.packs[0]!, count: 5 });
  assert.equal(replaced.version, 2);
  assert.equal(replaced.totalEntries, 5);
  assert.equal(replaced.packs.length, 1);

  const added = nextManifest(replaced, {
    id: "b",
    key: "packs/b.jsonl.gz",
    title: "B",
    language: "om",
    count: 2,
    sha256: "y",
    sizeBytes: 5,
    updatedAt: "2024-01-02T00:00:00.000Z",
  });
  assert.equal(added.totalEntries, 7);
  assert.deepEqual(
    added.packs.map((pack) => pack.id),
    ["a", "b"],
  );
});

test("withoutPack removes a shard and recomputes totals", () => {
  const manifest: Manifest = {
    version: 4,
    updatedAt: "2024-01-01T00:00:00.000Z",
    totalEntries: 10,
    packs: [
      { id: "a", key: "packs/a.jsonl.gz", title: "A", language: "am", count: 6, sha256: "x", sizeBytes: 1, updatedAt: "" },
      { id: "b", key: "packs/b.jsonl.gz", title: "B", language: "om", count: 4, sha256: "y", sizeBytes: 1, updatedAt: "" },
    ],
  };
  const result = withoutPack(manifest, "packs/a.jsonl.gz");
  assert.equal(result.version, 5);
  assert.equal(result.totalEntries, 4);
  assert.deepEqual(
    result.packs.map((pack) => pack.id),
    ["b"],
  );
});

test("parseManifest tolerates missing and corrupt manifests", () => {
  assert.equal(parseManifest("not json"), null);
  const partial = parseManifest('{"packs": []}');
  assert.equal(partial?.version, 0);
  assert.equal(partial?.totalEntries, 0);
  assert.deepEqual(partial?.packs, []);
});
