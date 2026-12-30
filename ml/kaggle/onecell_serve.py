# Minch AI: one Kaggle GPU cell that serves Qwen2.5-3B-Instruct with llama.cpp
# behind a permanent ngrok domain. Paste the whole cell and run it.
#
# Needs two Kaggle secrets (Add-ons -> Secrets): NGROK_AUTHTOKEN and,
# optionally, NGROK_STATIC_DOMAIN (defaults to the domain below).
# Fix nothing by calling a third-party API: the model is served here.

import json
import os
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request

WORK = os.environ.get("MINCH_WORK", "/kaggle/working")
MODEL = f"{WORK}/Qwen2.5-3B-Instruct-Q4_K_M.gguf"
MODEL_URL = "https://huggingface.co/bartowski/Qwen2.5-3B-Instruct-GGUF/resolve/main/Qwen2.5-3B-Instruct-Q4_K_M.gguf"
LLAMA_DIR = f"{WORK}/llama.cpp"
SERVER = f"{LLAMA_DIR}/build/bin/llama-server"
NGROK = f"{WORK}/ngrok"
DOMAIN = "uniformly-skilled-galley.ngrok-free.dev"
ALIAS = "minch-ai-v1"
PORT = 8000


def secret(name, default=""):
    try:
        from kaggle_secrets import UserSecretsClient

        value = UserSecretsClient().get_secret(name)
        if value:
            return value
    except Exception:
        pass
    return os.environ.get(name, default)


DOMAIN = secret("NGROK_STATIC_DOMAIN", DOMAIN).replace("https://", "").replace("http://", "").rstrip("/")
PUBLIC = f"https://{DOMAIN}"


def sh(cmd, cwd=None, check=False):
    print("+", cmd if isinstance(cmd, str) else " ".join(cmd), flush=True)
    return subprocess.run(cmd, shell=isinstance(cmd, str), cwd=cwd, check=check)


def get(url, timeout=20):
    request = urllib.request.Request(url, headers={"ngrok-skip-browser-warning": "true"})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return response.status, response.read()[:300]
    except urllib.error.HTTPError as error:
        return error.code, error.read()[:200]
    except Exception as error:  # noqa: BLE001 - connection refused while booting
        return 0, str(error)[:200]


# 1. The model: our published fine-tune when R2 holds one, else the base GGUF.
# Kept in /kaggle/working so a re-run does not fetch it twice.
def model_ready():
    if not os.path.exists(MODEL) or os.path.getsize(MODEL) < 1_500_000_000:
        return False
    with open(MODEL, "rb") as handle:
        return handle.read(4) == b"GGUF"


def fetch_published():
    """Download whatever the trainer published to R2; returns the local path."""
    account = secret("R2_ACCOUNT_ID")
    key_id = secret("R2_ACCESS_KEY_ID")
    secret_key = secret("R2_SECRET_ACCESS_KEY")
    bucket = secret("R2_BUCKET")
    if not all((account, key_id, secret_key, bucket)):
        print("no R2 secrets; serving the base GGUF", flush=True)
        return None
    import boto3
    from botocore.config import Config

    client = boto3.client(
        "s3",
        endpoint_url=f"https://{account}.r2.cloudflarestorage.com",
        aws_access_key_id=key_id,
        aws_secret_access_key=secret_key,
        region_name="auto",
        config=Config(signature_version="s3v4"),
    )
    try:
        pointer = json.loads(client.get_object(Bucket=bucket, Key="models/latest.json")["Body"].read())
    except Exception as error:
        print(f"no published pointer, serving the base GGUF: {error}", flush=True)
        return None
    target = f"{WORK}/{os.path.basename(pointer['file'])}"
    expected = pointer.get("bytes") or 0
    if os.path.exists(target) and os.path.getsize(target) > 1_000_000_000:
        # Same name, different build: a republished pointer must not be served
        # from the file an earlier session left behind.
        if not expected or os.path.getsize(target) == expected:
            print(f"published model already on disk: {target}", flush=True)
            return target
        print(f"{target} does not match the pointer ({expected} bytes); refetching", flush=True)
    print(f"downloading {pointer['file']} ({pointer.get('bytes', 0) / 1e9:.2f} GB)", flush=True)
    client.download_file(bucket, pointer["file"], target)
    return target


os.makedirs(WORK, exist_ok=True)
published = fetch_published()
if published:
    MODEL = published
if not model_ready():
    print("downloading the GGUF (~1.93 GB)", flush=True)
    done = last = 0
    with urllib.request.urlopen(MODEL_URL, timeout=1800) as response, open(MODEL, "wb") as handle:
        total = int(response.headers.get("content-length") or 0)
        while True:
            chunk = response.read(8 << 20)
            if not chunk:
                break
            handle.write(chunk)
            done += len(chunk)
            if done - last > 384 << 20:
                last = done
                share = f" / {total / 1e9:.2f}" if total else ""
                print(f"  {done / 1e9:.2f}{share} GB", flush=True)
    if not model_ready():
        raise SystemExit("download finished but the file is not a GGUF; delete it and re-run")
print(f"model ready: {MODEL} {os.path.getsize(MODEL) / 1e9:.2f} GB", flush=True)

# 2. llama.cpp with CUDA. Falls back to CPU rather than failing the cell.


def find_cmake():
    found = shutil.which("cmake")
    if found:
        return found
    sh([sys.executable, "-m", "pip", "install", "-q", "cmake"], check=True)
    found = shutil.which("cmake")
    if found:
        return found
    # pip puts console scripts in ~/.local/bin, which is not always on PATH.
    import importlib.util

    spec = importlib.util.find_spec("cmake")
    if spec and spec.origin:
        bundled = os.path.join(os.path.dirname(spec.origin), "data", "bin", "cmake")
        if os.path.exists(bundled):
            return bundled
    raise SystemExit("cmake is not available; install it and re-run")


