# Minch AI (ምንጭ AI)

**The Gemini of Ethiopia — the source of Ethiopian intelligence.**

Minch AI is an open, multilingual AI assistant built for Ethiopia first: Amharic (Ge'ez script), Afaan Oromoo (Qubee), Tigrinya and English. This repository is the foundation monorepo — dataset, fine-tuning pipeline, inference backend and a mobile-first Gemini-style web client — designed to run on free or low-cost infrastructure while the model and data grow.

> **Status: v0.1 foundation.** The application, APIs, schema and training pipeline are implemented and verified (lint, type-check, production build). Model weights, a seeded knowledge base and published benchmarks are the next milestones — see [Roadmap](#roadmap).

---

## Why Minch

- **120M+ Ethiopians** work across four languages; global assistants still answer Amharic and Afaan Oromoo poorly.
- **Mobile-first, low-bandwidth by default.** The client ships no animation or state-management libraries, streams responses over SSE, keeps chats locally and stays usable on 2G/3G.
- **Sovereign and transparent.** Open dataset, open training code, open adapters (`minch-ai/minch-1-lora`), self-hostable inference.
- **“ምንጭ” means spring — the source.** The product promise is a trusted source of Ethiopian knowledge, language and reasoning.

## What is in this repository

| Directory  | What it contains                                                                                            | Stack                                                        |
| ---------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `dataset/` | 25-prompt multilingual evaluation benchmark + validator that enforces schema, Ethiopic integrity and dedupes | Python 3.12, stdlib only                                     |
| `training/`| QLoRA fine-tuning for a free 16 GB T4 (Kaggle/Colab), exports PEFT adapters and pushes to the HF Hub        | Transformers, PEFT, TRL, bitsandbytes                        |
| `backend/` | OpenAI-compatible provider router (vLLM/Ollama → free fallback API → dev mock), streaming chat, RAG, feedback, Telegram | Next.js 15 App Router, TypeScript, Zod, Prisma, Postgres + pgvector |
| `clients/` | Gemini-style workspace UI: collapsible sidebar, model/language switching, streaming chat, feedback, PWA      | Next.js 15, React 19, Tailwind CSS 4                         |

## Architecture

```
┌────────────────────────────────────────────────────────────────────┐
│ clients/  Next.js 15 · React 19 · Tailwind 4                        │
│ Gemini-style workspace · SSE streaming · localStorage-first        │
│ /api/* is rewritten server-side to MINCH_BACKEND_URL               │
└───────────────────────────────┬────────────────────────────────────┘
                                │ POST /api/chat (SSE)
┌───────────────────────────────▼────────────────────────────────────┐
│ backend/  Next.js route handlers (Node runtime)                    │
│                                                                    │
│  Provider router ──► llama.cpp Space (SELF_HOSTED_LLM_URL)         │
│        │        └─► Kaggle GPU tunnel / vLLM / Ollama (LOCAL_*)    │
│        └──────────► knowledge-first extraction (always available)  │
│                                                                    │
│  RAG (pgvector) · Prisma sessions/conversations/messages/feedback  │
│  Telegram webhook · rate limiting · Zod validation                 │
└───────────────┬───────────────────────────────┬────────────────────┘
                │                               │
      Postgres 16 + pgvector            Telegram Bot API
                │
┌───────────────▼────────────────────────────────────────────────────┐
│ training/  QLoRA 4-bit NF4 on 16 GB T4 → PEFT adapter              │
│ dataset/   25-prompt eval benchmark + validator                    │
│ Adapters: huggingface.co/minch-ai/minch-1-lora                     │
└────────────────────────────────────────────────────────────────────┘
```

**Request path for a chat turn**

1. The client sends messages, language, UI model and capability flags to `/api/chat`.
2. The backend validates and rate-limits the request, optionally retrieves Ethiopian knowledge chunks (pgvector), and builds a language-aware system prompt.
3. The provider router streams tokens from the first healthy provider in the chain and emits SSE events: `ready`, `meta`, `delta`, `done` (or `error`).
4. Without a database the response is still streamed; persistence and feedback are skipped gracefully (`persisted: false`, feedback `202`).

## Repository layout

```
minch-a/
├── dataset/
│   ├── eval_benchmark.json        # 25 prompts: am, om, ti, en
│   └── validate_dataset.py        # schema + UTF-8/Ethiopic + duplicate checks
├── training/
│   ├── finetune_minch_qlora.py    # QLoRA trainer + PEFT export + optional HF push
│   └── requirements.txt
├── backend/
│   ├── prisma/
│   │   ├── schema.prisma          # Session, Conversation, Message, Feedback, Knowledge*
│   │   └── sql/pgvector-indexes.sql
│   ├── scripts/set-telegram-webhook.mjs
│   ├── tests/                     # node:test suites (SigV4, packs, offline knowledge)
│   └── src/
│       ├── app/api/{chat,feedback,health,telegram}/route.ts
│       ├── app/api/v1/{chat/completions,models,usage}/route.ts
│       ├── app/api/{keys,plans,r2/packs}/route.ts
│       └── lib/                   # env, providers, RAG, prompt, SSE, rate limit, Prisma
│                                  # r2-storage (SigV4), r2-packs, devapi/{keys,plans,knowledge}
├── app/                           # Android client (Jetpack Compose + SQLite/FTS4)
│   ├── build.gradle.kts
│   └── src/main/java/ai/minch/app/
│       ├── data/                  # MinchSqliteKnowledgeStore, MinchR2KnowledgeSync
│       ├── nlu/                   # MinchNlu: normalisation, synonyms, fuzzy match
│       └── net/                   # MinchAiService: self-hosted SSE client
├── clients/
│   ├── public/minch-logo.svg      # geometric luminous-spring mark
│   ├── public/favicon.svg
│   └── src/
│       ├── app/                   # layout, design tokens, page
│       ├── components/            # sidebar, top nav, prompt box, messages, settings
│       └── lib/                   # SSE client, chat store, i18n, storage
├── package.json                   # npm workspaces: backend, clients
└── README.md
```

---

## Quick start

**Prerequisites:** Node.js ≥ 20.9 (`.nvmrc` pins 24), npm ≥ 10, Python ≥ 3.12 for the dataset/training scripts. Postgres is optional for a first run.

```bash
git clone <your-fork-url> minch-core
cd minch-core
npm install
npm run prisma:generate          # also runs automatically via postinstall when scripts are allowed

cp backend/.env.example backend/.env.local
cp clients/.env.example clients/.env.local
# First run without any model endpoint: enable the deterministic mock provider
#   backend/.env.local  →  MINCH_ENABLE_MOCK_PROVIDER=true

npm run dev
```

| Service    | URL                        |
| ---------- | -------------------------- |
| Web client | http://localhost:3000      |
| Backend    | http://localhost:3001      |
| Health     | http://localhost:3001/api/health |

The client proxies `/api/*` to `MINCH_BACKEND_URL` (default `http://localhost:3001`), so open **http://localhost:3000** — not the backend — to use the app.

> npm 12 blocks install scripts by default. If Prisma Client was not generated, run `npm run prisma:generate` explicitly.

### Verify the repository

```bash
npm run lint
npm run typecheck
npm run build
npm run validate:dataset
```

All four commands must pass before a pull request is merged.

---

## Dataset: `dataset/eval_benchmark.json`

A 25-prompt benchmark spanning:

- **Languages:** English (13), Amharic (5), Afaan Oromoo (4), Tigrinya (3).
- **Categories:** knowledge (6), math (5), conversation (3), translation (3), science (3), coding (3), culture (2).
- **Scope:** Ethiopian general knowledge and culture, Grade 12 maths/science reasoning, coding tasks, cross-language translation, everyday conversation.

Each entry is validated against a strict schema and includes a `reference` answer plus optional `rubric`/`tags` metadata:

```json
{
  "id": "amh-001",
  "category": "conversation",
  "language": "am",
  "script": "ethiopic",
  "difficulty": "easy",
  "prompt": "ሰላም! ስምህ ማን ነው? ...",
  "reference": "ሰላም! እኔ ምንጭ AI እባላለሁ ..."
}
```

### Run the validator

```bash
python3 dataset/validate_dataset.py                  # validate, then remove duplicates in place
python3 dataset/validate_dataset.py --check          # CI mode: never writes
python3 dataset/validate_dataset.py --file other.json --min-entries 10
```

The validator enforces:

1. **UTF-8 and schema** — top-level object, required fields, enums, length limits, unique IDs.
2. **Script integrity** — Amharic and Tigrinya entries must contain Ge'ez characters and no Latin transliteration; Afaan Oromoo must be Latin/Qubee; no replacement characters, control characters or mojibake; text must be NFC.
3. **Duplicates** — same language + normalised prompt is removed, with a report.
4. **Coverage** — all four languages and required categories are present.

Exit codes: `0` clean, `1` validation failed, `2` unreadable/invalid JSON.

---

## Independence: the $0 stack

Minch answers with **no third-party AI API** at any point in production. Five
free pieces, each replaceable:

| Piece | Where | Role |
| ----- | ----- | ---- |
| Vercel serverless | `backend/` | API, knowledge index, routing |
| Cloudflare R2 | packs, `memory/`, `models/`, `datasets/` | storage of record |
| Hugging Face Space | `ml/serve/hf-space` | always-on CPU llama.cpp server |
| Kaggle free T4 | `ml/kaggle/` | QLoRA training + burst GPU serving |
| Curated corpus | `backend/knowledge/` | 28.5k entries, answers without any model |

```bash
# 1. the model server (needs HF_TOKEN, free CPU tier)
node scripts/publish-hf-space.mjs --wait 900
#    -> https://<user>-minch-inference.hf.space/v1

# 2. point production at it
printf '%s' "https://<user>-minch-inference.hf.space/v1" | vercel env add SELF_HOSTED_LLM_URL production
printf '%s' "minch-ai-v1" | vercel env add SELF_HOSTED_LLM_MODEL production
printf '%s' "false"       | vercel env add MINCH_ENABLE_MOCK_PROVIDER production

# 3. verify
curl -s https://minchai-api.vercel.app/api/health | jq '{inferenceConfigured, selfHostedLlm}'
```

`tests/independence.test.ts` fails if a vendor SDK, host or key appears in
`backend/src`. The single exception is `backend/scripts/teacher-generate.mjs`: an
offline CLI that drafts answers with `GEMINI_API_KEY` on a developer machine and
publishes them through `/api/teach`. Nothing at runtime imports it.

### Teaching and improving

* **`/teach`** (`https://minchai-api.vercel.app/teach?token=…`) lists questions
  the packs could not answer and publishes written answers that go live on the
  next query.
* **`backend/scripts/export-qlora.mjs`** turns the corpus into instruction pairs
  (`--per-lang 150` for the committed sample, no flag for the full set).
* **`ml/train_qlora.py`** / `ml/kaggle/train_minch_kaggle.ipynb` fine-tune
  Qwen2.5-3B and publish `models/minch-ai-v1-Q4_K_M.gguf` plus
  `models/latest.json` to R2; both servers read that pointer, so retraining never
  touches Vercel.

## Training: multilingual QLoRA on a free T4

`training/finetune_minch_qlora.py` fine-tunes a multilingual base with 4-bit NF4 quantization, gradient checkpointing and PEFT LoRA, and fits a free 16 GB Tesla T4.

| Setting | Value | Why |
|---|---|---|
| Base model | `unsloth/Qwen3-8B-bnb-4bit` | text-only, 100+ languages, Apache-2.0; see model notes below |
| LoRA | `r=32`, `lora_alpha=64` | enough capacity for three new scripts |
| Target modules | `all-linear` **+ `embed_tokens` + `lm_head`** | remaps Ge'ez sub-word vectors instead of emitting broken tokens |
| Data | `am` / `om` / `ti` / `en`, balanced | equal share per language, interleaved every batch |

Note on base models: `CohereForAI/aya-expanse-8b` is **not** usable here — it covers 23 languages (no Amharic, Afaan Oromoo or Tigrinya) and is CC-BY-NC-4.0. The trainer refuses it by name. Qwen's tokenizer spends ~1.2 tokens per Ge'ez character (0.77 chars/token versus 3.60 for English), which is why the embeddings are trained too.

**Kaggle / Colab**

```bash
pip install -r training/requirements.txt

# 1. Assemble the multilingual dataset from open corpora
#    (knowledge/training-seed.jsonl is merged in when present)
python training/minch_data.py --per-language 1500
#    opus-100 am↔en parallel text, wikimedia/wikipedia (am, om, ti),
#    databricks/dolly-15k (en), plus the curated seed file

# 2. Train, evaluate nine held-out Ge'ez prompts, then export
python training/finetune_minch_qlora.py   --dataset dataset/train_minch_multilingual.jsonl   --require-eval-pass   --push-to-hub
```

`training/finetune_minch_kaggle.ipynb` runs the same steps as a notebook: build data → train → evaluate → export. The evaluation writes `training/outputs/minch-1-eval.json` with three Amharic, three Afaan Oromoo and three Tigrinya prompts scored for Ge'ez script coverage, CJK contamination and mojibake; `--require-eval-pass` blocks the export when any prompt still produces broken script.

Key flags: `--model`, `--model-profile`, `--dataset`, `--build-data`, `--per-language`, `--output-dir`, `--max-seq-length`, `--epochs`, `--batch-size`, `--grad-accum`, `--learning-rate`, `--lora-r`, `--lora-alpha`, `--lora-target-modules`, `--backend {transformers,unsloth}`, `--skip-eval`, `--require-eval-pass`, `--export-gguf`, `--push-to-hub`. Run `--help` for the full list.

The adapter is written to `training/outputs/minch-1-lora` in standard PEFT format (`adapter_config.json` + weights) and can be served directly:

```bash
# Example vLLM serving with the LoRA adapter (flags vary by vLLM version)
vllm serve unsloth/Qwen3-8B-bnb-4bit \
  --enable-lora \
  --lora-modules minch-1=minch-ai/minch-1-lora \
  --max-model-len 4096
```

Then point the backend at it:

```bash
MINCH_INFERENCE_URL=http://localhost:8000/v1
MINCH_INFERENCE_MODEL=minch-1
```

---

## Backend

### Environment variables (`backend/.env.local`)

| Variable | Default | Purpose |
| --- | --- | --- |
| `SELF_HOSTED_LLM_URL` | — | **The hook.** Base URL of our own OpenAI-compatible server, e.g. `https://<user>-minch-inference.hf.space/v1` or a Kaggle tunnel. Takes priority over every other node. |
| `SELF_HOSTED_LLM_MODEL` | `minch-ai-v1` | Model alias the server reports on `/v1/models`. |
| `INFERENCE_API_KEY` | — | Bearer token for that server (matches the Space's `MINCH_INFERENCE_API_KEY`). |
| `MINCH_INFERENCE_URL` | — | Older single-URL alias for self-hosted vLLM / Ollama / llama.cpp. |
| `MINCH_ENABLE_MOCK_PROVIDER` | `false` | Development-only canned provider. Keep `false` in production. |
| `MINCH_GROUNDING_MAX_CHARS` | `2000` | Characters of corpus grounding handed to the model. A CPU Space pre-fills the whole Vercel budget if this is unbounded, and Ge'ez costs ~1.2 tokens per character. |
| `MINCH_INFERENCE_API_KEY` | — | Key for the primary endpoint (often unused locally). |
| `MINCH_INFERENCE_MODEL` | `minch-ai/minch-1` | Model id sent to the primary endpoint. |
| `MINCH_MODEL_PRO`, `MINCH_MODEL_FLASH`, `MINCH_MODEL_VOICE` | — | Optional per-UI-model overrides for the model dropdown. |
| `LOCAL_MODEL_ENDPOINTS` | — | Comma-separated self-hosted nodes, tried in order by the developer API. |
| `LOCAL_MODEL_URL`, `LOCAL_MODEL_FALLBACK_URL` | — | Single node plus its failover partner. |
| `LOCAL_MODEL_NAME` | `minch-ai/minch-1` | Model id sent to the self-hosted nodes. |
| `LOCAL_MODEL_API_KEY` | — | Key for your own node (often unused on a private network). |
| `FALLBACK_API_BASE_URL` | — | Secondary **self-hosted** OpenAI-compatible endpoint. Never a third-party vendor. |
| `FALLBACK_API_KEY` | — | Key for that secondary endpoint. |
| `FALLBACK_MODEL` | `minch-ai/minch-1` | Model id for the secondary endpoint. |
| `FALLBACK_EMBEDDING_MODEL` | — | Embeddings served by your own endpoint; leave blank to disable vector RAG (offline keyword grounding still works). |
| `DATABASE_URL` | — | Postgres connection string with pgvector. Comment it out to run stateless (the default in `.env.example`). |
| `MINCH_RAG_ENABLED` | `false` | Enable Ethiopian knowledge retrieval. |
| `MINCH_RAG_TOP_K` | `4` | Number of knowledge chunks injected per turn. |
| `TELEGRAM_BOT_TOKEN` | — | Bot token from @BotFather. |
| `TELEGRAM_WEBHOOK_SECRET` | — | Secret token validated against `X-Telegram-Bot-Api-Secret-Token`. |
| `TELEGRAM_ALLOWED_CHAT_IDS` | — | Comma-separated chat-id allowlist; empty means anyone. |
| `CHAT_RATE_LIMIT_PER_MINUTE` | `30` | In-memory per-IP/chat rate limit. |
| `GENERATION_TIMEOUT_MS` | `55000` | Abort a generation that exceeds this budget. Kept under Vercel Hobby's 60 s function limit. |
| `MINCH_ENABLE_MOCK_PROVIDER` | `false` | Deterministic local provider for UI development. |
| `MINCH_ADMIN_TOKEN` | — | Bearer token for `/api/keys` and R2 admin actions (>= 16 chars). |
| `MINCH_BETA_KEYS` | — | Comma-separated static developer keys; work without Postgres. |
| `MINCH_PUBLIC_BASE_URL` | — | Absolute origin used when building pack URLs behind a proxy. |
| `MINCH_BUILTIN_KNOWLEDGE_DIR` | `knowledge` | Directory of built-in JSONL shards for `publish_builtin` and offline answers. |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` | — | Cloudflare R2 credentials for knowledge pack storage. |
| `R2_PUBLIC_BASE_URL` | — | Public bucket/CDN base; unset means packs are proxied through the API. |
| `R2_ENDPOINT` | — | S3-compatible endpoint override (MinIO, fake S3 in tests). |

Never expose these to the browser. Only `clients/.env.local` (`MINCH_BACKEND_URL`) is used by the frontend, and it is read server-side by the rewrite.

### API

| Method | Route | Description |
| --- | --- | --- |
| `POST` | `/api/chat` | Streams (SSE) or returns JSON. Language-aware system prompt, capability flags, optional RAG. |
| `POST` | `/api/feedback` | Stores a thumbs up/down rating for future training pairs. Returns `202` when Postgres is not configured. |
| `GET` | `/api/health` | Provider chain, database, RAG, Telegram and mock-provider status. |
| `GET`/`POST` | `/api/telegram` | Webhook health check and Telegram update handler. |
| `POST` | `/api/v1/chat/completions` | OpenAI-compatible chat for developers. SSE or JSON, knowledge-first grounding, quota aware. |
| `GET` | `/api/v1/models` | Model catalogue with per-plan availability. |
| `GET` | `/api/v1/usage` | Today's quota consumption for the calling key. |
| `GET` | `/api/plans` | Public pricing tiers (ETB). |
| `GET`/`POST`/`PATCH`/`DELETE` | `/api/keys` | Admin key provisioning and revocation (Prisma-backed). |
| `GET`/`POST`/`DELETE` | `/api/r2/packs` | Knowledge pack manifest, shard download, publish and delete. |

**Chat request**

```bash
curl -N http://localhost:3001/api/chat \
  -H 'Content-Type: application/json' \
  -d '{
    "messages": [{"role": "user", "content": "ስለ ኢትዮጵያ ቡና አጭር መረጃ ስጠኝ።"}],
    "language": "am",
    "model": "minch-1.0-flash",
    "capabilities": ["ethiopic-translation"],
    "stream": true
  }'
```

SSE events: `ready` (conversation + assistant message ids), `meta` (provider/model), `delta` (`{ "text": "..." }`), `done` (usage, latency, persisted flag), `error` (`code`, `message`). Without a configured provider the backend returns `503 NO_PROVIDER`; set `MINCH_ENABLE_MOCK_PROVIDER=true` for the canned stream.

### Developer API (OpenAI-compatible)

`/api/v1/chat/completions` speaks the OpenAI wire format, so any OpenAI SDK works
by pointing `base_url` at this deployment. The only difference is auth: a Minch
key, not a vendor key.

```bash
# 1. Mint a key (admin token required). The plaintext key is shown once.
curl -X POST https://minchai-api.vercel.app/api/keys \
  -H "Authorization: Bearer $MINCH_ADMIN_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"email":"dev@example.com","plan":"free_beta","label":"pilot"}'

# 2. Chat
curl -N https://minchai-api.vercel.app/api/v1/chat/completions \
  -H "Authorization: Bearer minch_live_..." \
  -H 'Content-Type: application/json' \
  -d '{
    "model": "minch-1.0-flash",
    "messages": [{"role": "user", "content": "የኢትዮጵያ ዋና ከተማ ማን ነው?"}],
    "stream": true,
    "knowledge_first": true
  }'
```

- Keys are stored as SHA-256 hashes in `ApiKey`; quotas live in `DailyUsage`
  (one row per key per UTC day). `MINCH_BETA_KEYS` provides static keys that work
  without Postgres, with per-instance counters.
- Plans (`free_beta`, `builder_etb`, `campus_etb`) set daily requests, requests
  per minute and the per-request token ceiling. Prices in `lib/devapi/plans.ts`
  are placeholders pending sign-off.
- `knowledge_first: true` answers from the bundled knowledge shards without
  touching a GPU node. When every node is unreachable the API degrades to the
  same extractive answer and reports `minch.provider: "local_knowledge_offline"`
  instead of failing or inventing text.

### Knowledge packs (Cloudflare R2)

Knowledge is published to R2 as gzipped JSONL shards plus a manifest. The Android
client only needs the manifest; the server resolves each shard to a CDN URL, a
presigned URL or a proxied download, so no R2 credential ever reaches a device.

```bash
# Publish the built-in shards from backend/knowledge (or MINCH_BUILTIN_KNOWLEDGE_DIR)
curl -X POST https://minchai-api.vercel.app/api/r2/packs \
  -H "Authorization: Bearer $MINCH_ADMIN_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"action":"publish_builtin"}'

# What clients read
curl https://minchai-api.vercel.app/api/r2/packs
```

Shards are written with a SHA-256 of the *uncompressed* JSONL, verified on the
device while streaming. A pack is only searchable after the checksum matches, so
an interrupted download leaves the previous revision intact.

URL mode defaults to `proxy` (never expires) and falls back automatically when a
public base URL is missing. Add `?presign=1` to the manifest request to hand
clients pre-signed R2 URLs instead — verified working, and it keeps pack
bandwidth off the Vercel function. Presigned URLs expire after one hour, so only
serve them to clients that re-read the manifest on each sync. A bucket with
public access disabled (the default) rejects unsigned object GETs, so `public`
mode requires an `R2_PUBLIC_BASE_URL` you control.

### Postgres + pgvector

```bash
docker run --name minch-pg \
  -e POSTGRES_PASSWORD=minch \
  -e POSTGRES_DB=minch \
  -p 5432:5432 -d pgvector/pgvector:pg16

DATABASE_URL="postgresql://minch:minch@localhost:5432/minch?schema=public" npm run prisma:push
psql "$DATABASE_URL" -f backend/prisma/sql/pgvector-indexes.sql
```

The Prisma schema models:

- `Session` — anonymous browser/Telegram sessions.
- `Conversation` / `Message` — chat history and provider/model metadata.
- `Feedback` — 👍/👎 ratings plus optional comment, linked to the message and session; this is the future preference/training-pair table.
- `KnowledgeDocument` / `KnowledgeChunk` — Ethiopian knowledge base with `vector(1536)` embeddings and cosine ANN indexes.

Everything degrades gracefully: with no `DATABASE_URL`, chat still streams and feedback returns `{ "stored": false, "reason": "database-not-configured" }`.

### Telegram

1. Create a bot with [@BotFather](https://t.me/BotFather) and set `TELEGRAM_BOT_TOKEN`.
2. Generate `TELEGRAM_WEBHOOK_SECRET` (e.g. `openssl rand -hex 32`) and set the same value in the backend.
3. Register the webhook on a public HTTPS URL:

```bash
TELEGRAM_BOT_TOKEN=... TELEGRAM_WEBHOOK_SECRET=... \
node backend/scripts/set-telegram-webhook.mjs https://api.your-domain.com
```

Use `ngrok`/`cloudflared` for local testing. Optionally restrict access with `TELEGRAM_ALLOWED_CHAT_IDS`. The handler validates the secret header, detects language from the message, and replies through the same provider router.

---

## Web client

The client is a focused, Gemini-inspired workspace rather than a generic chat template:

- **Brand:** deep obsidian `#0B0F17`, surfaces `#111622`, borders `#1F2937`, gold `#F59E0B` → emerald `#10B981` gradients.
- **Typography:** Inter for Latin, `Noto Sans Ethiopic` for Ge'ez, both self-hosted through `next/font` (no external font requests).
- **Sidebar:** collapsible on desktop, smooth drawer on mobile, brand header, full-width `+ New chat` pill, recent conversations with delete, profile/settings bar.
- **Top navigation:** interactive model dropdown (Pro / Flash / Voice) and language pills (Auto / አማርኛ / Afaan Oromoo / ትግርኛ / English).
- **Empty state:** airy gradient greeting (`Hello, Ethiopia` / `ሰላም ኢትዮጵያ`), subtitle and four quick-action cards (Grade 12 Exam Prep, Amharic & Oromo Code, Ethiopian Legal & Biz Guide, Creative Writing in Ge'ez).
- **Prompt box:** auto-growing input, `+` text/markdown attachment, voice input via the Web Speech API, glowing gradient send/stop button, capability chips (Deep Research, Live Search, Canvas Mode, Ethiopic Translation).
- **Chat:** token streaming, safe lightweight Markdown rendering (no `dangerouslySetInnerHTML`), copy buttons, 👍/👎 wired to `/api/feedback`, stop control, error recovery, persisted sessions.
- **Low bandwidth:** SSE instead of polling, no client data libraries, no animation framework, logo/favicon as inline SVG, capped local history (40 conversations), `prefers-reduced-motion` respected, PWA manifest.

```bash
npm run dev --workspace @minch/clients
npm run build --workspace @minch/clients
```

Set `MINCH_BACKEND_URL` in `clients/.env.local` (or in the hosting provider) to point at the backend. Keyboard: `Enter` sends, `Shift+Enter` adds a line, `Cmd/Ctrl+K` starts a new chat.

---

## Android client

`app/` is an offline-first Jetpack Compose client: SQLite + FTS4 knowledge packs
downloaded from R2, deterministic query planning, and streaming answers from your
own server. See `app/README.md` for the implementation status — the module has
not been compiled in this repository's build environment (no JDK/Android SDK), so
expect to fix build errors on first `./gradlew assembleDebug`.

## Deployment notes

- **Inference:** run vLLM/Ollama on a GPU VM and expose it over HTTPS; set `MINCH_INFERENCE_URL` + `MINCH_INFERENCE_MODEL`. Keep the fallback provider configured for cold starts.
- **Backend:** deploy `backend/` as a Node service (Docker, Fly.io, Railway, Render, ECS). SSE needs a platform that supports streaming responses; `/api/chat` declares `maxDuration = 60`. Use a managed Postgres with the `vector` extension.
- **Client:** deploy `clients/` to Vercel or any Node host; set `MINCH_BACKEND_URL` to the public backend URL. The rewrite keeps the API key server-side.
- **Telegram:** the webhook requires a public HTTPS URL; register it after each stable deployment.

**Operational guardrails**

- Rate limiting is in-memory per instance; move it to Redis (or the edge) before horizontal scaling.
- The Telegram handler validates the webhook secret and supports a chat-id allowlist.
- Conversations and feedback are stored only when Postgres is configured; document retention and obtain consent before using real user data for training.
- The mock provider must stay disabled in production.

## Roadmap

- **v0.1 — foundation (this repo):** dataset, training pipeline, provider-routed streaming backend, Prisma/pgvector schema, Telegram, Gemini-style client. ✅
- **v0.2 — data & eval:** grow the benchmark to 500+ prompts, add an automated eval harness (accuracy, script fidelity, latency), publish baseline scores for the base model and first adapter.
- **v0.3 — Minch 1.0:** curate instruction data, train and release `minch-ai/minch-1-lora`, seed the Ethiopian knowledge base (law, health, agriculture, exams), add citations and “Live Search”.
- **v0.4 — reach:** Amharic voice input/output, offline PWA mode, SMS/USSD companion, school and SME pilots.
- **v1.0 — production:** autoscaled inference, Redis rate limits, observability, eval-in-CI, public model card and data statement.

## Contributing

Issues and pull requests are welcome. Please run `npm run lint`, `npm run typecheck`, `npm run build` and `python3 dataset/validate_dataset.py` before opening a PR. For dataset additions, keep prompts natural, include a reference answer, and never machine-translate Amharic/Tigrinya without a native review.

## License

Apache-2.0. The Minch AI name, logo and “The Gemini of Ethiopia” tagline are project trademarks; the model weights and datasets may carry their own licenses (base model: Qwen 2.5, Apache-2.0).

---

**Minch AI (ምንጭ AI)** — *the source of Ethiopian intelligence.*
