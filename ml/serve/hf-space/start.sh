#!/bin/sh
# Launch llama.cpp's OpenAI-compatible server on the Space port.
#
# Everything is overridable from the Space's Variables/Secrets:
#   MODEL_FILE / MODEL_ALIAS / CTX_SIZE / THREADS / N_PREDICT
#   MINCH_INFERENCE_API_KEY   -> when set, clients must send it as a bearer token
set -eu

MODEL_PATH="${MODEL_DIR:-/models}/${MODEL_FILE}"
if [ ! -s "$MODEL_PATH" ]; then
  echo "model file missing: $MODEL_PATH" >&2
  exit 1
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
