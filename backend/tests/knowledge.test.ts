/**
 * Tests for offline knowledge retrieval: tokenising Ge'ez, ranking, language
 * filtering and the extractive answer format.
 */

import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { detectLanguageHint } from "../src/lib/devapi/text.ts";
import {
  normalizeToken,
  buildNoMatchAnswer,
  buildKnowledgeAnswer,
  suggestLocalTopics,
  formatKnowledgeContext,
  cleanPassage,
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

const OROMO: LocalEntry = {
  id: "or-region",
  category: "geography",
  language: "om",
  title: "Oromia",
  keywords: ["Finfinnee"],
  content: "Oromia naannoo guddaa Itoophiyaa keessatti argama.",
  source: "test",
};

const COFFEE_AM: LocalEntry = {
  id: "am-coffee",
  category: "culture",
  language: "am",
  title: "ቡና",
  keywords: ["coffee", "ቡና"],
  content: "ቡና የተክል አይነትና ከዚህ ተክል የሚወጣ መጠጥ ነው። መጀመርያ የታወቀው በኢትዮጵያ ነው።",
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

test("tokenize folds Amharic prefixes and drops question words", () => {
  assert.deepEqual(tokenize("የኢትዮጵያ ዋና ከተማ ማን ነው?"), ["ኢትዮጵያ", "ዋና", "ከተማ"]);
  assert.deepEqual(tokenize("What is the coffee ceremony?"), ["coffee", "ceremony"]);
  assert.deepEqual(tokenize("a"), []);
});

test("tokenize keeps ከተማ intact and folds homophone letters", () => {
  assert.deepEqual(tokenize("ከተማ"), ["ከተማ"], "the ከ prefix must not eat a real stem");
  assert.equal(normalizeToken("ሐዲስ"), normalizeToken("ሀዲስ"));
  assert.equal(normalizeToken("ጸሐይ"), normalizeToken("ፀሐይ"));
});

test("tokenize drops Oromo and Tigrinya question words, apostrophes included", () => {
  assert.deepEqual(tokenize("Oromiyaa maal fa'a?"), ["oromiyaa"]);
  assert.deepEqual(tokenize("እንታይ እዩ ቡና?"), ["ቡና"]);
});

test("scoreEntry weights title and keywords above body text", () => {
  const titleMatch = scoreEntry(ENGLISH, tokenize("coffee ceremony"));
  const bodyOnly = scoreEntry(ENGLISH, tokenize("roasted"));
  assert.ok(titleMatch > bodyOnly, `${titleMatch} should beat ${bodyOnly}`);
  assert.equal(scoreEntry(ENGLISH, []), 0);
});

test("a pronoun-only question retrieves nothing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "minch-kb-"));
  await writeFile(
    join(dir, "packs.jsonl"),
    `${JSON.stringify({ ...ENGLISH, id: "sesame", title: "Sesame Street theme", content: "Can you tell me how to get to Sesame Street? You can, the song says, and you will find it." })}\n`,
    "utf8",
  );
  process.env.MINCH_BUILTIN_KNOWLEDGE_DIR = dir;
  resetKnowledgeCache();

  const hits = await searchLocalKnowledge("Who are you?", { language: "en" });
  assert.equal(hits.length, 0, `pronoun matched: ${hits.map((hit) => hit.title).join(", ")}`);
});

test("searchLocalKnowledge matches a differently spelled Oromo question", async () => {
  const dir = await mkdtemp(join(tmpdir(), "minch-kb-"));
  await writeFile(join(dir, "packs.jsonl"), `${JSON.stringify(OROMO)}\n`, "utf8");
  process.env.MINCH_BUILTIN_KNOWLEDGE_DIR = dir;
  resetKnowledgeCache();

  const hits = await searchLocalKnowledge("Oromiyaa maal fa'a?", { language: "om" });
  assert.equal(hits[0]?.id, "or-region", "Oromiyaa should reach the Oromia entry");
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

  // The language is a preference: with no Tigrinya entry, the same question
  // bridges to the English one rather than returning nothing.
  const tiHits = await searchLocalKnowledge("coffee ceremony", { language: "ti" });
  assert.deepEqual(tiHits.map((hit) => hit.id), ["et-coffee"]);

  // Limit is respected.
  const limited = await searchLocalKnowledge("coffee jebena roasted", { limit: 1 });
  assert.equal(limited.length, 1);

  resetKnowledgeCache();
});

test("loadLocalKnowledge reads shards in subdirectories", async () => {
  const dir = await mkdtemp(join(tmpdir(), "minch-kb-"));
  await mkdir(join(dir, "generated"), { recursive: true });
  await writeFile(join(dir, "root.jsonl"), `${JSON.stringify(ENGLISH)}\n`, "utf8");
  await writeFile(join(dir, "generated", "wiki.jsonl"), `${JSON.stringify(OROMO)}\n`, "utf8");
  process.env.MINCH_BUILTIN_KNOWLEDGE_DIR = dir;
  resetKnowledgeCache();

  const entries = await loadLocalKnowledge();
  assert.deepEqual(entries.map((entry) => entry.id).sort(), ["et-coffee", "or-region"]);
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

test("hits report how much of the query the title covers", async () => {
  const dir = await mkdtemp(join(tmpdir(), "minch-kb-"));
  await writeFile(join(dir, "packs.jsonl"), `${JSON.stringify(OROMO)}\n${JSON.stringify(ENGLISH)}\n`, "utf8");
  process.env.MINCH_BUILTIN_KNOWLEDGE_DIR = dir;
  resetKnowledgeCache();

  const strong = await searchLocalKnowledge("Oromia", { language: "om" });
  assert.equal(strong[0]?.coverage, 1);

  const weak = await searchLocalKnowledge("cup final 2018 world", { language: "en" });
  assert.ok((weak[0]?.coverage ?? 0) < 0.5, "a stray keyword match must not look confident");
});

test("detectLanguageHint separates Tigrinya, Amharic and Oromo", () => {
  assert.equal(detectLanguageHint("ቡን እንታይ እዩ?"), "ti");
  assert.equal(detectLanguageHint("ቡና ምንድን ነው?"), "am");
  assert.equal(detectLanguageHint("Oromiyaa maal fa'a?"), "om");
  assert.equal(detectLanguageHint("What is teff?"), "en");
});

test("synonyms bridge a query into another language's entries", async () => {
  const dir = await mkdtemp(join(tmpdir(), "minch-kb-"));
  await writeFile(join(dir, "packs.jsonl"), `${JSON.stringify(COFFEE_AM)}\n`, "utf8");
  await writeFile(
    join(dir, "synonyms.json"),
    JSON.stringify([{ concept: "coffee", en: ["coffee"], am: ["ቡና"], om: ["buna"], ti: ["ቡን"] }]),
    "utf8",
  );
  process.env.MINCH_BUILTIN_KNOWLEDGE_DIR = dir;
  resetKnowledgeCache();

  const oromo = await searchLocalKnowledge("buna", { language: "om" });
  assert.equal(oromo[0]?.id, "am-coffee");
  assert.equal(oromo[0]?.coverage, 1, "a bridged match still covers the whole question");

  const tigrinya = await searchLocalKnowledge("ቡን", { language: "ti" });
  assert.equal(tigrinya[0]?.id, "am-coffee");
});

test("suggestLocalTopics surfaces close articles for a misspelled query", async () => {
  const dir = await mkdtemp(join(tmpdir(), "minch-kb-"));
  await writeFile(join(dir, "packs.jsonl"), `${JSON.stringify(OROMO)}\n`, "utf8");
  process.env.MINCH_BUILTIN_KNOWLEDGE_DIR = dir;
  resetKnowledgeCache();

  const suggestions = await suggestLocalTopics("Oromiaa", 3);
  assert.equal(suggestions[0]?.id, "or-region");
});

test("buildNoMatchAnswer answers in the language that was asked", () => {
  const english = buildNoMatchAnswer("en", []);
  assert.match(english, /verified offline entry/);

  const amharic = buildNoMatchAnswer("am", [{ id: "x", title: "ቡና", language: "am", category: "culture", score: 1 }]);
  assert.match(amharic, /አልተገኘም/);
  assert.match(amharic, /ቡና/);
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

test("citation debris never reaches the user or the model", () => {
  const dirty =
    "ፍኖተ ሰላም በጎጃም እምብርት ላይ የምትገኝ ከተማ ናት። reference 1 http://www.mwud.gov.et/web/finoteselam/home Archived ማርች 20, 2015 at the Wayback Machine";
  const clean = cleanPassage(dirty);
  assert.doesNotMatch(clean, /https?:\/\//);
  assert.doesNotMatch(clean, /reference\s*1/i);
  assert.doesNotMatch(clean, /Wayback/i);
  assert.match(clean, /ፍኖተ ሰላም/);

  const answer = buildKnowledgeAnswer([{ ...AMHARIC, content: dirty, score: 5 }]);
  assert.doesNotMatch(answer, /https?:\/\//);
  const context = formatKnowledgeContext([{ ...AMHARIC, content: dirty, score: 5 }]);
  assert.doesNotMatch(context, /https?:\/\//);
  assert.doesNotMatch(context, /reference\s*1/i);
});

test("a greeting word does not steer retrieval to an unrelated article", async () => {
  // The reported failure: "ሰላም" ranked ፍኖተ ሰላም (a town) above the coffee entries
  // the user actually asked about. Earlier tests repoint the knowledge dir, so
  // pin it at the shipped corpus for this one.
  const previous = process.env.MINCH_BUILTIN_KNOWLEDGE_DIR;
  process.env.MINCH_BUILTIN_KNOWLEDGE_DIR = "knowledge";
  resetKnowledgeCache();
  let hits: Awaited<ReturnType<typeof searchLocalKnowledge>> = [];
  try {
    hits = await searchLocalKnowledge("ሰላም! ስምህ ማን ነው? ስለ ኢትዮጵያ ቡና በአጭሩ ንገረኝ።", {
      language: "am",
      limit: 4,
    });
  } finally {
    process.env.MINCH_BUILTIN_KNOWLEDGE_DIR = previous;
    resetKnowledgeCache();
  }
  assert.ok(hits.length > 0, "coffee entries should still be found");
  assert.ok(
    hits.every((hit) => !hit.title.includes("ፍኖተ ሰላም")),
    `greeting ranked an unrelated town: ${hits.map((hit) => hit.title).join(", ")}`,
  );
  assert.ok(hits.some((hit) => hit.title.includes("ቡና")), "expected a coffee entry");
});
