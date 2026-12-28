---
title: Minch Inference
emoji: 🧠
colorFrom: yellow
colorTo: red
sdk: docker
app_port: 7860
pinned: false
license: apache-2.0
short_description: Self-hosted llama.cpp server for Minch AI (am/om/ti/en)
---

# Minch Inference

The self-hosted brain behind [Minch AI](https://minchai.vercel.app). A
`llama.cpp` server in a Docker Space on the free CPU tier, serving a compact
multilingual open-weight model over an OpenAI-compatible API.

No third-party inference API is involved: the weights are open, the server is
ours, and the endpoint speaks the same protocol as everything else.

## Endpoints

| Method | Path                  | Purpose                                   |
| ------ | --------------------- | ----------------------------------------- |
| GET    | `/health`             | `{"status":"ok"}` once the model is loaded |
| GET    | `/v1/models`          | lists the served model alias (`minch-ai-v1`) |
| POST   | `/v1/chat/completions`| OpenAI-compatible chat, `stream: true` supported |
| GET    | `/metrics`            | llama.cpp Prometheus metrics              |

```bash
curl -s https://<user>-minch-inference.hf.space/v1/models
curl -s https://<user>-minch-inference.hf.space/v1/chat/completions \
  -H 'content-type: application/json' \
  -d '{"model":"minch-ai-v1","messages":[{"role":"user","content":"ሰላም!"}],"max_tokens":64}'
```

## Default model

`bartowski/Qwen2.5-3B-Instruct-GGUF` · `Qwen2.5-3B-Instruct-Q4_K_M.gguf` (~2 GB).

Qwen2.5-3B carries Amharic, Afaan Oromoo, Tigrinya and English well enough to be
useful, and 3B/Q4_K_M is the largest model that still answers in seconds on the
free 2-vCPU CPU tier. Set `MODEL_REPO` / `MODEL_FILE` build args to serve
`bartowski/gemma-2-2b-it-GGUF` instead (faster, weaker Amharic), or our own
fine-tune once it is published (see `ml/kaggle/README.md`).

## Configuration

Space → Settings → Variables and secrets:

| Name                      | Default                  | Notes                                  |
| ------------------------- | ------------------------ | -------------------------------------- |
| `MODEL_FILE`              | `Qwen2.5-3B-Instruct-Q4_K_M.gguf` | must exist in the image or `MODEL_DIR` |
| `MODEL_ALIAS`             | `minch-ai-v1`            | name reported by `/v1/models`          |
| `CTX_SIZE`                | `4096`                   | larger contexts cost latency           |
| `THREADS`                 | `4`                      | keep at the Space's vCPU count         |
| `N_PREDICT`               | `256`                    | hard cap per completion; ~5 tok/s on the free tier |
| `MINCH_INFERENCE_API_KEY` | unset                    | when set, require `Authorization: Bearer …` |

## Wiring it into Minch

On the Vercel project (`minchai-api`):

```bash
SELF_HOSTED_LLM_URL=https://<user>-minch-inference.hf.space/v1
SELF_HOSTED_LLM_MODEL=minch-ai-v1
INFERENCE_API_KEY=<value of MINCH_INFERENCE_API_KEY, if set>
MINCH_ENABLE_MOCK_PROVIDER=false
```

Then `GET /api/health` reports `selfHostedLlm.configured: true` and chat answers
come from this Space, grounded in the Ethiopian knowledge packs.
