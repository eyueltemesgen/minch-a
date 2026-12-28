#!/usr/bin/env python3
"""Upload a GGUF to the Minch R2 bucket so Kaggle sessions can pull it directly.

Kaggle kernels have no fast link to Hugging Face on every run, and the tunnel
URL changes every session, so the weights live in R2 and only the door moves.

    python ml/upload_model_r2.py \
      --repo bartowski/Qwen2.5-3B-Instruct-GGUF \
      --file Qwen2.5-3B-Instruct-Q4_K_M.gguf \
      --key models/base/Qwen2.5-3B-Instruct-Q4_K_M.gguf

    # publish a fine-tune: also writes models/latest.json, which the serve
    # notebook reads first
    python ml/upload_model_r2.py --local out/minch-ai-v1.gguf \
      --key models/finetune/minch-ai-v1.gguf --latest

Credentials come from the environment (backend/.env.local in this repo):
R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET, R2_ENDPOINT.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import time
from pathlib import Path

CHUNK = 8 * 1024 * 1024


def env(name: str) -> str:
    value = os.environ.get(name)
    if not value:
        sys.exit(f"{name} is not set; source backend/.env.local first")
    return value


def r2_client():
    import boto3
    from botocore.config import Config

    return boto3.client(
        "s3",
        endpoint_url=os.environ.get("R2_ENDPOINT") or f"https://{env('R2_ACCOUNT_ID')}.r2.cloudflarestorage.com",
        aws_access_key_id=env("R2_ACCESS_KEY_ID"),
        aws_secret_access_key=env("R2_SECRET_ACCESS_KEY"),
        region_name="auto",
        config=Config(signature_version="s3v4"),
    )


def download_from_hf(repo: str, filename: str, target: Path) -> Path:
    import urllib.request

    url = f"https://huggingface.co/{repo}/resolve/main/{filename}"
    token = os.environ.get("HF_TOKEN")
    request = urllib.request.Request(url)
    if token:
        request.add_header("Authorization", f"Bearer {token}")

    print(f"downloading {url}")
    started = time.time()
    with urllib.request.urlopen(request) as response, target.open("wb") as out:
        total = int(response.headers.get("content-length") or 0)
        done = 0
        next_report = 0.1
        while chunk := response.read(CHUNK):
            out.write(chunk)
            done += len(chunk)
            if total and done / total >= next_report:
                print(f"  {done / 1e9:.2f} / {total / 1e9:.2f} GB", flush=True)
                next_report += 0.1
    print(f"downloaded {target} in {time.time() - started:.0f}s")
    return target


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        while chunk := handle.read(CHUNK):
            digest.update(chunk)
    return digest.hexdigest()


def main() -> None:
    parser = argparse.ArgumentParser()
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--repo", help="Hugging Face repo, e.g. bartowski/Qwen2.5-3B-Instruct-GGUF")
    source.add_argument("--local", help="path to a GGUF already on disk")
    parser.add_argument("--file", help="GGUF filename inside --repo")
    parser.add_argument("--key", required=True, help="object key in the bucket")
    parser.add_argument("--latest", action="store_true", help="also write models/latest.json")
    parser.add_argument("--bucket", default=os.environ.get("R2_BUCKET"))
    args = parser.parse_args()

    bucket = args.bucket or env("R2_BUCKET")
    if args.repo:
        if not args.file:
            sys.exit("--file is required with --repo")
        cache = Path(os.environ.get("MODEL_CACHE", "/tmp/minch-models"))
        cache.mkdir(parents=True, exist_ok=True)
        path = cache / args.file
        if not path.exists() or path.stat().st_size == 0:
            path = download_from_hf(args.repo, args.file, path)
    else:
        path = Path(args.local)
        if not path.exists():
            sys.exit(f"no such file: {path}")

    size = path.stat().st_size
    digest = sha256(path)
    print(f"uploading {path} ({size / 1e9:.2f} GB) -> s3://{bucket}/{args.key}")
    client = r2_client()
    client.upload_file(str(path), bucket, args.key, ExtraArgs={"ContentType": "application/octet-stream"})

    head = client.head_object(Bucket=bucket, Key=args.key)
    if head["ContentLength"] != size:
        sys.exit(f"size mismatch after upload: {head['ContentLength']} != {size}")
    print(f"verified s3://{bucket}/{args.key} ({head['ContentLength']} bytes)")

    if args.latest:
        pointer = {
            "file": args.key,
            "bytes": size,
            "sha256": digest,
            "source": args.repo or "local",
            "published_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        }
        client.put_object(
            Bucket=bucket,
            Key="models/latest.json",
            Body=json.dumps(pointer, indent=2).encode(),
            ContentType="application/json",
        )
        print("wrote models/latest.json:", json.dumps(pointer))


if __name__ == "__main__":
    main()
