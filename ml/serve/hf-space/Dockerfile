# Minch inference: self-hosted llama.cpp on a free Hugging Face CPU Space.
#
# Built on the official llama.cpp server image so there is no compile step and no
# wheel roulette; the only build work is downloading one GGUF (~2 GB).
#
#   docker build -t minch-inference .
#   docker run --rm -p 7860:7860 minch-inference
#
# The server exposes an OpenAI-compatible API:
#   GET  /health
#   GET  /v1/models
#   POST /v1/chat/completions   (streaming supported)
FROM ghcr.io/ggml-org/llama.cpp:server

# Qwen2.5-3B-Instruct Q4_K_M: ~2.0 GB, multilingual (am/om/ti/en all present in
# the base model), fits the free CPU tier with room for a 4k context.
# Override both to serve our own fine-tune once it is published.
ARG MODEL_REPO=bartowski/Qwen2.5-3B-Instruct-GGUF
ARG MODEL_FILE=Qwen2.5-3B-Instruct-Q4_K_M.gguf

ENV MODEL_REPO=${MODEL_REPO} \
    MODEL_FILE=${MODEL_FILE} \
    MODEL_DIR=/models \
    MODEL_ALIAS=minch-ai-v1 \
    PORT=7860 \
    CTX_SIZE=4096 \
    THREADS=4 \
    N_PREDICT=256

USER root

# The base is a minimal Ubuntu: curl is usually present, but do not bet the build
# on it, and do not require apt when it is already there.
RUN set -eu; \
    if ! command -v curl >/dev/null 2>&1; then \
      apt-get update && apt-get install -y --no-install-recommends curl ca-certificates \
      && rm -rf /var/lib/apt/lists/*; \
    fi; \
    mkdir -p "${MODEL_DIR}/$(dirname "${MODEL_FILE}")"; \
    curl -fL --retry 3 --retry-delay 5 \
      -o "${MODEL_DIR}/${MODEL_FILE}" \
      "https://huggingface.co/${MODEL_REPO}/resolve/main/${MODEL_FILE}"; \
    test -s "${MODEL_DIR}/${MODEL_FILE}"

COPY start.sh /start.sh
RUN chmod +x /start.sh

EXPOSE 7860

# The base image's entrypoint is llama-server; we wrap it to keep the flags in
# one readable place.
ENTRYPOINT ["/start.sh"]
