---
title: Minch Inference
emoji: ⚡
colorFrom: yellow
colorTo: red
sdk: docker
app_port: 7860
pinned: false
---

# Minch Inference

Self-hosted, OpenAI-compatible inference server for Minch AI, running
`llama.cpp` on free CPU hardware.

- Model: `Qwen/Qwen2.5-3B-Instruct-GGUF` (`q4_k_m`), served as `minch-1.0`
- Endpoints: `POST /v1/chat/completions`, `GET /v1/models`, `GET /health`

No third-party AI API keys are involved; all inference happens here.
