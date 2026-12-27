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

## Secrets

`backend/.env.local` holds local R2 and admin tokens and is gitignored. Nothing
secret is committed; `git ls-files | grep env.local` should stay empty.
