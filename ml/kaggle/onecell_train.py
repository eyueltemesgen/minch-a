# Minch AI: one Kaggle GPU cell that QLoRA-tunes Qwen2.5-3B-Instruct on the
# 1,200-row am/en/om/ti set and publishes the merged Q4_K_M GGUF to R2.
#
# Paste the whole cell, pick GPU T4 x2 and Internet on, add the four R2 secrets,
# then Run. Nothing leaves the session except the GGUF you publish yourself.
#
# The trainer masks prompt tokens, keeps the context at 2048 so no answer is cut
# (the longest row is 1663 tokens), and builds llama-quantize with
# -DCMAKE_EXE_LINKER_FLAGS="-L/usr/local/cuda/lib64/stubs -lcuda" so CMake finds
# CUDA::cuda_driver on Kaggle instead of failing over to the CPU backend.

import os
import subprocess
import sys
from pathlib import Path

REPO = "https://github.com/eyueltemesgen/minch-a"
REF = "b7d2c3111b0b1edec2b954e0c9574a5226457e4a"
WORK = os.environ.get("MINCH_WORK", "/kaggle/working")
SRC = f"{WORK}/minch-a"
LLAMA_DIR = f"{WORK}/llama.cpp"
DATA = "data/qlora-dataset.jsonl"
EPOCHS = "2"
MAX_SEQ = "2048"
GGUF_QUANT = "Q4_K_M"
R2_KEYS = ("R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET")


def secret(name, default=""):
    try:
        from kaggle_secrets import UserSecretsClient

        value = UserSecretsClient().get_secret(name)
        if value:
            return value
    except Exception:
        pass
    return os.environ.get(name, default)


def sh(cmd, cwd=None, check=False):
    print("+", cmd if isinstance(cmd, str) else " ".join(cmd), flush=True)
    return subprocess.run(cmd, cwd=cwd, check=check)


# 0. Dependencies. Kaggle ships torch with CUDA; the rest keeps pace with it.
sh(
    [
        sys.executable, "-m", "pip", "install", "-q", "-U",
        "transformers>=4.46", "peft>=0.13", "accelerate>=1.0", "bitsandbytes>=0.44",
        "datasets>=3.0", "boto3", "jinja2", "sentencepiece", "protobuf", "gguf",
    ],
    check=True,
)
import torch  # noqa: E402 - after the install above

print(f"[env] torch {torch.__version__} cuda={torch.cuda.is_available()} "
      f"devices={torch.cuda.device_count()} bf16={torch.cuda.is_bf16_supported() if torch.cuda.is_available() else False}",
      flush=True)
if not torch.cuda.is_available():
    raise SystemExit("no GPU: set Settings -> Accelerator -> GPU T4 x2")
for index in range(torch.cuda.device_count()):
    print("[env]", torch.cuda.get_device_name(index),
          f"{torch.cuda.get_device_properties(index).total_memory / 1e9:.0f} GB", flush=True)

# 1. Our code at a known ref, plus the committed dataset. Always check out REF
# instead of reusing whatever is in /kaggle/working: a clone from an earlier run
# would silently run last week's trainer without this run's fixes.
os.makedirs(SRC, exist_ok=True)
if not os.path.isdir(f"{SRC}/.git"):
    # git clone --branch takes a branch or tag, never a SHA, so fetch the ref.
    sh(["git", "init", "-q", SRC], check=True)
    sh(["git", "remote", "add", "origin", REPO], cwd=SRC, check=True)
else:
    sh(["git", "remote", "set-url", "origin", REPO], cwd=SRC, check=True)
if sh(["git", "fetch", "-q", "--depth", "1", "origin", REF], cwd=SRC).returncode != 0:
    raise SystemExit(f"cannot fetch {REF} from {REPO}; git needs a branch, a tag, or a full 40-character SHA")
sh(["git", "checkout", "-q", "--force", "FETCH_HEAD"], cwd=SRC, check=True)
head = subprocess.run(["git", "rev-parse", "--short", "HEAD"], cwd=SRC, capture_output=True, text=True).stdout.strip()
print("[code]", head, flush=True)

sys.path.insert(0, SRC)
import transformers  # noqa: E402
from ml.train_qlora import build_llama_cpp, build_training_arguments, cuda_linker_flags  # noqa: E402

print(f"[code] transformers {transformers.__version__}: TrainingArguments built through "
      f"{build_training_arguments.__name__}, so warmup_ratio/evaluation_strategy follow the installed signature",
      flush=True)

# 2. llama.cpp for the GGUF step. Building here surfaces a broken toolchain
# before an hour of training, and prints the linker flags in the log.
flags = cuda_linker_flags()
print("[build] llama.cpp linker flags:", flags or "(no CUDA stubs here; CPU link)", flush=True)
os.environ["LLAMA_CPP_DIR"] = LLAMA_DIR
quantize = build_llama_cpp(Path(LLAMA_DIR))
print("[build]", quantize, flush=True)

# 3. R2 carries checkpoints, the GGUF and models/latest.json. Without it the run
# still trains, but the artefact stays in /kaggle/working and dies with it.
for key in R2_KEYS:
    value = secret(key)
    if value:
        os.environ[key] = value
missing = [key for key in R2_KEYS if not os.environ.get(key)]
if missing:
    print(f"[r2] missing {missing}: the GGUF will not be published", flush=True)

# 4. Train, merge, quantise, publish. The trainer saves an adapter snapshot to R2
# every 30 minutes, so a dead session resumes instead of restarting.
command = [
    sys.executable, "ml/train_qlora.py",
    "--data", DATA,
    "--epochs", EPOCHS,
    "--max-seq", MAX_SEQ,
    "--gguf-quant", GGUF_QUANT,
    "--full-merge",
]
print("[train]", " ".join(command), flush=True)
if sh(command, cwd=SRC).returncode != 0:
    raise SystemExit("training failed; the traceback is above")

# 5. Report where everything landed.
work = Path(SRC) / "work"
ggufs = sorted(work.glob("*.gguf"))
for path in ggufs:
    print(f"[artefact] {path} {path.stat().st_size / 1e9:.2f} GB", flush=True)
if not ggufs:
    raise SystemExit("no GGUF produced")
published = not missing
print("[next] " + ("restart the serve cell; it prefers models/latest.json from R2"
                   if published else
                   "copy the GGUF out or re-run with R2 secrets, then restart the serve cell"), flush=True)
