# Kaggle: free GPU training and burst serving

Two notebooks, both designed around Kaggle's real limits: **12 h per session**,
**30 GPU-hours per week**, and a GPU that disappears without warning.

| Notebook | What it does | Cost |
| -------- | ------------ | ---- |
| `train_minch_kaggle.ipynb` | QLoRA on Qwen2.5-3B → Q4_K_M GGUF → R2 | free T4, ~4–6 h |
| `serve_minch_kaggle.ipynb` | serves the published GGUF over a cloudflared tunnel | free T4, 12 h max |

## Push the notebooks from a machine

```bash
pip install kaggle
mkdir -p ~/.kaggle && cp kaggle.json ~/.kaggle/ && chmod 600 ~/.kaggle/kaggle.json

# edit the username in the id below, then:
kaggle kernels push -p ml/kaggle
kaggle kernels status <username>/train-minch-kaggle
kaggle kernels output <username>/train-minch-kaggle -p /tmp/kaggle-out
```

Kaggle metadata lives in each notebook's `metadata.kaggle` block: GPU on,
internet on, no dataset attached. Secrets go in **Add-ons → Secrets** on the
Kaggle UI, which is also where the R2 keys live.

## The artefact contract

Training publishes exactly two things to R2:

```
models/minch-ai-v1-Q4_K_M.gguf     # ~2 GB, the weights
models/latest.json                 # {"file": "models/…gguf", "quant": "Q4_K_M", …}
```

Every server reads `models/latest.json` first, so retraining never requires
touching a Space or a Vercel variable. If the pointer is missing, the GPU server
falls back to `models/base/Qwen2.5-3B-Instruct-Q4_K_M.gguf` and the Space falls
back to the Hugging Face Hub copy of the base model.

Upload the base copy once so a fresh Kaggle session has something to serve
before the first fine-tune finishes:

```bash
huggingface-cli download bartowski/Qwen2.5-3B-Instruct-GGUF \
  Qwen2.5-3B-Instruct-Q4_K_M.gguf --local-dir /tmp/base
python - <<'PY'
import boto3, os
from botocore.config import Config
client = boto3.client("s3", endpoint_url=f"https://{os.environ['R2_ACCOUNT_ID']}.r2.cloudflarestorage.com",
                      aws_access_key_id=os.environ["R2_ACCESS_KEY_ID"],
                      aws_secret_access_key=os.environ["R2_SECRET_ACCESS_KEY"],
                      region_name="auto", config=Config(signature_version="s3v4"))
client.upload_file("/tmp/base/Qwen2.5-3B-Instruct-Q4_K_M.gguf", os.environ["R2_BUCKET"],
                   "models/base/Qwen2.5-3B-Instruct-Q4_K_M.gguf")
PY
```

## Choosing the base model

| Base | GGUF (Q4_K_M) | Amharic | Oromo | Tigrinya | Verdict |
| ---- | ------------- | ------- | ----- | -------- | ------- |
| `Qwen/Qwen2.5-3B-Instruct` | ~2.0 GB | good | fair | fair | **default**: fits CPU Spaces, fastest |
| `google/gemma-2-2b-it` | ~1.6 GB | weak | weak | weak | only if latency dominates |
| `Qwen/Qwen2.5-7B-Instruct` | ~4.5 GB | better | good | fair | best quality; GPU only |

Gemma-2 has a licence gate (accept on the Hub before downloading) and the 2B
checkpoint is noticeably weaker on Ge'ez script, which is why the default is
Qwen2.5-3B.

## Failure modes worth knowing

* **Session dies mid-training.** The trainer uploads `adapter-last/` to R2 every
  30 minutes; rerun with `--resume-from`. Only the optimizer state is lost.
* **`pip install` fails on a version pin.** Kaggle images move; drop the pins in
  the first cell and let it resolve, then note the versions in the notebook.
* **Tunnel URL changes.** Expected on every restart. The Space is the stable
  door; the tunnel is the fast one.
* **12 h limit hits mid-serve.** Start the notebook again; the model is already
  in R2, so a restart is a download plus a 10-minute llama.cpp build.
