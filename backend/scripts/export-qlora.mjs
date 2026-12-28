#!/usr/bin/env node
/**
 * QLoRA dataset exporter: turns the knowledge corpus into instruction pairs.
 *
 * Deterministic and offline: no model, no network, no API key. Every entry
 * becomes a question/answer pair in its own language, so the fine-tune learns
 * the four registers Minch actually serves (am, om, ti, en) rather than
 * English-only instruction data.
 *
 *   node scripts/export-qlora.mjs                  # full corpus
 *   node scripts/export-qlora.mjs --limit 5000     # quick run
 *   node scripts/export-qlora.mjs --langs am,om    # subset
 *   node scripts/export-qlora.mjs --per-lang 150   # balanced sample
 *   node scripts/export-qlora.mjs --append         # keep existing rows
 */
import { readFileSync, readdirSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";

const args = process.argv.slice(2);
const flag = (name, fallback = "") => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const has = (name) => args.includes(`--${name}`);

const KNOWLEDGE_DIR = flag("knowledge", "knowledge/generated");
const OUT = flag("out", "../data/qlora-dataset.jsonl");
const LIMIT = Number(flag("limit", "0")) || 0;
const PER_LANG = Number(flag("per-lang", "0")) || 0;
const LANGS = flag("langs", "am,om,ti,en").split(",").filter(Boolean);
const APPEND = has("append");
const MIN_CONTENT = 120;
const MAX_CONTENT = 1200;

/**
 * One prompt template per language. The question names the topic the way a
 * speaker would ("X ምንድን ነው?"), so the model learns the natural register and not
 * a translationese one.
 */
const TEMPLATES = {
  am: {
    ask: (title) => `${title} ምንድን ነው?`,
    askShort: (title) => `ስለ ${title} አስረዳኝ።`,
  },
  om: {
    ask: (title) => `${title} maali?`,
    askShort: (title) => `Waa'ee ${title} natti himi.`,
  },
  ti: {
    ask: (title) => `${title} እንታይ እዩ?`,
    askShort: (title) => `ብዛዕባ ${title} ግለጸለይ።`,
  },
  en: {
    ask: (title) => `What is ${title}?`,
    askShort: (title) => `Tell me about ${title}.`,
  },
};

const SYSTEM = {
  am: "አንተ ምንጭ AI ነህ። በአማርኛ በግልጽ እና በእውነታ መልስ ስጥ።",
  om: "Ati Minch AI dha. Afaan Oromootiin ifa fi dhugaa ta'een deebi'i.",
  ti: "ንስኻ ምንጭ AI ኢኻ። ብትግርኛ ብንጹርን ብሓቅን መልሲ ሃብ።",
  en: "You are Minch AI, an Ethiopian assistant. Answer clearly and factually.",
};

function rows() {
  const files = readdirSync(KNOWLEDGE_DIR).filter((name) => name.endsWith(".jsonl")).sort();
  const entries = [];
  for (const file of files) {
    const lines = readFileSync(join(KNOWLEDGE_DIR, file), "utf8").split("\n");
    for (const line of lines) {
      if (!line) continue;
      try {
        entries.push(JSON.parse(line));
      } catch {
        // A truncated shard line is skipped rather than failing the export.
      }
    }
  }
  return entries;
}

function pairs(entries) {
  const out = [];
  // A committed sample must not be 100% Amharic just because the shards load in
  // that order, so the cap applies per language.
  const perLanguage = new Map();
  for (const entry of entries) {
    if (!LANGS.includes(entry.language)) continue;
    const template = TEMPLATES[entry.language];
    if (!template || typeof entry.title !== "string") continue;
    const content = String(entry.content ?? "").trim();
    if (content.length < MIN_CONTENT) continue;
    if (PER_LANG) {
      const used = perLanguage.get(entry.language) ?? 0;
      if (used >= PER_LANG * 2) continue;
    }
    const answer = content.slice(0, MAX_CONTENT);
    // Two phrasings per entry: a definition and a "tell me about" request. The
    // same knowledge under two prompts teaches instruction-following, not facts.
    for (const ask of [template.ask, template.askShort]) {
      out.push({
        messages: [
          { role: "system", content: SYSTEM[entry.language] },
          { role: "user", content: ask(entry.title) },
          { role: "assistant", content: `${answer}\n\n— ${entry.attribution ?? "Minch knowledge pack"}` },
        ],
        metadata: {
          language: entry.language,
          source: "knowledge-corpus",
          entry_id: entry.id,
          category: entry.category ?? "general",
        },
      });
      perLanguage.set(entry.language, (perLanguage.get(entry.language) ?? 0) + 1);
      if (LIMIT && out.length >= LIMIT) return out;
    }
  }
  return out;
}

const all = rows();
console.log(`scanned ${all.length} entries from ${KNOWLEDGE_DIR}`);
const exported = pairs(all);
if (exported.length === 0) {
  console.error("no pairs produced; check --langs and the shard contents");
  process.exit(1);
}

mkdirSync(dirname(OUT), { recursive: true });
const existing = APPEND && existsSync(OUT) ? readFileSync(OUT, "utf8") : "";
const body = exported.map((pair) => JSON.stringify(pair)).join("\n") + "\n";
writeFileSync(OUT, existing + body);

const byLanguage = exported.reduce((acc, pair) => {
  const language = pair.metadata.language;
  acc[language] = (acc[language] ?? 0) + 1;
  return acc;
}, {});
console.log(`wrote ${exported.length} pairs to ${OUT}`, byLanguage);
