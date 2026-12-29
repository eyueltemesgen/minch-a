#!/usr/bin/env python3
"""Wait for a Kaggle session to publish models/tunnel.json, then wire Vercel.

Polls R2, proves the tunnel answers, upserts the four inference variables on the
Vercel project, redeploys to production, then exercises the live endpoints and
writes a JSON report. Unattended by design: run it in the background before the
notebook starts, read the report when it finishes.

Environment:
  VERCEL_TOKEN                      required
  WATCH_URL          optional; poll this URL instead of R2 (needed with a static
                     ngrok domain, where the URL is known before the session starts)
  R2_ACCOUNT_ID R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY R2_BUCKET
                     required unless WATCH_URL is set
  VERCEL_PROJECT     default prj_wwLSqEs7zJLHVyvEDMSndQDDIEDA
  VERCEL_CLI_CWD     default backend/
  MINCH_MODEL        default minch-ai-v1
  POLL_SECONDS       default 45
  MAX_HOURS          default 4
  FRESH_MINUTES      default 30   (older tunnel.json pointers are ignored)
  REPORT_PATH        default /tmp/minch-report.json
  LOG_PATH           default /tmp/minch-watch.log
  SKIP_DEPLOY=1      wire the variables and stop
"""
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

PROJECT = os.environ.get("VERCEL_PROJECT", "prj_wwLSqEs7zJLHVyvEDMSndQDDIEDA")
CLI_CWD = str(Path(os.environ.get("VERCEL_CLI_CWD", "backend")).resolve())
MODEL = os.environ.get("MINCH_MODEL", "minch-ai-v1")
POLL = int(os.environ.get("POLL_SECONDS", "45"))
MAX_HOURS = float(os.environ.get("MAX_HOURS", "4"))
FRESH_SECONDS = int(os.environ.get("FRESH_MINUTES", "30")) * 60
REPORT = os.environ.get("REPORT_PATH", "/tmp/minch-report.json")
LOG = os.environ.get("LOG_PATH", "/tmp/minch-watch.log")
API = "https://minchai-api.vercel.app"
CHAT = "https://minchai.vercel.app/api/chat"
NGROK = {"ngrok-skip-browser-warning": "true"}
WATCH_URL = os.environ.get("WATCH_URL", "").strip().rstrip("/")

TOKEN = os.environ.get("VERCEL_TOKEN", "")


def log(message):
    line = f"{time.strftime('%H:%M:%S')} {message}"
    with open(LOG, "a") as handle:
        handle.write(line + "\n")
    print(line, flush=True)


def vercel(path, method="GET", body=None):
    request = urllib.request.Request(
        f"https://api.vercel.com{path}",
        method=method,
        headers={"Authorization": f"Bearer {TOKEN}", "Content-Type": "application/json"},
        data=json.dumps(body).encode() if body is not None else None,
    )
    with urllib.request.urlopen(request, timeout=60) as response:
        return json.loads(response.read() or b"{}")


