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
3. The root `.vercelignore` excludes `/clients` so backend deploys stay small.
   A client deploy therefore needs that file swapped for a backend-excluding
   version, plus `.vercel/project.json` repointed at `minchai`; restore both
   afterwards or the next `minchai-api` deploy silently uploads the wrong tree.

### Postgres (Supabase)

`db.<ref>.supabase.co` is IPv6-only and unreachable from Vercel and most IPv4
hosts, so every tool must use the Supavisor pooler:

| Use | URL |
| --- | --- |
| Migrations (`prisma db push`, `db execute`) | `aws-1-eu-west-1.pooler.supabase.com:5432` |
| Runtime (serverless) | same host `:6543` with `?pgbouncer=true&connection_limit=1` |

The direct host hanging for minutes is the symptom; the pooler answers in
seconds. `prisma/sql/pgvector-indexes.sql` holds the HNSW + trigram indexes and
is applied with `npx prisma db execute --file ...`.

### Developer portal and admin

| Surface | Path | Auth |
| --- | --- | --- |
| Portal | `/developers` | scrypt password + `minch_dev_session` cookie (token hashed at rest) |
| Admin | `/admin` | `ADMIN_SECRET` (or admin-role login) via `x-admin-secret` |
| Public API | `/v1/chat/completions` | `Authorization: Bearer minch_live_…` |

`/v1/*` is a rewrite of `/api/v1/*` with permissive CORS, so the documented
endpoint matches what developers paste into their clients. Every API call writes
one `usage_logs` row; the write is awaited because a fire-and-forget promise is
dropped when the serverless function freezes. Quota checks read that table, so
`usage_logs` must exist before the first request after a cold deploy.

## Inference

There is no third-party AI provider, by design, and `tests/independence.test.ts`
fails the build if one appears in `src/` (no vendor SDK, no vendor host, no vendor
key). The provider chain is:

1. `SELF_HOSTED_LLM_URL` (+ `SELF_HOSTED_LLM_MODEL`, `INFERENCE_API_KEY`) — the
   documented hook. Point it at `ml/serve/hf-space` (always-on CPU Space) or a
   Kaggle GPU tunnel; it wins over every other node.
2. `LOCAL_MODEL_ENDPOINTS` / `LOCAL_MODEL_URL` / `LOCAL_MODEL_FALLBACK_URL` — older
   self-hosted nodes, kept for failover.
3. `MINCH_INFERENCE_URL` — the single-URL alias.
4. Knowledge-first extraction from the shards, labelled `local_knowledge_offline`.

When a provider is configured, `/api/chat` always hands it the matched Ethiopian
entries as grounding context, so the model answers in the asker's language from
our corpus rather than from its own memory. Unanswered questions return a 200
refusal (`no_match`) plus filtered suggestions — never a guess.

## Self-hosted model servers

`ml/serve/hf-space` is a Docker Space running `ghcr.io/ggml-org/llama.cpp:server`
with `bartowski/Qwen2.5-3B-Instruct-GGUF` Q4_K_M on the free CPU tier, port 7860,
OpenAI-compatible `/v1/chat/completions`, model alias `minch-ai-v1`.
`node scripts/publish-hf-space.mjs --wait 900` creates/updates it from the CLI and
waits for `/health`; it needs `HF_TOKEN`.

**Docker Spaces are no longer free.** Hugging Face answers repo creation with
`402`: "Static Spaces are free for everyone, but hosting Gradio and Docker
Spaces on free cpu-basic requires a PRO subscription", and the Spaces docs say
"Gradio and Docker Spaces run on compute and require a paid plan to create: PRO
for personal accounts, Team or Enterprise for organizations". A static Space
cannot run llama.cpp, so the Space path needs PRO or another Docker host. The
publish script now prints these options on `402` (exit code 2) instead of a raw
error. Verified against account `eyueltemesgen17` (`isPro: false`).

## Self-hosted inference: what is proven and what blocks it

- `models/base/Qwen2.5-3B-Instruct-Q4_K_M.gguf` (1.93 GB) is in R2; that is the
  key `serve_minch_kaggle.ipynb` falls back to. `ml/upload_model_r2.py` uploads
  and verifies (use `--latest` only for a real fine-tune).
