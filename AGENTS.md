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

`backend/knowledge/generated/*.jsonl` holds 11,522 Wikipedia entries (am 9,372,
om 1,834, ti 316), built by `scripts/ingest-wikipedia.mjs` and committed so the
serverless bundle can read them. The same content is published to R2 as 18 packs
(`wiki-<lang>-<shard>-<chunk>`), which is what devices sync.

    node scripts/ingest-wikipedia.mjs --langs am,om,ti   # build (8-20 min)
    MINCH_ADMIN_TOKEN=... node scripts/ingest-wikipedia.mjs --publish-only

Ingestion rules that matter: stubs under 200 chars are dropped, disambiguation is
skipped, every entry carries a CC BY-SA 4.0 attribution line, and entries are
deduped by page id (pagination returns the same page twice when an article moves
mid-crawl). After publishing, the script replaces the manifest for its own stems;
`upload_pack` merges and would otherwise keep counts for pack ids that no longer
exist.

Ceiling of this design: the whole corpus is loaded into memory per lambda and
scanned linearly, which is fine at ~10k entries (200 ms warm) but dies near 1M
(1 GB bundle, seconds per query). Beyond that the server needs Postgres FTS and
the full corpus belongs on devices, which already index with SQLite FTS4.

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
