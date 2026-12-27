/**
 * Tests for offline knowledge retrieval: tokenising Ge'ez, ranking, language
 * filtering and the extractive answer format.
 */

import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  buildKnowledgeAnswer,
  formatKnowledgeContext,
  loadLocalKnowledge,
  resetKnowledgeCache,
  scoreEntry,
  searchLocalKnowledge,
  tokenize,
  type LocalEntry,
} from "../src/lib/devapi/local-knowledge.ts";

const AMHARIC: LocalEntry = {
  id: "et-capital",
  category: "geography",
  language: "am",
  title: "የኢትዮጵያ ዋና ከተማ",
  keywords: ["ኢትዮጵያ", "አዲስ አበባ"],
  content: "የኢትዮጵያ ዋና ከተማ አዲስ አበባ ናት።",
  source: "test",
};

const ENGLISH: LocalEntry = {
  id: "et-coffee",
  category: "culture",
  language: "en",
  title: "Ethiopian coffee ceremony",
  keywords: ["coffee", "jebena"],
  content: "Green beans are roasted and brewed in a jebena.",
  source: "test",
};

test("tokenize keeps Ge'ez words and drops punctuation and stopwords", () => {
  assert.deepEqual(tokenize("የኢትዮጵያ ዋና ከተማ ማን ነው?"), ["የኢትዮጵያ", "ዋና", "ከተማ", "ማን", "ነው"]);
  assert.deepEqual(tokenize("What is the coffee ceremony?"), ["coffee", "ceremony"]);
  assert.deepEqual(tokenize("a"), []);
});

test("scoreEntry weights title and keywords above body text", () => {
  const titleMatch = scoreEntry(ENGLISH, tokenize("coffee ceremony"));
  const bodyOnly = scoreEntry(ENGLISH, tokenize("roasted"));
  assert.ok(titleMatch > bodyOnly, `${titleMatch} should beat ${bodyOnly}`);
  assert.equal(scoreEntry(ENGLISH, []), 0);
});

test("searchLocalKnowledge ranks hits and honours the language filter", async () => {
  const dir = await mkdtemp(join(tmpdir(), "minch-kb-"));
  await writeFile(
    join(dir, "packs.jsonl"),
    `${JSON.stringify(AMHARIC)}\n${JSON.stringify(ENGLISH)}\n`,
    "utf8",
  );
  process.env.MINCH_BUILTIN_KNOWLEDGE_DIR = dir;
  resetKnowledgeCache();

  const amharicHits = await searchLocalKnowledge("የኢትዮጵያ ዋና ከተማ ማን ነው?", { language: "am" });
  assert.equal(amharicHits[0]?.id, "et-capital");
  assert.ok((amharicHits[0]?.score ?? 0) > 0);

  const englishHits = await searchLocalKnowledge("coffee ceremony", { language: "en" });
  assert.deepEqual(
    englishHits.map((hit) => hit.id),
    ["et-coffee"],
  );

  // Language filter excludes the other script entirely.
  const tiHits = await searchLocalKnowledge("coffee ceremony", { language: "ti" });
  assert.deepEqual(tiHits, []);

  // Limit is respected.
  const limited = await searchLocalKnowledge("coffee jebena roasted", { limit: 1 });
  assert.equal(limited.length, 1);

  resetKnowledgeCache();
});

test("searchLocalKnowledge returns nothing when the directory is missing", async () => {
  process.env.MINCH_BUILTIN_KNOWLEDGE_DIR = join(tmpdir(), "minch-does-not-exist-xyz");
  resetKnowledgeCache();
  assert.deepEqual(await searchLocalKnowledge("anything at all"), []);
  assert.deepEqual(await loadLocalKnowledge(), []);
  resetKnowledgeCache();
});

test("malformed lines are skipped, not fatal", async () => {
  const dir = await mkdtemp(join(tmpdir(), "minch-kb-bad-"));
  await writeFile(
    join(dir, "mixed.jsonl"),
    `${JSON.stringify(AMHARIC)}\nnot-json\n{"id":"x"}\n`,
    "utf8",
  );
  process.env.MINCH_BUILTIN_KNOWLEDGE_DIR = dir;
  resetKnowledgeCache();
  const entries = await loadLocalKnowledge();
  assert.equal(entries.length, 1);
  assert.equal(entries[0]?.id, "et-capital");
  resetKnowledgeCache();
});

test("buildKnowledgeAnswer attributes each passage", () => {
  const answer = buildKnowledgeAnswer([
    { ...AMHARIC, score: 5 },
    { ...ENGLISH, score: 2 },
  ]);
  assert.match(answer, /^\*\*የኢትዮጵያ ዋና ከተማ\*\*/);
  assert.match(answer, /\*\*Ethiopian coffee ceremony\*\*/);
  assert.ok(answer.includes("አዲስ አበባ"));
});

test("formatKnowledgeContext tells the model not to guess", () => {
  const context = formatKnowledgeContext([{ ...AMHARIC, score: 5 }]);
  assert.match(context, /Ground every factual claim/);
  assert.match(context, /\[1\] የኢትዮጵያ ዋና ከተማ/);
  assert.equal(formatKnowledgeContext([]), "");
});
