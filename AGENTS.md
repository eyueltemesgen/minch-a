# Repository notes for agents

## Build and test

```bash
cd backend
npm test          # node:test, 30+ cases, no network or DB required
npx tsc --noEmit
npm run build
```

The Android module in `app/` has never been compiled in this environment: there
is no JDK or Android SDK. `./gradlew assembleDebug` on a dev machine is the first
real check, and there is no Gradle wrapper committed yet.

## Vercel

| Fact | Value |
| --- | --- |
| Project | `minchai-api` (`prj_wwLSqEs7zJLHVyvEDMSndQDDIEDA`), team `novexa4` |
| Root Directory | `backend` |
| Production alias | `https://minchai-api.vercel.app` |
| Web client | `minchai` project, root `clients`, `https://minchai.vercel.app` |
| Git | `eyueltemesgen/minch-a`, production branch `main` |

Two deployment traps, both hit in practice:

1. `vercel deploy` from inside `backend/` uploads a tree whose root *is* backend,
   so the project's Root Directory setting then looks for `backend/backend`.
   Run the CLI from the repo root, or deploy through the v13 API with file paths
   prefixed `backend/`.
2. Files read from disk at request time (`backend/knowledge/*.jsonl`) are invisible
   to Vercel's file tracer. Without `outputFileTracingIncludes` in
   `next.config.ts` the deployed API ships with no shards and answers every
   question with "found nothing in the offline packs" while local tests pass.

## Inference

There is no third-party AI provider, by design. `MINCH_INFERENCE_URL` /
`LOCAL_MODEL_*` must point at a self-hosted OpenAI-compatible server. When none is
reachable, `/api/chat` and `/api/v1/chat/completions` answer extractively from the
knowledge shards and label it `local_knowledge_offline`; only unanswered questions
return `503 NO_PROVIDER`. Do not "fix" this by wiring a vendor API.

## Knowledge corpus

`backend/knowledge/generated/*.jsonl` holds 28,536 entries (am 9,372, om 1,834,
ti 316, en 17,000) built by `scripts/ingest-wikipedia.mjs` and committed so the
serverless bundle can read them. The same content is published to R2 as packs
(`wiki-<lang>-<shard>-<chunk>`), which is what devices sync.

    node scripts/ingest-wikipedia.mjs --langs am,om,ti        # native build (8-20 min)
    node scripts/ingest-wikipedia.mjs --langs en --curated    # curated English (~25 min)
    node scripts/ingest-wikipedia.mjs --langs en --curated --trim --cap 17000
    MINCH_ADMIN_TOKEN=... node scripts/ingest-wikipedia.mjs --publish-only

English is not crawled wholesale. `--curated` walks an embedded allowlist (~115
queries: Ethiopia and the Horn, health, agriculture, science, reference, sport)
and `--trim --cap` keeps every entry mentioning the Horn first, then the earlier
queries. Widen the list, not the cap: 28.5k is the size where a linear scan stays
under 100 ms warm.

`backend/knowledge/knowledge-index.bin` is the pre-built index (`npm run
knowledge:index`, ~3 s). It stores entries with their token sets plus document
frequencies, so a cold start skips tokenising every shard. Load at 28.5k entries
is ~0.64 s against ~1.25 s for 11.5k through the shard path — 4.4x the corpus at
half the time. It is uncompressed v8: gzip would add ~210 ms per cold start.
The loader verifies a signature over shard names and sizes and falls back to
parsing shards when the index is missing or stale, so always rebuild after
ingesting. `v8.deserialize` is tied to the Node major version; a mismatch also
falls back.

Ingestion rules that matter: stubs under 200 chars are dropped, disambiguation is
skipped, every entry carries a CC BY-SA 4.0 attribution line, and entries are
deduped by page id (pagination returns the same page twice when an article moves
mid-crawl). After publishing, the script replaces the manifest for its own stems;
`upload_pack` merges and would otherwise keep counts for pack ids that no longer
exist.

