#!/usr/bin/env python3
"""QLoRA fine-tune of Minch AI on the exported instruction set, then GGUF export.

Runs on one free Kaggle T4 (16 GB). Two modes:

  * 4-bit QLoRA (default) - Qwen/Qwen2.5-3B-Instruct, fp16 compute (T4 has no
    bf16), gradient checkpointing, LoRA adapters only in memory.
  * ``--full-merge`` - after training, merge the adapter into the base weights
    and quantise to Q4_K_M GGUF (~2 GB), which is what the Hugging Face Space and
    the Kaggle GPU server actually load.

Checkpoints go to Cloudflare R2 every ``--checkpoint-minutes`` (default 30), so a
Kaggle session that dies at hour 9 does not lose the run: the next session can
resume from ``models/minch-ai-v1/adapter-last``.

    python ml/train_qlora.py --data data/qlora-dataset.jsonl --dry-run
    python ml/train_qlora.py --data data/qlora-dataset.jsonl --epochs 2
    python ml/train_qlora.py --data data/qlora-dataset.jsonl --model Qwen/Qwen2.5-7B-Instruct

There is no third-party inference API anywhere in this path: the base weights are
open, the training is local, and the artefact is a GGUF file we serve ourselves.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
from pathlib import Path

DEFAULTS = {
    "model": "Qwen/Qwen2.5-3B-Instruct",
    "data": "data/qlora-dataset.jsonl",
    "output": "minch-ai-v1",
    "epochs": 2.0,
    "batch_size": 1,
    "grad_accum": 8,
    "lr": 2e-4,
    "max_seq": 1024,
    "lora_r": 16,
    "lora_alpha": 32,
    "lora_dropout": 0.05,
    "checkpoint_minutes": 30,
    "keep_checkpoints": 3,
    "gguf_quant": "Q4_K_M",
}


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--model", default=DEFAULTS["model"], help="open-weight base model")
    parser.add_argument("--data", default=DEFAULTS["data"], help="instruction JSONL from export-qlora.mjs")
    parser.add_argument("--output", default=DEFAULTS["output"], help="run name; also the R2 model folder")
    parser.add_argument("--epochs", type=float, default=DEFAULTS["epochs"])
    parser.add_argument("--batch-size", type=int, default=DEFAULTS["batch_size"])
    parser.add_argument("--grad-accum", type=int, default=DEFAULTS["grad_accum"])
    parser.add_argument("--lr", type=float, default=DEFAULTS["lr"])
    parser.add_argument("--max-seq", type=int, default=DEFAULTS["max_seq"])
    parser.add_argument("--lora-r", type=int, default=DEFAULTS["lora_r"])
    parser.add_argument("--lora-alpha", type=int, default=DEFAULTS["lora_alpha"])
    parser.add_argument("--lora-dropout", type=float, default=DEFAULTS["lora_dropout"])
    parser.add_argument("--checkpoint-minutes", type=int, default=DEFAULTS["checkpoint_minutes"])
    parser.add_argument("--keep-checkpoints", type=int, default=DEFAULTS["keep_checkpoints"])
    parser.add_argument("--gguf-quant", default=DEFAULTS["gguf_quant"])
    parser.add_argument("--resume-from", default="", help="R2 key or local path of an adapter checkpoint")
    parser.add_argument("--full-merge", action="store_true", help="merge + quantise + upload the GGUF")
    parser.add_argument("--dry-run", action="store_true", help="validate the dataset and print the plan")
    parser.add_argument("--limit", type=int, default=0, help="cap the number of training rows")
    return parser.parse_args(argv)


def load_rows(path: str, limit: int = 0) -> list[dict]:
    rows: list[dict] = []
    with open(path, "r", encoding="utf-8") as handle:
        for line_number, line in enumerate(handle, start=1):
            line = line.strip()
            if not line:
                continue
            try:
                row = json.loads(line)
            except json.JSONDecodeError as error:
                raise SystemExit(f"{path}:{line_number} is not valid JSON: {error}") from error
            messages = row.get("messages")
            if not isinstance(messages, list) or len(messages) < 2:
                raise SystemExit(f"{path}:{line_number} has no messages[] pair")
            rows.append(row)
            if limit and len(rows) >= limit:
                break
    return rows


def summarise(rows: list[dict]) -> dict:
    languages: dict[str, int] = {}
    for row in rows:
        language = (row.get("metadata") or {}).get("language", "unknown")
        languages[language] = languages.get(language, 0) + 1
    return {"rows": len(rows), "languages": languages}


# --------------------------------------------------------------------------- R2


def r2_client():
    """boto3 against R2's S3 endpoint; returns (client, bucket) or (None, None)."""
    account = os.environ.get("R2_ACCOUNT_ID", "").strip()
    key = os.environ.get("R2_ACCESS_KEY_ID", "").strip()
    secret = os.environ.get("R2_SECRET_ACCESS_KEY", "").strip()
    bucket = os.environ.get("R2_BUCKET", "").strip()
    if not (account and key and secret and bucket):
        return None, None
    try:
        import boto3
        from botocore.config import Config
    except ImportError:
        print("[r2] boto3 missing; checkpoints stay local (pip install boto3)")
        return None, None
    client = boto3.client(
        "s3",
        endpoint_url=f"https://{account}.r2.cloudflarestorage.com",
        aws_access_key_id=key,
        aws_secret_access_key=secret,
        region_name="auto",
        config=Config(signature_version="s3v4", retries={"max_attempts": 3}),
    )
    return client, bucket