- The full chain was validated locally against the real 3B weights through a
  public `cloudflared` quick tunnel: `/v1/models` 200, streamed
  `/v1/chat/completions`, backend `/api/health` with
  `providers: [{id: self-hosted}]`, and `/api/chat` streaming with
  `provider: self-hosted`.
- `Qwen2.5-3B-Instruct` mangles Ethiopic: "ሰላም! እንዴት ነህ?" comes back with
  ASCII fragments ("ነ thee") and, at temperature 0.7, occasional Chinese. That
  is a vocabulary/quality limit of the base model, not a wiring bug; the QLoRA
  fine-tune is the fix. Keep the temperature at or below 0.4 when the Chinese
  leakage becomes visible.
- The system prompt used to enumerate the four languages, which made the model
  answer English greetings in Persian or Japanese. `src/lib/prompt.ts` now says
  one thing: "Answer in the language and script the user writes in."

Two things the local image test pinned down, do not regress them:

* `MODEL_FILE` may contain a subdirectory (`tinyllamas/stories15M-q8_0.gguf`), so
  the build makes the parent directory before downloading.
* Grounding is capped by `MINCH_GROUNDING_MAX_CHARS` (2000). Uncapped Amharic
  grounding measured 2168 prompt tokens, which a 2-vCPU Space spends ~30 s
  pre-filling before the first token, and `GENERATION_TIMEOUT_MS` is 55 s.

Smoke test without the 2 GB download:

```bash
docker build -t minch-inference:tiny --build-arg MODEL_REPO=ggml-org/models \
  --build-arg MODEL_FILE=tinyllamas/stories15M-q8_0.gguf ml/serve/hf-space
docker run -d --name smoke -p 7860:7860 minch-inference:tiny
curl -s localhost:7860/health && curl -s localhost:7860/v1/models
```

`ml/kaggle/` holds the free-GPU pair: `train_minch_kaggle.ipynb` (QLoRA → GGUF →
R2) and `serve_minch_kaggle.ipynb` (llama.cpp + cloudflared tunnel). Weights land
at `models/minch-ai-v1-Q4_K_M.gguf` with a `models/latest.json` pointer, so
retraining never needs a Vercel change.

## Teaching (`/teach`)

`GET /teach?token=<MINCH_ADMIN_TOKEN>` is the editor console: it lists the
unanswered queue and writes answers through `POST /api/teach` (admin token).
Taught entries are stored one object per entry at `memory/learned/<id>.json`,
merged into the live search corpus on the next request (30 s cache,
`learnedVersion()` invalidation) and republished as the `memory-learned` pack.
`scripts/teacher-generate.mjs` is the only place a third-party model is used: it
runs offline on a developer machine with `GEMINI_API_KEY` to draft answers, then
publishes through the same admin endpoint. Runtime never touches it.

## Knowledge corpus

`backend/knowledge/generated/*.jsonl` holds 28,522 entries (am 9,372, om 1,834,
ti 316, en 17,000) built by `scripts/ingest-wikipedia.mjs` and committed so the
serverless bundle can read them. The serialised index now lives beside them at
`backend/knowledge/generated/knowledge-index.bin` (regenerated by `prebuild`), so
a deploy that swaps the corpus also swaps the index instead of trusting a stale
one. Packs are published to R2 for archival and for the training set, **not** for
device sync: `GET /api/r2/packs` is admin-only now.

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

This is retrieval memory, not training. Weights change only through the QLoRA
pipeline (`ml/train_qlora.py`, `ml/kaggle/train_minch_kaggle.ipynb`), which needs
a GPU. `backend/scripts/export-qlora.mjs` turns the corpus into instruction pairs
(`--per-lang 150` for a balanced committed sample) and
`scripts/export-dataset-r2.mjs` uploads the gzipped set to
`datasets/qlora/minch-qlora-v1.jsonl.gz`.

## Secrets

`backend/.env.local` holds local R2 and admin tokens and is gitignored. Nothing
secret is committed; `git ls-files | grep env.local` should stay empty.

## Self-hosted inference (live)

Production points at a Kaggle GPU session through a permanent ngrok domain, not
at any third-party API:

- tunnel: `https://uniformly-skilled-galley.ngrok-free.dev` (ngrok free static
  domain, one session at a time)
- Vercel `minchai-api`: `MINCH_INFERENCE_URL` and `SELF_HOSTED_LLM_URL` =
  `<tunnel>/v1`, `MINCH_INFERENCE_MODEL` and `SELF_HOSTED_LLM_MODEL` =
  `minch-ai-v1`, `MINCH_ENABLE_MOCK_PROVIDER=false`, no `FALLBACK_*` variables
