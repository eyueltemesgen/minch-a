FROM ghcr.io/ggml-org/llama.cpp:server

ENV MODEL_REPO=Qwen/Qwen2.5-3B-Instruct-GGUF \
    MODEL_FILE=qwen2.5-3b-instruct-q4_k_m.gguf \
    MODEL_ALIAS=minch-1.0 \
    MODEL_DIR=/models \
    PORT=7860 \
    CTX_SIZE=4096 \
    THREADS=2

# Weights are baked into the image so cold starts don't re-download ~2GB, and
# ownership is set in the same layer to avoid duplicating the weights.
RUN mkdir -p ${MODEL_DIR} \
 && curl -fL --retry 5 --retry-delay 5 \
      -o ${MODEL_DIR}/${MODEL_FILE} \
      "https://huggingface.co/${MODEL_REPO}/resolve/main/${MODEL_FILE}" \
 && test -s ${MODEL_DIR}/${MODEL_FILE} \
 && chown -R 1000:1000 ${MODEL_DIR}

# Spaces run containers as unprivileged UID 1000 (already present as `ubuntu`).
USER 1000
EXPOSE 7860

# The base image entrypoint is /app/llama-server, so it is replaced here to
# allow passing flags derived from the environment.
ENTRYPOINT ["sh", "-c", "exec /app/llama-server -m ${MODEL_DIR}/${MODEL_FILE} --host 0.0.0.0 --port ${PORT} --alias ${MODEL_ALIAS} --ctx-size ${CTX_SIZE} --threads ${THREADS} --jinja --no-webui"]
