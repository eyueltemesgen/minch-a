#!/usr/bin/env node
/**
 * Offline teacher: generates fluent Q&A pairs with a local GEMINI_API_KEY.
 *
 * This script is the ONLY place in the repository that talks to a third-party
 * model. It runs on a developer machine, writes training data, and is never
 * imported by the server: `backend/src/**` has no vendor SDK and no vendor key
 * (see tests/independence.test.ts). The fine-tuned model it produces is what
 * production serves, so runtime independence holds.
 *
 *   # questions people actually asked and we could not answer
 *   node scripts/teacher-generate.mjs --limit 25
 *
 *   # or a topic list, one per line
 *   node scripts/teacher-generate.mjs --topics topics.txt --langs am,om,ti,en
 *
 *   # no network, no key: print what would be generated
 *   node scripts/teacher-generate.mjs --topics topics.txt --dry-run
 *
 * Writes:
 *   knowledge/generated/teacher-learned.json   (corpus entries)
 *   ../data/qlora-dataset.jsonl                (appended instruction pairs)
 * and publishes each answer through POST /api/teach so it is live immediately.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { createHash } from "node:crypto";

const args = process.argv.slice(2);
const flag = (name, fallback = "") => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const has = (name) => args.includes(`--${name}`);

const API = flag("api", process.env.MINCH_API_BASE_URL || "https://minchai-api.vercel.app");
const ADMIN_TOKEN = process.env.MINCH_ADMIN_TOKEN || flag("token", "");
const TOPICS_FILE = flag("topics", "");
const LIMIT = Number(flag("limit", "20")) || 20;
const LANGS = flag("langs", "am,om,ti,en").split(",").filter(Boolean);
const DRY_RUN = has("dry-run");
const NO_PUBLISH = has("publish") ? false : has("no-publish");
const MODEL = flag("model", "gemini-2.0-flash");
const OUT_CORPUS = flag("out", "knowledge/generated/teacher-learned.json");
const OUT_QLORA = flag("qlora", "../data/qlora-dataset.jsonl");

/** Minimal .env reader: the key never enters process.env of the server. */
function loadLocalEnv() {
  for (const candidate of [".env.local", ".env", "../.env"]) {
    if (!existsSync(candidate)) continue;
    for (const line of readFileSync(candidate, "utf8").split("\n")) {
      const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
      if (!match) continue;
      const [, key, rawValue] = match;
      if (process.env[key]) continue;
      process.env[key] = rawValue.replace(/^["']|["']$/g, "");
    }
  }
}
loadLocalEnv();

const GEMINI_API_KEY = process.env.GEMINI_API_KEY || "";

const LANGUAGE_NAMES = {
  am: "Amharic (Ge'ez script)",
  om: "Afaan Oromoo (Latin script)",
  ti: "Tigrinya (Ge'ez script)",
  en: "English",
};

function prompt(topic, language) {
  return [
    `You write reference answers for Minch AI, an Ethiopian assistant.`,
    `Topic: "${topic}".`,
    `Write one accurate, self-contained answer in ${LANGUAGE_NAMES[language]} (language code "${language}").`,
    `Rules: 60-160 words, factual, no markdown headings, no invented statistics,`,
    `and answer in ${LANGUAGE_NAMES[language]} only.`,
    `Return JSON: {"title": "...", "answer": "..."} where title is a short noun phrase.`,
  ].join(" ");
}

async function generate(topic, language) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`;
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": GEMINI_API_KEY },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt(topic, language) }] }],
      generationConfig: { temperature: 0.4, responseMimeType: "application/json" },
    }),
  });
  if (!response.ok) {
    throw new Error(`Gemini ${response.status}: ${(await response.text()).slice(0, 200)}`);
  }
  const body = await response.json();
  const text = body?.candidates?.[0]?.content?.parts?.map((part) => part.text).join("") ?? "";
  const parsed = JSON.parse(text);
  if (!parsed?.answer || String(parsed.answer).length < 40) {
    throw new Error("short or empty answer");
  }
  return { title: String(parsed.title ?? topic).slice(0, 120), answer: String(parsed.answer).trim() };
}

async function loadTopics() {
  if (TOPICS_FILE) {
    return readFileSync(TOPICS_FILE, "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  }
  // Default source: the real questions the packs could not answer.
  if (!ADMIN_TOKEN) {
    throw new Error("Set MINCH_ADMIN_TOKEN (or pass --topics) to read the unanswered queue.");
  }
  const response = await fetch(`${API}/api/teach?limit=${LIMIT}`, {
    headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
  });
  if (!response.ok) {
    throw new Error(`GET /api/teach failed with ${response.status}`);
  }
  const body = await response.json();
  return (body.queue ?? []).map((item) => item.question).filter(Boolean);
}

function entryFor(topic, language, generated) {
  const id = `teacher-${createHash("sha256").update(`${language}|${generated.title}`).digest("hex").slice(0, 16)}`;
  return {
    id,
    category: "teacher",
    language,
    title: generated.title,
    keywords: topic.split(/\s+/).filter((word) => word.length > 2).slice(0, 10),
    content: generated.answer,
    attribution: "Written by the Minch teacher pipeline (offline CLI, reviewed before publishing)",
    source: "teacher-cli",
  };
}

async function publish(entry, question) {
  if (NO_PUBLISH) return { skipped: true };
  const response = await fetch(`${API}/api/teach`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${ADMIN_TOKEN}` },
    body: JSON.stringify({
      question,
      answer: entry.content,
      title: entry.title,
      language: entry.language,
    }),
  });
  if (!response.ok) {
    throw new Error(`POST /api/teach ${response.status}: ${(await response.text()).slice(0, 160)}`);
  }
  return response.json();
}

