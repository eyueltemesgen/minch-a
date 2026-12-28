#!/bin/sh
# Launch llama.cpp's OpenAI-compatible server on the Space port.
#
# Everything is overridable from the Space's Variables/Secrets:
#   MODEL_REPO / MODEL_FILE / MODEL_ALIAS / CTX_SIZE / THREADS / N_PREDICT
#   MINCH_INFERENCE_API_KEY   -> when set, clients must send it as a bearer token
set -eu

MODEL_PATH="${MODEL_DIR:-/models}/${MODEL_FILE}"
if [ ! -s "$MODEL_PATH" ]; then
  # Hosts that cannot pass Docker build args (Render, Koyeb, plain docker run)
  # land here. The Space has the model baked in, so this is the rare path and
  # the download cost is paid once per cold container.
  repo="${MODEL_REPO:-bartowski/Qwen2.5-3B-Instruct-GGUF}"
  url="https://huggingface.co/${repo}/resolve/main/${MODEL_FILE}"
  mkdir -p "$(dirname "$MODEL_PATH")"
  echo "model not baked into the image; downloading $url" >&2
  if [ -n "${HF_TOKEN:-}" ]; then
    curl -fL --retry 3 --retry-delay 5 -H "Authorization: Bearer ${HF_TOKEN}" -o "$MODEL_PATH.part" "$url"
  else
    curl -fL --retry 3 --retry-delay 5 -o "$MODEL_PATH.part" "$url"
  fi
  mv "$MODEL_PATH.part" "$MODEL_PATH"
fi

set -- \
  -m "$MODEL_PATH" \
  --host 0.0.0.0 \
  --port "${PORT:-7860}" \
  --ctx-size "${CTX_SIZE:-4096}" \
  --threads "${THREADS:-4}" \
  --n-predict "${N_PREDICT:-256}" \
  --alias "${MODEL_ALIAS:-minch-ai-v1}" \
  --jinja \
  --metrics

# An empty --api-key would lock the server with a blank secret, so only add it
# when the operator actually set one.
if [ -n "${MINCH_INFERENCE_API_KEY:-}" ]; then
  set -- "$@" --api-key "$MINCH_INFERENCE_API_KEY"
fi

echo "starting llama-server: $MODEL_PATH (alias ${MODEL_ALIAS:-minch-ai-v1})"
exec /app/llama-server "$@"