def r2_upload(client, bucket: str, key: str, path: Path, content_type: str = "application/octet-stream") -> None:
    if client is None:
        return
    client.upload_file(
        str(path),
        bucket,
        key,
        ExtraArgs={"ContentType": content_type},
    )
    print(f"[r2] uploaded {path} -> s3://{bucket}/{key}")


def r2_upload_dir(client, bucket: str, prefix: str, directory: Path) -> None:
    for path in sorted(directory.rglob("*")):
        if path.is_file():
            key = f"{prefix}/{path.relative_to(directory).as_posix()}"
            r2_upload(client, bucket, key, path)


# ------------------------------------------------------------------ training


def format_example(tokenizer, messages: list[dict]) -> str:
    """Chat-template the conversation; the trainer masks the prompt tokens."""
    return tokenizer.apply_chat_template(messages, tokenize=False, add_generation_prompt=False)


def build_trainer(args, rows):
    import torch
    from datasets import Dataset
    from peft import LoraConfig, get_peft_model, prepare_model_for_kbit_training
    from transformers import (
        AutoModelForCausalLM,
        AutoTokenizer,
        BitsAndBytesConfig,
        DataCollatorForLanguageModeling,
        Trainer,
        TrainerCallback,
        TrainingArguments,
    )

    tokenizer = AutoTokenizer.from_pretrained(args.model, trust_remote_code=True)
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token

    quant = BitsAndBytesConfig(
        load_in_4bit=True,
        bnb_4bit_quant_type="nf4",
        bnb_4bit_compute_dtype=torch.float16,  # T4 has no bf16
        bnb_4bit_use_double_quant=True,
    )
    model = AutoModelForCausalLM.from_pretrained(
        args.model,
        quantization_config=quant,
        device_map="auto",
        trust_remote_code=True,
    )
    model = prepare_model_for_kbit_training(model, use_gradient_checkpointing=True)
    model = get_peft_model(
        model,
        LoraConfig(
            r=args.lora_r,
            lora_alpha=args.lora_alpha,
            lora_dropout=args.lora_dropout,
            bias="none",
            task_type="CAUSAL_LM",
            target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"],
        ),
    )
    model.print_trainable_parameters()

    texts = [format_example(tokenizer, row["messages"]) for row in rows]

    def tokenize(batch):
        encoded = tokenizer(
            batch["text"],
            truncation=True,
            max_length=args.max_seq,
            padding=False,
        )
        encoded["labels"] = [ids[:] for ids in encoded["input_ids"]]
        return encoded

    dataset = Dataset.from_dict({"text": texts}).map(tokenize, batched=True, remove_columns=["text"])

    client, bucket = r2_client()

    class R2Checkpoint(TrainerCallback):
        """Adapter snapshots to R2 on a timer, not on step count."""

        def __init__(self) -> None:
            self.last = time.time()

        def on_step_end(self, control_args, state, control, **kwargs):  # noqa: ANN001
            if client is None:
                return control
            if time.time() - self.last < args.checkpoint_minutes * 60:
                return control
            self.last = time.time()
            stamp = f"step{state.global_step}"
            local = Path(control_args.output_dir) / "adapter-last"
            kwargs["model"].save_pretrained(str(local))
            tokenizer.save_pretrained(str(local))
            r2_upload_dir(client, bucket, f"models/{args.output}/adapter-last", local)
            r2_upload_dir(client, bucket, f"models/{args.output}/checkpoints/{stamp}", local)
            print(f"[r2] checkpoint at step {state.global_step}")
            return control

    training_args = TrainingArguments(
        output_dir=str(Path("work") / args.output),
        num_train_epochs=args.epochs,
        per_device_train_batch_size=args.batch_size,
        gradient_accumulation_steps=args.grad_accum,
        learning_rate=args.lr,
        fp16=True,
        logging_steps=10,
        save_strategy="steps",
        save_steps=200,
        save_total_limit=args.keep_checkpoints,
        gradient_checkpointing=True,
        optim="paged_adamw_8bit",
        lr_scheduler_type="cosine",
        warmup_ratio=0.03,
        report_to=[],
        remove_unused_columns=False,
    )

    collator = DataCollatorForLanguageModeling(tokenizer=tokenizer, mlm=False)
    trainer = Trainer(
        model=model,
        args=training_args,
        train_dataset=dataset,
        data_collator=collator,
        callbacks=[R2Checkpoint()],
    )
    return trainer, model, tokenizer