CMAKE = find_cmake()
if not os.path.exists(LLAMA_DIR):
    sh(["git", "clone", "--depth", "1", "https://github.com/ggml-org/llama.cpp", LLAMA_DIR], check=True)

# Kaggle ships the CUDA toolkit without libcuda.so on the default link path, so
# CMake cannot resolve CUDA::cuda_driver and quietly drops to the CPU backend.
CUDA_STUBS = "/usr/local/cuda/lib64/stubs"
LINKER = [f"-DCMAKE_EXE_LINKER_FLAGS=-L{CUDA_STUBS} -lcuda"] if os.path.isdir(CUDA_STUBS) else []

if not os.path.exists(SERVER):
    flags = ["-DCMAKE_BUILD_TYPE=Release", "-DLLAMA_CURL=OFF", *LINKER]
    configured = sh([CMAKE, "-B", f"{LLAMA_DIR}/build", *flags, "-DGGML_CUDA=ON"], cwd=LLAMA_DIR).returncode == 0
    if not configured:
        print("CUDA configure failed, building CPU-only (slower tokens, still self-hosted)", flush=True)
        shutil.rmtree(f"{LLAMA_DIR}/build", ignore_errors=True)
        configured = sh([CMAKE, "-B", f"{LLAMA_DIR}/build", *flags, "-DGGML_CUDA=OFF"], cwd=LLAMA_DIR).returncode == 0
    if not configured:
        raise SystemExit("cmake configure failed")
    built = sh(
        [CMAKE, "--build", f"{LLAMA_DIR}/build", "--target", "llama-server", "-j", str(os.cpu_count() or 4)],
        cwd=LLAMA_DIR,
    )
    if built.returncode != 0:
        raise SystemExit("llama-server build failed")
print(f"server binary ready: {SERVER}", flush=True)

# 3. Serve on loopback. Kaggle's accelerator is T4 x2; one GPU sees all the layers.
sh(["pkill", "-f", "build/bin/llama-server"])
time.sleep(2)
server_log = open(f"{WORK}/llama-server.log", "w")
server = subprocess.Popen(
    [
        SERVER,
        "-m", MODEL,
        "--host", "127.0.0.1",
        "--port", str(PORT),
        "--ctx-size", "4096",
        "--n-gpu-layers", "99",
        "--alias", ALIAS,
        "--jinja",
        "--threads", str(min(8, os.cpu_count() or 4)),
    ],
    stdout=server_log,
    stderr=subprocess.STDOUT,
)
for attempt in range(120):
    if get(f"http://127.0.0.1:{PORT}/health")[0] == 200:
        break
    if server.poll() is not None:
        print("".join(open(f"{WORK}/llama-server.log").readlines()[-40:]), flush=True)
        raise SystemExit("llama-server exited during startup")
    time.sleep(3)
else:
    print("".join(open(f"{WORK}/llama-server.log").readlines()[-40:]), flush=True)
    raise SystemExit("llama-server never became healthy")
print("local /health ok", flush=True)

# 4. ngrok on the permanent domain.
if not os.path.exists(NGROK):
    sh(
        f"wget -q -O {WORK}/ngrok.tgz https://bin.equinox.io/c/bNyj1mQVY4c/ngrok-v3-stable-linux-amd64.tgz"
        f" && tar -xzf {WORK}/ngrok.tgz -C {WORK}",
        check=True,
    )
    os.chmod(NGROK, 0o755)

authtoken = secret("NGROK_AUTHTOKEN")
if not authtoken:
    raise SystemExit("add NGROK_AUTHTOKEN under Add-ons -> Secrets, then re-run this cell")
sh([NGROK, "config", "add-authtoken", authtoken])
sh(["pkill", "-f", "ngrok http"])
time.sleep(2)
ngrok_log = open(f"{WORK}/ngrok.log", "w")
subprocess.Popen(
    [NGROK, "http", str(PORT), f"--url={PUBLIC}", "--log=stdout"],
    stdout=ngrok_log,
    stderr=subprocess.STDOUT,
)
for attempt in range(60):
    status, body = get(f"{PUBLIC}/health")
    if status == 200:
        print(f"public health ok: {body[:120]}", flush=True)
        break
    if attempt % 5 == 0:
        print(f"waiting for {PUBLIC} ({status})", flush=True)
    time.sleep(5)
else:
    print("".join(open(f"{WORK}/ngrok.log").readlines()[-40:]), flush=True)
    raise SystemExit("ngrok never reached a healthy public route")

# 5. Announce, then hold the session. Kaggle kills a session after ~12 h; a
# restart means re-running this cell and the URL stays the same.
print("=" * 72, flush=True)
print("LIVE ON:", PUBLIC, flush=True)
print(f"SELF_HOSTED_LLM_URL={PUBLIC}/v1", flush=True)
print(f"SELF_HOSTED_LLM_MODEL={ALIAS}", flush=True)
print("=" * 72, flush=True)

deadline = time.time() + 11.5 * 3600
while time.time() < deadline:
    time.sleep(300)
    status, _ = get(f"http://127.0.0.1:{PORT}/health")
    if status != 200:
        print("llama-server stopped answering; tail follows", flush=True)
        print("".join(open(f"{WORK}/llama-server.log").readlines()[-40:]), flush=True)
        break
    print(time.strftime("%H:%M:%S"), f"healthy, {PUBLIC}/v1/chat/completions", flush=True)
print("session released", flush=True)
