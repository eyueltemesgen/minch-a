/**
 * The no-match path is the difference between "I do not know" and a confident
 * wrong answer. These tests pin the gate: a bare year or an unrelated biography
 * must produce zero suggestions, not a plausible-looking list.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  buildNoMatchAnswer,
  MIN_SUGGESTION_COVERAGE,
  suggestFromHits,
  type LocalHit,
} from "../src/lib/devapi/local-knowledge.ts";

function hit(title: string, coverage: number, score = 3): LocalHit {
  return {
    id: `test-${title}`,
    category: "test",
    language: "en",
    title,
    keywords: title.split(" "),
    content: "content",
    source: "test",
    score,
    coverage,
  };
}

test("a shared year alone is not a suggestion", async () => {
  const hits = [hit("2018 FIFA U-20 Women's World Cup", 1), hit("2018 in Ethiopia", 0.8)];
  assert.deepEqual(await suggestFromHits(hits, "Who won in 2018?", 3), []);
});

test("an unrelated biography is not a suggestion", async () => {
  const hits = [hit("Mekdes Abera (athlete, 2018)", 0.9)];
  assert.deepEqual(await suggestFromHits(hits, "Who won in 2018?", 3), []);
});

test("a same-words different-entity article may still be offered", async () => {
  // "world" and "cup" are real shared words, so the article is a legitimate
  // *suggestion* under a "Closest topics I do have" heading. It must never be
  // presented as the answer; that gate lives in the chat routes (coverage >= 0.6
  // and keyMatched), not here.
  const hits = [hit("2018 FIFA U-20 Women's World Cup", 1)];
  const suggestions = await suggestFromHits(hits, "Who won the 2018 World Cup?", 3);
  assert.equal(suggestions.length, 1);
});

test("coverage below the bar is dropped even when a word matches", async () => {
  const hits = [hit("Coffee production in Ethiopia", MIN_SUGGESTION_COVERAGE - 0.01)];
  assert.deepEqual(await suggestFromHits(hits, "coffee ceremony", 3), []);
});

test("a real shared word with enough coverage survives", async () => {
  const hits = [hit("Coffee production in Ethiopia", 0.6), hit("Bishoftu", 0.5)];
  const suggestions = await suggestFromHits(hits, "How is coffee grown in Ethiopia?", 3);
  assert.equal(suggestions.length, 1);
  assert.equal(suggestions[0]?.title, "Coffee production in Ethiopia");
});

test("two-letter tokens cannot carry a suggestion", async () => {
  const hits = [hit("US", 0.9)];
  assert.deepEqual(await suggestFromHits(hits, "us", 3), []);
});

test("an empty query produces no suggestions", async () => {
  assert.deepEqual(await suggestFromHits([hit("Addis Ababa", 1)], "   ", 3), []);
});

test("the refusal is honest in every supported language", () => {
  for (const language of ["en", "am", "om", "ti"]) {
    const text = buildNoMatchAnswer(language, []);
    assert.ok(text.length > 20, `${language} refusal is too short`);
    assert.doesNotMatch(text, /^I (think|believe)/i);
  }
});

test("suggestions are rendered as a list under the refusal", () => {
  const text = buildNoMatchAnswer("en", [
    { id: "a", title: "Bishoftu", language: "en", category: "city", score: 1 },
    { id: "b", title: "Adama", language: "en", category: "city", score: 0.9 },
  ]);
  assert.match(text, /- Bishoftu/);
  assert.match(text, /- Adama/);
});
