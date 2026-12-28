import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSmallTalkAnswer, isSmallTalk } from "../src/lib/devapi/text.ts";

test("courtesies are recognised in all four languages", () => {
  for (const greeting of [
    "ሰላም",
    "ሰላም! እንዴት ነህ?",
    "እንደምን አለህ",
    "ሰላም ነሽ",
    "ከመይ ኣለኻ",
    "ደሓን ዲኻ",
    "akkam",
    "akkam bulte",
    "nagaa",
    "hello",
    "Hi there!",
    "how are you doing?",
    "thanks",
    "good morning",
  ]) {
    assert.equal(isSmallTalk(greeting), true, `expected small talk: ${greeting}`);
  }
});

test("questions that merely contain a courtesy word stay questions", () => {
  for (const question of [
    "የሰላም ስምምነት ምን ይባላል?",
    "የኢትዮጵያ ዋና ከተማ ማን ነው?",
    "What is the capital of Ethiopia?",
    "How do I bake sourdough bread at home?",
    "Tell me about the Battle of Adwa",
    "akkamitti seenaa Oromoo ibsi",
    "ሰላም ነህ የአዲስ አበባ ታሪክ ንገረኝ",
  ]) {
    assert.equal(isSmallTalk(question), false, `expected a question: ${question}`);
  }
});

test("empty input is not small talk", () => {
  assert.equal(isSmallTalk(""), false);
  assert.equal(isSmallTalk("   ?! "), false);
});

test("the greeting fallback speaks the asked language", () => {
  assert.match(buildSmallTalkAnswer("am"), /ሰላም/);
  assert.match(buildSmallTalkAnswer("ti"), /ሰላም/);
  assert.match(buildSmallTalkAnswer("om"), /Akkam/);
  assert.match(buildSmallTalkAnswer("en"), /Hello/);
  assert.equal(buildSmallTalkAnswer("fr"), buildSmallTalkAnswer("en"));
});