- serving cell: `ml/kaggle/onecell_serve.py` (GGUF from `bartowski`, llama.cpp
  with `-DGGML_CUDA=ON`, CPU fallback, `llama-server --alias minch-ai-v1`)
- wiring: `scripts/watch_tunnel.py` sets those variables, deploys, then proves
  `/api/health` and posts am/om/ti/en greetings; pass `WATCH_URL=<tunnel>` for a
  static domain, or R2 credentials to follow `models/tunnel.json`

The deploy must run from the **repository root**: the Vercel project's Root
Directory is `backend`, so deploying from `backend/` fails with "Root Directory
backend does not exist". The team slug is `novexa4`; `npm i -g vercel` fails with
EACCES here, so install it under `/tmp` (`npm i vercel` in a scratch dir) and call
`node_modules/.bin/vercel deploy --prod --yes --archive=tgz --scope novexa4`. A dead Kaggle session degrades latency, never
availability: re-run the cell, the hostname is unchanged, and Vercel needs no
edit.

## Fine-tuning

`ml/train_qlora.py` trains QLoRA on `data/qlora-dataset.jsonl` (5,000 rows,
1,250 each am/en/om/ti), merges, converts to GGUF and publishes
`models/minch-ai-v1-Q4_K_M.gguf`, the alias `models/minch-ai-v1.gguf`, and
`models/latest.json`. `ml/kaggle/onecell_train.py` is the one-cell Kaggle runner
for it; `ml/kaggle/onecell_serve.py` prefers `models/latest.json` from R2, so a
fresh fine-tune reaches production by re-running the serve cell.

Labels are masked over the prompt (`encode_example`): the chat template is a
prefix of the full rendering, so tokenising both and masking the overlap is
exact. Context is 2048 because the longest row is 1663 tokens; at 1024 eighty
answers were cut in half.

A CUDA llama.cpp configure on Kaggle needs
`-DCMAKE_EXE_LINKER_FLAGS="-L/usr/local/cuda/lib64/stubs -lcuda"`, otherwise
CMake cannot resolve `CUDA::cuda_driver` and the build silently degrades to CPU.
Those flags are only valid next to `-DGGML_CUDA=ON`. `build_llama_cpp()` builds
the quantiser CPU-only by default and takes `cuda=True` to opt in, because
`-lcuda` in a `GGML_CUDA=OFF` configure fails at compiler detection with
`/usr/bin/ld: cannot find -lcuda` (Kaggle ships the driver only as a stub).

The chat route answers from the knowledge packs only when no provider is
configured; a reachable model always writes the answer, with the matched
entries as grounding. Quoting packs while a model is up produced raw Wikipedia
dumps (four articles, URLs and "reference 1" debris included). Grounding drops
any hit whose title coverage is under 0.05, because "ስምህ ማን ነው?" matched an
article about the Lord's Prayer. Courtesy words are removed from the query
before scoring, or "ሰላም" ranks the town ፍኖተ ሰላም above the coffee entries. Identity
questions get `buildIdentityAnswer` prepended in the asker's language, since a
3B model does not reliably introduce itself.

The dataset is built by `backend/scripts/build_minch_dataset.py`, not by the
older `export-qlora.mjs`. That exporter turned raw Wikipedia into answers and
produced the degenerate adapter: Tchaikovsky's 1812 Overture in Amharic,
"reference 1 http://…" tails, 640-character paragraphs. The builder composes
121 curated facts (each written separately in all four languages), 18 dialogue
rows, 12 advice rows and 2,002 compressed Horn-of-Africa corpus rows. Rows are
rejected if they contain CJK, a URL or a citation tail, and am/ti answers must
be Ge'ez-dominant.

Re-run it after editing the banks:

```
cd backend/scripts && python3 build_minch_dataset.py --knowledge ../knowledge \
  --out ../../data/qlora-dataset.jsonl
```

Checkpoints live under `models/minch-ai-v1/checkpoints/` and
`models/minch-ai-v1/adapter-last/`. `--resume-from` is opt-in, so a stale
snapshot is never picked up by accident, but clear both prefixes before a run
that must start at step 1; a running Kaggle session re-uploads them every
thirty minutes.


