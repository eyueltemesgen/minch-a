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
│  Provider router ──► vLLM / Ollama (MINCH_INFERENCE_URL)           │
│        │        └─► free OpenAI-compatible API (FALLBACK_*)        │
│        └──────────► local mock (development only)                  │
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
│   └── src/
│       ├── app/api/{chat,feedback,health,telegram}/route.ts
│       └── lib/                   # env, providers, RAG, prompt, SSE, rate limit, Prisma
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
| `MINCH_INFERENCE_URL` | — | OpenAI-compatible base URL for self-hosted vLLM / Ollama / llama.cpp (e.g. `http://localhost:8000/v1`). |
| `MINCH_INFERENCE_API_KEY` | — | Key for the primary endpoint (often unused locally). |
| `MINCH_INFERENCE_MODEL` | `minch-ai/minch-1` | Model id sent to the primary endpoint. |
| `MINCH_MODEL_PRO`, `MINCH_MODEL_FLASH`, `MINCH_MODEL_VOICE` | — | Optional per-UI-model overrides for the model dropdown. |
| `FALLBACK_API_BASE_URL` | — | Any free OpenAI-compatible endpoint used while the GPU cluster boots. |
| `FALLBACK_API_KEY` | — | Key for the fallback endpoint. |
| `FALLBACK_MODEL` | `gpt-4o-mini` | Fallback model id. |
| `FALLBACK_EMBEDDING_MODEL` | `text-embedding-3-small` | Embedding model for RAG when the primary endpoint has no embeddings. |
| `DATABASE_URL` | — | Postgres connection string with pgvector. Comment it out to run stateless (the default in `.env.example`). |
| `MINCH_RAG_ENABLED` | `false` | Enable Ethiopian knowledge retrieval. |
| `MINCH_RAG_TOP_K` | `4` | Number of knowledge chunks injected per turn. |
| `TELEGRAM_BOT_TOKEN` | — | Bot token from @BotFather. |
| `TELEGRAM_WEBHOOK_SECRET` | — | Secret token validated against `X-Telegram-Bot-Api-Secret-Token`. |
| `TELEGRAM_ALLOWED_CHAT_IDS` | — | Comma-separated chat-id allowlist; empty means anyone. |
| `CHAT_RATE_LIMIT_PER_MINUTE` | `30` | In-memory per-IP/chat rate limit. |
| `GENERATION_TIMEOUT_MS` | `55000` | Abort a generation that exceeds this budget. Kept under Vercel Hobby's 60 s function limit. |
| `MINCH_ENABLE_MOCK_PROVIDER` | `false` | Deterministic local provider for UI development. |

Never expose these to the browser. Only `clients/.env.local` (`MINCH_BACKEND_URL`) is used by the frontend, and it is read server-side by the rewrite.

### API

| Method | Route | Description |
| --- | --- | --- |
| `POST` | `/api/chat` | Streams (SSE) or returns JSON. Language-aware system prompt, capability flags, optional RAG. |
| `POST` | `/api/feedback` | Stores a thumbs up/down rating for future training pairs. Returns `202` when Postgres is not configured. |
| `GET` | `/api/health` | Provider chain, database, RAG, Telegram and mock-provider status. |
| `GET`/`POST` | `/api/telegram` | Webhook health check and Telegram update handler. |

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