Ceiling of this design: the whole corpus is loaded into memory per lambda and
scanned linearly, which is fine at ~28k entries (70-100 ms warm, 56 MB index) but
dies near 1M (1 GB bundle, seconds per query). Beyond that the server needs
Postgres FTS and the full corpus belongs on devices, which already index with
SQLite FTS4. The next cold-start lever is not the index: `@prisma/client` is
imported at module scope through `conversation-store` and `rag`, which costs more
than the index load on a cold request.

## Answering and the no-match path

`searchLocalKnowledge` normalises before scoring: Ethiopic homophones fold
(ሐ/ሀ, ጸ/ፀ, ዐ/አ), Amharic prefixes (የ/በ/ለ/ከ) and plurals (ዎች) are stripped when a
real stem remains, and question words in am/om/ti are stopwords. Tokens that miss
exactly are matched against the corpus vocabulary by bounded edit distance (1 for
short tokens, 2 for longer), discounted to 0.75 so a typo never outranks a real
match. Do not add vowel collapsing: it turned "coffee" into "coffe".

Confidence needs a score, IDF-weighted title coverage and the key term. Score
alone let "Who won the 2018 World Cup final?" answer from a "2027 Ethiopian Cup"
article because the word "cup" matched a title. Coverage is now weighted by
inverse document frequency, so a bare year cannot carry a question the way
"world" does, and the question's most distinctive term (`keyMatched`) must appear
in the title. Both routes require `coverage >= 0.6` and `keyMatched`;
`MINCH_KNOWLEDGE_FIRST` (default on) answers from packs when confident;
`MINCH_KNOWLEDGE_CONFIDENCE` (default 2) is the score floor. At 0.6 the same
question still refuses while "When was the Battle of Adwa?" (0.89) and "What is
the population of Addis Ababa?" (0.72) answer. The catch: a question whose verb is
absent from the title ("How do I prevent malaria?" -> "Eradication of malaria",
0.52) is refused with a suggestion instead of answered.

Language is a preference, not a filter. `searchLocalKnowledge` re-runs unfiltered
when the asked language has no entry, and `knowledge/synonyms.json` (89 concepts,
388 forms across en/am/om/ti) bridges the vocabulary at weight 0.85 so "buna"
reaches ቡና and "coffee". Coverage counts the *asked* tokens only, otherwise the
added forms would dilute it and a bridged hit could never be confident.
`detectLanguageHint` uses explicit non-letter lookarounds: `\b` is defined against
ASCII word characters and never fires inside Ethiopic script, which silently made
every Tigrinya question Amharic.

Streaming and the offline answer are easy to get wrong: `KnowledgeFirst` must be
thrown *inside* the ReadableStream's try block. Outside it the error escapes
`start()` and the response dies as "failed to pipe response" (500) instead of
streaming the knowledge answer.

When nothing is confident and no provider is configured, `/api/chat` returns 200
with `finishReason: "no_match"`, a refusal in the asker's language, and up to
three `suggestions` (partial token hits first, trigram similarity as a last
resort). The question is logged to R2 under `memory/unanswered/<date>/` — that is
the demand signal for the next ingestion run. `/api/v1` already answered such
queries with a 200 refusal, so only the chat route needed this.

## Learning from conversations

Every answered turn is written to R2 under `memory/exchanges/<date>/<messageId>.json`,
ratings under `memory/ratings/...` (one object per record — R2 has no append, and
a shared daily file loses writes when two lambdas interleave). `POST
/api/memory/promote` with the admin token turns thumbs-up pairs into the
`memory-learned` pack that devices sync. Unrated answers never promote: a wrong
answer in the corpus would be cited confidently forever.

This is retrieval memory, not training. Weights change only through the separate
QLoRA pipeline, which needs a GPU.

## Secrets

`backend/.env.local` holds local R2 and admin tokens and is gitignored. Nothing
secret is committed; `git ls-files | grep env.local` should stay empty.
