/**
 * Resolves the `@/…` path alias for `node --test`.
 *
 * The app compiles through Next, which understands tsconfig paths; Node does
 * not. Without this, any module the tests touch that imports `@/lib/...` fails
 * to load, which pushed earlier tests towards copies of the code instead of the
 * real thing.
 */
import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";

const SRC = new URL("../src/", import.meta.url);

export async function resolve(specifier, context, nextResolve) {
  if (!specifier.startsWith("@/")) {
    return nextResolve(specifier, context);
  }
  const base = new URL(specifier.slice(2), SRC);
  const candidates = [base, `${base.href}.ts`, `${base.href}.tsx`, `${base.href}/index.ts`];
  for (const candidate of candidates) {
    const href = typeof candidate === "string" ? candidate : candidate.href;
    if (existsSync(new URL(href))) {
      return nextResolve(href, context);
    }
  }
  return nextResolve(specifier, context);
}
