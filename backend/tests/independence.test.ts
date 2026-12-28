/**
 * Independence guardrails.
 *
 * Minch must answer without any third-party LLM. The teacher CLI is allowed to
 * call one (it runs on a developer machine and only produces training data), so
 * the rule is about the *runtime*: nothing under src/ may import a vendor SDK,
 * read a vendor key, or hardcode a vendor endpoint.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const SRC = "src";

function sourceFiles(dir = SRC, found: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      sourceFiles(path, found);
    } else if (path.endsWith(".ts") || path.endsWith(".tsx")) {
      found.push(path);
    }
  }
  return found;
}

const files = sourceFiles();

const FORBIDDEN_SDK = [
  /from\s+["']openai["']/,
  /from\s+["']@anthropic-ai\/sdk["']/,
  /from\s+["']@google\/generative-ai["']/,
  /from\s+["']@google-cloud\/aiplatform["']/,
  /from\s+["']cohere-ai["']/,
  /from\s+["']replicate["']/,
  /from\s+["']groq-sdk["']/,
];

const FORBIDDEN_HOSTS = [
  /api\.openai\.com/,
  /api\.anthropic\.com/,
  /generativelanguage\.googleapis\.com/,
  /openrouter\.ai/,
  /api\.groq\.com/,
  /api\.cohere\.(ai|com)/,
];

const FORBIDDEN_KEYS = [
  /OPENAI_API_KEY/,
  /ANTHROPIC_API_KEY/,
  /GEMINI_API_KEY/,
  /GOOGLE_API_KEY/,
  /OPENROUTER_API_KEY/,
];

test("runtime source imports no third-party LLM SDK", () => {
  const offenders = [];
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const pattern of FORBIDDEN_SDK) {
      if (pattern.test(text)) offenders.push(`${file}: ${pattern}`);
    }
  }
  assert.deepEqual(offenders, [], `vendor SDK import found in runtime code:\n${offenders.join("\n")}`);
});

test("runtime source hardcodes no third-party LLM host", () => {
  const offenders = [];
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const pattern of FORBIDDEN_HOSTS) {
      if (pattern.test(text)) offenders.push(`${file}: ${pattern}`);
    }
  }
  assert.deepEqual(offenders, [], `vendor endpoint found in runtime code:\n${offenders.join("\n")}`);
});

test("runtime source reads no third-party LLM key", () => {
  const offenders = [];
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const pattern of FORBIDDEN_KEYS) {
      if (pattern.test(text)) offenders.push(`${file}: ${pattern}`);
    }
  }
  assert.deepEqual(offenders, [], `vendor key reference found in runtime code:\n${offenders.join("\n")}`);
});

test("inference is configured only through the self-hosted hooks", () => {
  const env = readFileSync("src/lib/env.ts", "utf8");
  assert.match(env, /SELF_HOSTED_LLM_URL/);
  assert.match(env, /INFERENCE_API_KEY/);
  // The schema must not grow a vendor key while nobody is looking.
  for (const pattern of FORBIDDEN_KEYS) {
    assert.doesNotMatch(env, pattern);
  }
});

test("the teacher CLI is the only place a vendor key is read", () => {
  const teacher = readFileSync("scripts/teacher-generate.mjs", "utf8");
  assert.match(teacher, /GEMINI_API_KEY/);
  const imports = /(?:from\s+|require\()\s*["'][^"']*teacher-generate/;
  const importedByRuntime = files.filter((file) => imports.test(readFileSync(file, "utf8")));
  assert.deepEqual(importedByRuntime, [], "runtime code must not import the teacher CLI");
});