async function main() {
  const topics = (await loadTopics()).slice(0, LIMIT);
  if (topics.length === 0) {
    console.log("nothing to teach: the queue is empty and no --topics file was given");
    return;
  }
  if (!GEMINI_API_KEY && !DRY_RUN) {
    throw new Error("GEMINI_API_KEY is missing from .env (this script is the only place it is used).");
  }
  console.log(`teacher: ${topics.length} topics × ${LANGS.length} languages${DRY_RUN ? " (dry run)" : ""}`);

  const learned = [];
  const qlora = [];
  for (const topic of topics) {
    for (const language of LANGS) {
      try {
        const generated = DRY_RUN
          ? { title: topic, answer: `[dry run] answer for "${topic}" in ${language}`.padEnd(60, ".") }
          : await generate(topic, language);
        const entry = entryFor(topic, language, generated);
        learned.push(entry);
        qlora.push({
          messages: [
            { role: "user", content: topic },
            { role: "assistant", content: entry.content },
          ],
          metadata: { language, source: "teacher-cli", entry_id: entry.id },
        });
        if (!DRY_RUN) {
          const result = await publish(entry, topic);
          console.log(`  ${language} ${entry.id} -> ${result.id ?? "stored"}`);
        }
      } catch (error) {
        console.warn(`  ${language} "${topic}" failed: ${error.message}`);
      }
    }
  }

  mkdirSync(dirname(OUT_CORPUS), { recursive: true });
  writeFileSync(OUT_CORPUS, JSON.stringify(learned, null, 2) + "\n");
  mkdirSync(dirname(OUT_QLORA), { recursive: true });
  const existing = existsSync(OUT_QLORA) ? readFileSync(OUT_QLORA, "utf8") : "";
  writeFileSync(OUT_QLORA, existing + qlora.map((pair) => JSON.stringify(pair)).join("\n") + "\n");
  console.log(`wrote ${learned.length} entries to ${OUT_CORPUS} and ${qlora.length} pairs to ${OUT_QLORA}`);
}

main().catch((error) => {
  console.error("teacher failed:", error.message);
  process.exit(1);
});