def http(url, method="GET", headers=None, payload=None, timeout=60):
    request = urllib.request.Request(
        url,
        method=method,
        headers={"User-Agent": "minch-watch/1", **(headers or {})},
        data=json.dumps(payload).encode() if payload is not None else None,
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return response.status, response.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as error:
        return error.code, error.read().decode("utf-8", "replace")


def r2_client():
    import boto3
    from botocore.config import Config

    return boto3.client(
        "s3",
        endpoint_url=f"https://{os.environ['R2_ACCOUNT_ID']}.r2.cloudflarestorage.com",
        aws_access_key_id=os.environ["R2_ACCESS_KEY_ID"],
        aws_secret_access_key=os.environ["R2_SECRET_ACCESS_KEY"],
        region_name="auto",
        config=Config(signature_version="s3v4"),
    )


def pointer_age(pointer):
    started = pointer.get("started_at")
    if not started:
        return None
    return time.time() - time.mktime(time.strptime(started, "%Y-%m-%dT%H:%M:%SZ")) - time.timezone


def wait_for_tunnel(deadline):
    client = r2_client()
    bucket = os.environ["R2_BUCKET"]
    while time.time() < deadline:
        try:
            pointer = json.loads(client.get_object(Bucket=bucket, Key="models/tunnel.json")["Body"].read())
            age = pointer_age(pointer)
            if pointer.get("url") and (age is None or age < FRESH_SECONDS):
                log(f"tunnel.json: {json.dumps(pointer)}")
                return pointer
            log(f"tunnel.json is stale ({None if age is None else round(age / 60)} min old); waiting")
        except client.exceptions.NoSuchKey:
            pass
        except Exception as error:  # noqa: BLE001 - transient R2/network failures
            log(f"R2 poll error: {type(error).__name__}: {error}")
        time.sleep(POLL)
    return None


def prove_upstream(url, deadline):
    attempt = 0
    while time.time() < deadline:
        attempt += 1
        status, body = http(f"{url}/v1/models", headers=NGROK, timeout=20)
        if status == 200:
            log(f"upstream /v1/models ok: {body[:160]}")
            break
        if attempt % 10 == 1:
            log(f"upstream not ready ({status}); attempt {attempt}")
        time.sleep(int(os.environ.get("PROVE_SECONDS", "30")))
    else:
        log("upstream never answered before the deadline")
        return False
    status, body = http(
        f"{url}/v1/chat/completions",
        method="POST",
        headers={**NGROK, "Content-Type": "application/json"},
        payload={
            "model": MODEL,
            "messages": [{"role": "user", "content": "Reply with one short English sentence: what is your name?"}],
            "max_tokens": 64,
        },
        timeout=180,
    )
    log(f"upstream chat: {status} {body[:240]}")
    return status == 200


def upsert_env(key, value):
    envs = vercel(f"/v10/projects/{PROJECT}/env").get("envs", [])
    targets = ["production", "preview", "development"]
    existing = [entry for entry in envs if entry["key"] == key]
    if existing:
        vercel(f"/v10/projects/{PROJECT}/env/{existing[0]['id']}", "PATCH", {"value": value, "target": targets})
        log(f"env {key} updated")
    else:
        vercel(
            f"/v10/projects/{PROJECT}/env",
            "POST",
            {"key": key, "value": value, "type": "encrypted", "target": targets},
        )
        log(f"env {key} created")


def deploy():
    process = subprocess.run(
        ["npx", "--yes", "vercel@latest", "deploy", "--prod", "--yes", "--token", TOKEN],
        cwd=CLI_CWD,
        capture_output=True,
        text=True,
        timeout=1200,
        env={**os.environ, "VERCEL_TOKEN": TOKEN},
    )
    output = (process.stdout or "") + (process.stderr or "")
    urls = re.findall(r"https://[a-z0-9-]+\.vercel\.app", output)
    url = urls[-1] if urls else ""
    log(f"deploy exit {process.returncode} {url}")
    if process.returncode != 0:
        log(output[-1500:])
    return process.returncode == 0, url


def wait_for_api():
    for _ in range(40):
        status, body = http(f"{API}/api/health", timeout=30)
        if status == 200:
            health = json.loads(body)
            if health.get("inferenceConfigured") and health.get("mockProvider") is False:
                return health
            log(f"health pending: inferenceConfigured={health.get('inferenceConfigured')} mock={health.get('mockProvider')}")
        else:
            log(f"health {status}")
        time.sleep(15)
    return None


def read_sse(body):
    text, provider = [], None
    for line in body.splitlines():
        if not line.startswith("data:"):
            continue
        try:
            frame = json.loads(line[len("data:"):].strip())
        except json.JSONDecodeError:
            continue
        if "text" in frame:
            text.append(frame["text"])
        elif "provider" in frame:
            provider = frame["provider"]
    return "".join(text), provider


def chat(language, greeting):
    started = time.time()
    status, body = http(
        CHAT,
        method="POST",
        headers={"Content-Type": "application/json", "Accept": "text/event-stream"},
        payload={"messages": [{"role": "user", "content": greeting}], "stream": True, "maxTokens": 256},
        timeout=180,
    )
    reply, provider = read_sse(body)
    return {
        "language": language,
        "greeting": greeting,
        "status": status,
        "seconds": round(time.time() - started, 1),
        "provider": provider,
        "reply": reply.strip()[:400],
    }


def main():
    required = ["VERCEL_TOKEN"]
    if not WATCH_URL:
        required += ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET"]
    missing = [k for k in required if not os.environ.get(k)]
    if missing:
        log(f"missing environment: {', '.join(missing)}")
        return 1
    Path(LOG).write_text("")
    deadline = time.time() + MAX_HOURS * 3600
    if WATCH_URL:
        log(f"polling {WATCH_URL} directly for {MAX_HOURS}h")
        pointer = {"url": WATCH_URL, "model": MODEL, "source": "static-url"}
    else:
        log(f"watching models/tunnel.json for {MAX_HOURS}h")
        pointer = wait_for_tunnel(deadline)
        if not pointer:
            log("no fresh tunnel pointer within the window")
            return 1
    url = pointer["url"].rstrip("/")
    if not prove_upstream(url, deadline):
        log("leaving Vercel untouched")
        return 1

    upsert_env("MINCH_INFERENCE_URL", f"{url}/v1")
    upsert_env("MINCH_INFERENCE_MODEL", MODEL)
    upsert_env("SELF_HOSTED_LLM_URL", f"{url}/v1")
    upsert_env("SELF_HOSTED_LLM_MODEL", MODEL)

    report = {"tunnel": pointer, "url": url, "model": MODEL}
    if os.environ.get("SKIP_DEPLOY") == "1":
        log("SKIP_DEPLOY set; variables wired, no deployment")
        Path(REPORT).write_text(json.dumps(report, indent=2, ensure_ascii=False))
        return 0

    ok, deployment = deploy()
    report.update({"deployed": ok, "deployment": deployment})
    health = wait_for_api() if ok else None
    report["health"] = health
    if health:
        report["chats"] = [
            chat("en", "Hello! How are you today?"),
            chat("am", "ሰላም! እንዴት ነህ?"),
            chat("om", "Akkam! Attam jirta?"),
            chat("ti", "ሰላም! ከመይ ኣለኻ?"),
        ]
    Path(REPORT).write_text(json.dumps(report, indent=2, ensure_ascii=False))
    log("report written")
    return 0


if __name__ == "__main__":
    sys.exit(main())