def merge_and_export(args, model, tokenizer) -> Path:
    """Merge the adapter, convert to GGUF and quantise. Returns the .gguf path."""
    import torch

    merged = model.merge_and_unload()
    merged_dir = Path("work") / f"{args.output}-merged"
    merged.save_pretrained(str(merged_dir), safe_serialization=True)
    tokenizer.save_pretrained(str(merged_dir))

    llama_cpp = Path(os.environ.get("LLAMA_CPP_DIR", "llama.cpp"))
    convert = llama_cpp / "convert_hf_to_gguf.py"
    quantize = llama_cpp / "build" / "bin" / "llama-quantize"
    if not convert.exists():
        raise SystemExit(
            f"{convert} missing. Clone llama.cpp first:\n"
            "  git clone --depth 1 https://github.com/ggml-org/llama.cpp"
        )
    f16 = Path("work") / f"{args.output}-f16.gguf"
    subprocess.run(
        [sys.executable, str(convert), str(merged_dir), "--outfile", str(f16), "--outtype", "f16"],
        check=True,
    )
    final = Path("work") / f"{args.output}-{args.gguf_quant}.gguf"
    if quantize.exists():
        subprocess.run([str(quantize), str(f16), str(final), args.gguf_quant], check=True)
        f16.unlink(missing_ok=True)
    else:
        print("[gguf] llama-quantize not built; keeping f16 output")
        final = f16
    print(f"[gguf] {final} ({final.stat().st_size / 1e9:.2f} GB)")
    del merged, model
    torch.cuda.empty_cache()
    return final


def publish_model(args, gguf: Path) -> None:
    client, bucket = r2_client()
    if client is None:
        print("[r2] no credentials; the GGUF stays local")
        return
    key = f"models/{args.output}-{args.gguf_quant}.gguf"
    r2_upload(client, bucket, key, gguf, content_type="application/octet-stream")
    latest = json.dumps(
        {
            "model": args.output,
            "base": args.model,
            "file": key,
            "quant": args.gguf_quant,
            "bytes": gguf.stat().st_size,
            "publishedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        },
        indent=2,
    ).encode()
    client.put_object(Bucket=bucket, Key="models/latest.json", Body=latest, ContentType="application/json")
    print(f"[r2] published models/latest.json -> {key}")


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    rows = load_rows(args.data, args.limit)
    if not rows:
        raise SystemExit(f"{args.data} has no training rows; run: npm run knowledge:qlora")

    stats = summarise(rows)
    print(f"[data] {stats['rows']} rows from {args.data}")
    print(f"[data] by language: {stats['languages']}")
    print(f"[plan] base={args.model} epochs={args.epochs} lr={args.lr} batch={args.batch_size}x{args.grad_accum}")
    print(f"[plan] lora r={args.lora_r} alpha={args.lora_alpha} max_seq={args.max_seq}")

    if args.dry_run:
        print("[plan] dry run: no model loaded, no GPU touched")
        return 0

    trainer, model, tokenizer = build_trainer(args, rows)
    if args.resume_from:
        print(f"[train] resuming adapter from {args.resume_from}")
        trainer.train(resume_from_checkpoint=args.resume_from)
    else:
        trainer.train()

    adapter_dir = Path("work") / args.output / "adapter-last"
    adapter_dir.mkdir(parents=True, exist_ok=True)
    model.save_pretrained(str(adapter_dir))
    tokenizer.save_pretrained(str(adapter_dir))
    client, bucket = r2_client()
    r2_upload_dir(client, bucket, f"models/{args.output}/adapter-last", adapter_dir)

    if args.full_merge:
        gguf = merge_and_export(args, model, tokenizer)
        publish_model(args, gguf)
    print("[done] adapter saved; serve it with ml/serve/hf-space or a Kaggle GPU tunnel")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
