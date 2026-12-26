#!/usr/bin/env python3
"""QLoRA fine-tuning for Minch 1.0 on a free 16 GB Tesla T4 (Kaggle / Colab).

The script fine-tunes any open-weight multilingual causal LM (Qwen 2.5 by
default, which already reads Amharic and Latin-script Afaan Oromoo) with a
4-bit NF4 adapter, then writes a standard PEFT adapter that can be pushed to
the Hugging Face Hub.

Expected dataset format (JSONL, one object per line):

    {"messages": [{"role": "system", "content": "..."},
                  {"role": "user", "content": "..."},
                  {"role": "assistant", "content": "..."}]}

A simple {"prompt": "...", "response": "..."} line is also accepted.

Quick start on Kaggle (GPU T4 x1):

    pip install -r training/requirements.txt
    python training/finetune_minch_qlora.py --dataset dataset/train_minch.jsonl
    python training/finetune_minch_qlora.py --dataset ... --push-to-hub

Memory profile (16 GB T4): 7B model in 4-bit ≈ 4.5 GB, LoRA + optimiser
states ≈ 1 GB, activations with gradient checkpointing at 1024 tokens ≈ 4 GB.
Batch size 1 with 16-step gradient accumulation gives an effective batch of 16.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path
from typing import Any

DEFAULT_MODEL = "Qwen/Qwen2.5-7B-Instruct"
DEFAULT_OUTPUT_DIR = "training/outputs/minch-1-lora"
DEFAULT_HUB_REPO = "minch-ai/minch-1-lora"
DEFAULT_SYSTEM_PROMPT = (
    "You are Minch AI (ምንጭ AI), Ethiopia's open multilingual assistant. "
    "Answer helpfully and accurately in the language of the user (Amharic, "
    "Afaan Oromoo, Tigrinya or English). Prefer clear, concrete explanations "
    "and show your working for maths and science."
)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="QLoRA fine-tune Minch 1.0 on a 16 GB T4 GPU")
    parser.add_argument("--model", default=DEFAULT_MODEL, help="base model id or local path")
    parser.add_argument("--dataset", required=True, help="training JSONL path or HF dataset id")
    parser.add_argument("--dataset-split", default="train")
    parser.add_argument("--validation-dataset", default=None, help="optional eval JSONL path")
    parser.add_argument("--output-dir", default=DEFAULT_OUTPUT_DIR)
    parser.add_argument("--max-seq-length", type=int, default=1024)
    parser.add_argument("--epochs", type=float, default=1.0)
    parser.add_argument("--batch-size", type=int, default=1)
    parser.add_argument("--grad-accum", type=int, default=16)
    parser.add_argument("--learning-rate", type=float, default=2e-4)
    parser.add_argument("--warmup-ratio", type=float, default=0.03)
    parser.add_argument("--lora-r", type=int, default=16)
    parser.add_argument("--lora-alpha", type=int, default=32)
    parser.add_argument("--lora-dropout", type=float, default=0.05)
    parser.add_argument("--lora-target-modules", default="all-linear")
    parser.add_argument("--logging-steps", type=int, default=10)
    parser.add_argument("--save-steps", type=int, default=100)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--resume-from-checkpoint", default=None)
    parser.add_argument("--push-to-hub", action="store_true")
    parser.add_argument("--hub-repo-id", default=DEFAULT_HUB_REPO)
    parser.add_argument("--hub-private", action="store_true")
    parser.add_argument("--no-smoke-test", action="store_true")
    return parser.parse_args(argv)


def require_stack() -> dict[str, Any]:
    """Import the (heavy) ML stack lazily so --help works without CUDA wheels."""
    try:
        import torch
        from datasets import load_dataset
        from peft import LoraConfig, get_peft_model, prepare_model_for_kbit_training
        from transformers import (
            AutoModelForCausalLM,
            AutoTokenizer,
            BitsAndBytesConfig,
            set_seed,
        )
        from trl import SFTConfig, SFTTrainer
    except ImportError as exc:  # pragma: no cover - depends on the runtime image
        raise SystemExit(
            f"Missing dependency: {exc.name}. Install the training stack first:\n"
            "    pip install -r training/requirements.txt"
        ) from exc

    return {
        "torch": torch,
        "load_dataset": load_dataset,
        "LoraConfig": LoraConfig,
        "get_peft_model": get_peft_model,
        "prepare_model_for_kbit_training": prepare_model_for_kbit_training,
        "AutoModelForCausalLM": AutoModelForCausalLM,
        "AutoTokenizer": AutoTokenizer,
        "BitsAndBytesConfig": BitsAndBytesConfig,
        "set_seed": set_seed,
        "SFTConfig": SFTConfig,
        "SFTTrainer": SFTTrainer,
    }


def describe_gpu(torch: Any) -> None:
    if not torch.cuda.is_available():
        raise SystemExit(
            "No CUDA device found. QLoRA needs a GPU — enable 'GPU T4 x1' on Kaggle "
            "or 'Runtime → Change runtime type → T4 GPU' on Colab."
        )
    props = torch.cuda.get_device_properties(0)
    memory_gb = props.total_memory / 1024**3
    print(f"GPU: {props.name} ({memory_gb:.1f} GB, compute capability {props.major}.{props.minor})")
    if memory_gb < 14:
        print("warning: less than 14 GB of VRAM; reduce --max-seq-length or --batch-size.")


def build_quant_config(BitsAndBytesConfig: Any, torch: Any) -> Any:
    return BitsAndBytesConfig(
        load_in_4bit=True,
        bnb_4bit_quant_type="nf4",
        bnb_4bit_use_double_quant=True,
        bnb_4bit_compute_dtype=torch.float16,
    )


def format_record(record: dict[str, Any], tokenizer: Any, max_seq_length: int) -> dict[str, str]:
    messages = record.get("messages")
    if not isinstance(messages, list) or not messages:
        prompt = str(record.get("prompt", "")).strip()
        response = str(record.get("response") or record.get("reference") or "").strip()
        if not prompt or not response:
            return {"text": ""}
        messages = [
            {"role": "system", "content": DEFAULT_SYSTEM_PROMPT},
            {"role": "user", "content": prompt},
            {"role": "assistant", "content": response},
        ]

    try:
        text = tokenizer.apply_chat_template(messages, tokenize=False, add_generation_prompt=False)
    except Exception:
        text = "\n".join(f"<|{m['role']}|>\n{m['content']}" for m in messages) + "\n"

    if not text.endswith(tokenizer.eos_token or ""):
        text += tokenizer.eos_token or ""
    return {"text": text[: max_seq_length * 8]}


def load_training_data(args: argparse.Namespace, stack: dict[str, Any], tokenizer: Any) -> Any:
    dataset_path = Path(args.dataset)
    if not dataset_path.exists() and "/" not in args.dataset:
        raise SystemExit(
            f"Training data not found at '{args.dataset}'. Pass --dataset path/to/train.jsonl "
            "with {'messages': [...]} records (see the module docstring for the format)."
        )

    if dataset_path.exists():
        dataset = stack["load_dataset"]("json", data_files=str(dataset_path), split="train")
    else:
        dataset = stack["load_dataset"](args.dataset, split=args.dataset_split)

    formatted = dataset.map(
        lambda record: format_record(record, tokenizer, args.max_seq_length),
        remove_columns=dataset.column_names,
        desc="Formatting Minch training records",
    )
    formatted = formatted.filter(lambda record: len(record["text"]) > 0)
    if len(formatted) == 0:
        raise SystemExit("No usable training rows after formatting; check the dataset schema.")
    print(f"Training rows: {len(formatted)}")
    return formatted


def make_sft_config(args: argparse.Namespace, stack: dict[str, Any]) -> Any:
    SFTConfig = stack["SFTConfig"]
    common = dict(
        output_dir=args.output_dir,
        per_device_train_batch_size=args.batch_size,
        gradient_accumulation_steps=args.grad_accum,
        num_train_epochs=args.epochs,
        learning_rate=args.learning_rate,
        lr_scheduler_type="cosine",
        warmup_ratio=args.warmup_ratio,
        logging_steps=args.logging_steps,
        save_steps=args.save_steps,
        save_total_limit=2,
        fp16=True,
        bf16=False,
        optim="paged_adamw_8bit",
        gradient_checkpointing=True,
        gradient_checkpointing_kwargs={"use_reentrant": False},
        dataset_text_field="text",
        packing=False,
        report_to="none",
        seed=args.seed,
        dataloader_pin_memory=True,
        remove_unused_columns=False,
    )
    try:
        return SFTConfig(max_length=args.max_seq_length, **common)
    except TypeError:  # trl < 0.17 calls the field max_seq_length
        return SFTConfig(max_seq_length=args.max_seq_length, **common)


def build_trainer(args: argparse.Namespace, stack: dict[str, Any], model: Any, tokenizer: Any, train_data: Any) -> Any:
    peft_config = stack["LoraConfig"](
        r=args.lora_r,
        lora_alpha=args.lora_alpha,
        lora_dropout=args.lora_dropout,
        bias="none",
        task_type="CAUSAL_LM",
        target_modules=args.lora_target_modules,
    )
    trainer_kwargs: dict[str, Any] = dict(
        model=model,
        train_dataset=train_data,
        peft_config=peft_config,
        args=make_sft_config(args, stack),
    )
    try:
        return stack["SFTTrainer"](processing_class=tokenizer, **trainer_kwargs)
    except TypeError:  # older trl signature
        return stack["SFTTrainer"](tokenizer=tokenizer, **trainer_kwargs)


def smoke_test(trainer: Any, tokenizer: Any, args: argparse.Namespace, torch: Any) -> None:
    prompt = "ሰላም፣ እንዴት ነህ? ስለ ኢትዮጵያ ቡና አጭር መረጃ ስጠኝ።"
    messages = [
        {"role": "system", "content": DEFAULT_SYSTEM_PROMPT},
        {"role": "user", "content": prompt},
    ]
    try:
        text = tokenizer.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
    except Exception:
        text = prompt
    inputs = tokenizer(text, return_tensors="pt").to(trainer.model.device)
    with torch.inference_mode():
        output = trainer.model.generate(
            **inputs,
            max_new_tokens=96,
            do_sample=True,
            temperature=0.7,
            top_p=0.9,
            repetition_penalty=1.05,
            pad_token_id=tokenizer.pad_token_id or tokenizer.eos_token_id,
        )
    completion = tokenizer.decode(output[0][inputs["input_ids"].shape[-1] :], skip_special_tokens=True)
    print("\nSmoke test (post-training adapter):")
    print(completion.strip() or "<empty generation>")


def push_adapter(args: argparse.Namespace, trainer: Any, tokenizer: Any) -> None:
    token = os.environ.get("HF_TOKEN") or os.environ.get("HUGGINGFACE_TOKEN")
    if not token:
        raise SystemExit("--push-to-hub requires the HF_TOKEN environment variable.")
    print(f"Pushing adapter to https://huggingface.co/{args.hub_repo_id}")
    trainer.model.push_to_hub(args.hub_repo_id, private=args.hub_private, token=token)
    tokenizer.push_to_hub(args.hub_repo_id, private=args.hub_private, token=token)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
    stack = require_stack()
    torch = stack["torch"]

    describe_gpu(torch)
    stack["set_seed"](args.seed)
    torch.backends.cuda.matmul.allow_tf32 = False

    print(f"Base model: {args.model}")
    tokenizer = stack["AutoTokenizer"].from_pretrained(args.model, use_fast=True)
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token
    tokenizer.padding_side = "right"

    model = stack["AutoModelForCausalLM"].from_pretrained(
        args.model,
        quantization_config=build_quant_config(stack["BitsAndBytesConfig"], torch),
        device_map={"": 0},
        torch_dtype=torch.float16,
        attn_implementation="sdpa",
    )
    model.config.use_cache = False
    model = stack["prepare_model_for_kbit_training"](model, use_gradient_checkpointing=True)

    train_data = load_training_data(args, stack, tokenizer)
    trainer = build_trainer(args, stack, model, tokenizer, train_data)

    trainable, total = trainer.model.get_nb_trainable_parameters()
    print(
        f"LoRA adapter: {trainable:,} trainable parameters "
        f"({100 * trainable / total:.2f}% of {total:,})"
    )

    trainer.train(resume_from_checkpoint=args.resume_from_checkpoint)

    output_dir = Path(args.output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    trainer.save_model(str(output_dir))
    tokenizer.save_pretrained(str(output_dir))

    metadata = {
        "base_model": args.model,
        "method": "qlora-4bit-nf4",
        "lora_r": args.lora_r,
        "lora_alpha": args.lora_alpha,
        "lora_dropout": args.lora_dropout,
        "target_modules": args.lora_target_modules,
        "max_seq_length": args.max_seq_length,
        "epochs": args.epochs,
        "learning_rate": args.learning_rate,
        "effective_batch_size": args.batch_size * args.grad_accum,
        "train_rows": len(train_data),
        "hub_repo_id": args.hub_repo_id if args.push_to_hub else None,
    }
    (output_dir / "minch_adapter_metadata.json").write_text(
        json.dumps(metadata, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )

    if not args.no_smoke_test:
        smoke_test(trainer, tokenizer, args, torch)

    if args.push_to_hub:
        push_adapter(args, trainer, tokenizer)

    print(f"\nLoRA adapter saved to {output_dir}")
    print(
        "Serve it with vLLM, e.g.:\n"
        f"  vllm serve {args.model} --enable-lora "
        f"--lora-modules minch-1={output_dir} --max-model-len 4096"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
