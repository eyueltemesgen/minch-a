#!/usr/bin/env python3
"""QLoRA fine-tuning for Minch 1.0 on a free 16 GB Tesla T4 (Kaggle / Colab).

Trains a multilingual base (Qwen3-8B by default) on Amharic, Afaan Oromoo,
Tigrinya and English data, adapts the token embedding and output head as well
as every linear layer, then evaluates nine held-out Ge'ez prompts before
exporting the adapter.

Why the embeddings are in the LoRA target set: measured on Qwen's tokenizer,
Ge'ez text costs 0.77 characters per token against 3.60 for English, so the
model sees Amharic as fragmented sub-word soup. Adapting ``embed_tokens`` and
``lm_head`` lets the adapter reshape those vectors instead of emitting broken
tokens.

Quick start on Kaggle (GPU T4 x1, internet on):

    pip install -r training/requirements.txt
    python training/finetune_minch_qlora.py --build-data --per-language 1500
    python training/finetune_minch_qlora.py \
        --dataset dataset/train_minch_multilingual.jsonl --push-to-hub

Memory profile (16 GB T4): 8B model in 4-bit ≈ 5 GB, LoRA (r=32 over all linear
layers plus the embeddings) ≈ 130 M parameters ≈ 0.8 GB with paged 8-bit
AdamW, activations with gradient checkpointing at 1024 tokens ≈ 4 GB.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))

import minch_data  # noqa: E402
import minch_eval  # noqa: E402

MODEL_PROFILES: dict[str, str] = {
    "qwen3-8b": "unsloth/Qwen3-8B-bnb-4bit",
    "qwen2.5-7b": "unsloth/Qwen2.5-7B-Instruct-bnb-4bit",
    "qwen3.5-9b": "unsloth/Qwen3.5-9B",
}

# Models that look multilingual but cannot serve Ge'ez, documented so nobody
# re-discovers it the hard way.
UNSUPPORTED_MODELS = {
    "aya-expanse": (
        "Aya Expanse covers 23 languages (en, fr, de, es, it, pt, ja, ko, zh, ar, "
        "el, fa, pl, id, cs, he, hi, nl, ro, ru, tr, uk, vi) — no Amharic, Afaan "
        "Oromoo or Tigrinya — and ships under CC-BY-NC-4.0 (non-commercial)."
    )
}

DEFAULT_PROFILE = "qwen3-8b"
DEFAULT_OUTPUT_DIR = "training/outputs/minch-1-lora"
DEFAULT_EVAL_REPORT = "training/outputs/minch-1-eval.json"
DEFAULT_DATASET = "dataset/train_minch_multilingual.jsonl"
DEFAULT_HUB_REPO = "minch-ai/minch-1-lora"
EXTRA_TARGET_MODULES = ("embed_tokens", "lm_head")


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="QLoRA fine-tune Minch 1.0 on a 16 GB T4 GPU")
    parser.add_argument("--model", default=None, help="base model id or local path")
    parser.add_argument(
        "--model-profile", default=None, choices=sorted(MODEL_PROFILES), help="named base-model preset"
    )
    parser.add_argument("--dataset", default=None, help="training JSONL path or HF dataset id")
    parser.add_argument(
        "--build-data", action="store_true", help="build the multilingual dataset from open sources first"
    )
    parser.add_argument("--seed-file", default=minch_data.SEED_FILE)
    parser.add_argument("--per-language", type=int, default=1500, help="rows per language when building")
    parser.add_argument("--dataset-split", default="train")
    parser.add_argument("--output-dir", default=DEFAULT_OUTPUT_DIR)
    parser.add_argument("--max-seq-length", type=int, default=1024)
    parser.add_argument("--epochs", type=float, default=1.0)
    parser.add_argument("--batch-size", type=int, default=1)
    parser.add_argument("--grad-accum", type=int, default=16)
    parser.add_argument("--learning-rate", type=float, default=2e-4)
    parser.add_argument("--warmup-ratio", type=float, default=0.03)
    parser.add_argument("--lora-r", type=int, default=32)
    parser.add_argument("--lora-alpha", type=int, default=64)
    parser.add_argument("--lora-dropout", type=float, default=0.05)
    parser.add_argument(
        "--lora-target-modules",
        default="all-linear",
        help="'all-linear' (every linear layer plus embed_tokens/lm_head) or a comma list",
    )
    parser.add_argument("--backend", default="transformers", choices=["transformers", "unsloth"])
    parser.add_argument("--logging-steps", type=int, default=10)
    parser.add_argument("--save-steps", type=int, default=100)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--resume-from-checkpoint", default=None)
    parser.add_argument("--eval-report", default=DEFAULT_EVAL_REPORT)
    parser.add_argument("--eval-max-new-tokens", type=int, default=160)
    parser.add_argument("--skip-eval", action="store_true", help="skip the Ge'ez evaluation gate")
    parser.add_argument(
        "--require-eval-pass",
        action="store_true",
        help="abort before export when any evaluation prompt still produces broken script",
    )
    parser.add_argument("--export-gguf", action="store_true", help="merge the adapter and convert to GGUF")
    parser.add_argument("--gguf-quant", default="q4_k_m")
    parser.add_argument("--push-to-hub", action="store_true")
    parser.add_argument("--hub-repo-id", default=DEFAULT_HUB_REPO)
    parser.add_argument("--hub-private", action="store_true")
    return parser.parse_args(argv)


def resolve_model(args: argparse.Namespace) -> str:
    if args.model:
        name = args.model
    elif args.model_profile:
        name = MODEL_PROFILES[args.model_profile]
    else:
        name = MODEL_PROFILES[DEFAULT_PROFILE]
    lowered = name.lower()
    for blocked, reason in UNSUPPORTED_MODELS.items():
        if blocked in lowered:
            raise SystemExit(
                f"{name} is not a suitable Minch base model.\n{reason}\n"
                f"Use --model-profile {DEFAULT_PROFILE} instead."
            )
    return name


def require_stack(backend: str) -> dict[str, Any]:
    """Import the (heavy) ML stack lazily so --help works without CUDA wheels."""
    try:
        import torch
        from datasets import load_dataset
        from peft import LoraConfig
        from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig, set_seed
        from trl import SFTConfig, SFTTrainer
    except ImportError as exc:  # pragma: no cover - depends on the runtime image
        raise SystemExit(
            f"Missing dependency: {exc.name}. Install the training stack first:\n"
            "    pip install -r training/requirements.txt"
        ) from exc

    stack: dict[str, Any] = {
        "torch": torch,
        "load_dataset": load_dataset,
        "LoraConfig": LoraConfig,
        "AutoModelForCausalLM": AutoModelForCausalLM,
        "AutoTokenizer": AutoTokenizer,
        "BitsAndBytesConfig": BitsAndBytesConfig,
        "set_seed": set_seed,
        "SFTConfig": SFTConfig,
        "SFTTrainer": SFTTrainer,
    }
    if backend == "unsloth":
        try:
            from unsloth import FastLanguageModel
        except ImportError as exc:
            raise SystemExit(
                "The Unsloth backend needs its own wheel:\n"
                "    pip install unsloth\n"
                "It pins specific torch/transformers versions, so install it in a fresh session."
            ) from exc
        stack["FastLanguageModel"] = FastLanguageModel
    return stack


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


def resolve_target_modules(model: Any, spec: str, torch: Any) -> list[str]:
    """Expand 'all-linear' into concrete module names and add embedding and head.

    PEFT only honours its own ``all-linear`` shortcut when it receives the bare
    string, which cannot be combined with extra module names, so the expansion
    happens here and the adapters always get the explicit list.
    """
    if spec not in ("all-linear", "all_linear"):
        return [name.strip() for name in spec.split(",") if name.strip()]
    names = {
        module_name.split(".")[-1]
        for module_name, module in model.named_modules()
        if isinstance(module, torch.nn.Linear)
    }
    names.update(EXTRA_TARGET_MODULES)
    return sorted(names)


def build_quant_config(stack: dict[str, Any], torch: Any) -> Any:
    return stack["BitsAndBytesConfig"](
        load_in_4bit=True,
        bnb_4bit_quant_type="nf4",
        bnb_4bit_use_double_quant=True,
        bnb_4bit_compute_dtype=torch.float16,
    )


def load_model_and_tokenizer(args: argparse.Namespace, stack: dict[str, Any]) -> tuple[Any, Any]:
    torch = stack["torch"]
    model_name = resolve_model(args)
    print(f"Base model: {model_name} (backend: {args.backend})")

    if args.backend == "unsloth":
        model, tokenizer = stack["FastLanguageModel"].from_pretrained(
            model_name=model_name,
            max_seq_length=args.max_seq_length,
            dtype=torch.float16,
            load_in_4bit=True,
        )
    else:
        tokenizer = stack["AutoTokenizer"].from_pretrained(model_name, use_fast=True)
        model = stack["AutoModelForCausalLM"].from_pretrained(
            model_name,
            quantization_config=build_quant_config(stack, torch),
            device_map={"": 0},
            torch_dtype=torch.float16,
            attn_implementation="sdpa",
        )
        model.config.use_cache = False

    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token
    tokenizer.padding_side = "right"
    return model, tokenizer


def format_record(record: dict[str, Any], tokenizer: Any, max_seq_length: int) -> dict[str, str]:
    messages = record.get("messages")
    if not isinstance(messages, list) or not messages:
        prompt, response = minch_data.extract_pair(record)
        prompt, response = minch_data.normalize_text(prompt), minch_data.normalize_text(response)
        if not prompt or not response:
            return {"text": ""}
        messages = minch_data.chat_record(prompt, response, minch_data.SYSTEM_PROMPT)["messages"]

    try:
        text = tokenizer.apply_chat_template(
            messages, tokenize=False, add_generation_prompt=False, enable_thinking=False
        )
    except TypeError:
        try:
            text = tokenizer.apply_chat_template(messages, tokenize=False, add_generation_prompt=False)
        except Exception:
            text = "\n".join(f"<|{m['role']}|>\n{m['content']}" for m in messages) + "\n"

    if tokenizer.eos_token and not text.endswith(tokenizer.eos_token):
        text += tokenizer.eos_token
    return {"text": text[: max_seq_length * 8]}


def build_training_data(args: argparse.Namespace, stack: dict[str, Any], tokenizer: Any) -> Any:
    if args.build_data:
        result = minch_data.build_dataset(args.seed_file, args.per_language)
        if not result.rows:
            raise SystemExit("No usable rows were collected; check network access to the HF Hub.")
        args.dataset = str(minch_data.write_jsonl(result.rows, DEFAULT_DATASET))
        print(f"Built multilingual dataset: {args.dataset}")

    if not args.dataset:
        raise SystemExit("Pass --dataset path/to/train.jsonl or --build-data to assemble it.")

    dataset_path = Path(args.dataset)
    if dataset_path.exists():
        dataset = stack["load_dataset"]("json", data_files=str(dataset_path), split="train")
    elif "/" in args.dataset:
        dataset = stack["load_dataset"](args.dataset, split=args.dataset_split)
    else:
        raise SystemExit(f"Training data not found at '{args.dataset}'.")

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
        return stack["SFTConfig"](max_length=args.max_seq_length, **common)
    except TypeError:  # trl < 0.17 calls the field max_seq_length
        return stack["SFTConfig"](max_seq_length=args.max_seq_length, **common)


def apply_lora(
    args: argparse.Namespace, stack: dict[str, Any], model: Any
) -> tuple[Any, list[str]]:
    """Attach the adapter; returns (peft_config or None, resolved target names)."""
    targets = resolve_target_modules(model, args.lora_target_modules, stack["torch"])
    print(f"LoRA target modules ({len(targets)}): {', '.join(targets)}")

    if args.backend == "unsloth":
        model = stack["FastLanguageModel"].get_peft_model(
            model,
            r=args.lora_r,
            lora_alpha=args.lora_alpha,
            lora_dropout=args.lora_dropout,
            target_modules=targets,
            bias="none",
            use_gradient_checkpointing="unsloth",
            random_state=args.seed,
        )
        return None, targets

    peft_config = stack["LoraConfig"](
        r=args.lora_r,
        lora_alpha=args.lora_alpha,
        lora_dropout=args.lora_dropout,
        bias="none",
        task_type="CAUSAL_LM",
        target_modules=targets,
    )
    return peft_config, targets


def build_trainer(
    args: argparse.Namespace,
    stack: dict[str, Any],
    model: Any,
    peft_config: Any,
    tokenizer: Any,
    train_data: Any,
) -> Any:
    trainer_kwargs: dict[str, Any] = dict(
        model=model,
        train_dataset=train_data,
        args=make_sft_config(args, stack),
    )
    if peft_config is not None:
        trainer_kwargs["peft_config"] = peft_config
    try:
        return stack["SFTTrainer"](processing_class=tokenizer, **trainer_kwargs)
    except TypeError:  # older trl signature
        return stack["SFTTrainer"](tokenizer=tokenizer, **trainer_kwargs)


def train(args: argparse.Namespace) -> dict[str, Any]:
    """Run the training stage and return what the eval/export stages need."""
    os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
    stack = require_stack(args.backend)
    torch = stack["torch"]

    describe_gpu(torch)
    stack["set_seed"](args.seed)
    torch.backends.cuda.matmul.allow_tf32 = False

    model, tokenizer = load_model_and_tokenizer(args, stack)
    train_data = build_training_data(args, stack, tokenizer)

    peft_config, targets = apply_lora(args, stack, model)
    trainer = build_trainer(args, stack, model, peft_config, tokenizer, train_data)

    trainable, total = trainer.model.get_nb_trainable_parameters()
    print(
        f"LoRA adapter: {trainable:,} trainable parameters "
        f"({100 * trainable / total:.2f}% of {total:,})"
    )

    trainer.train(resume_from_checkpoint=args.resume_from_checkpoint)
    return {
        "stack": stack,
        "trainer": trainer,
        "model": trainer.model,
        "tokenizer": tokenizer,
        "targets": targets,
        "train_rows": len(train_data),
        "base_model": resolve_model(args),
    }


def run_evaluation(args: argparse.Namespace, artifacts: dict[str, Any]) -> dict[str, Any]:
    print("\nPost-training evaluation (Amharic / Afaan Oromoo / Tigrinya)")
    report = minch_eval.evaluate(
        artifacts["model"],
        artifacts["tokenizer"],
        max_new_tokens=args.eval_max_new_tokens,
        torch=artifacts["stack"]["torch"],
    )
    report["base_model"] = artifacts["base_model"]
    report["train_rows"] = artifacts["train_rows"]
    minch_eval.print_summary(report)
    path = minch_eval.save_report(report, args.eval_report)
    print(f"Evaluation report: {path}")
    return report


def export_adapter(args: argparse.Namespace, artifacts: dict[str, Any]) -> Path:
    output_dir = Path(args.output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    artifacts["trainer"].save_model(str(output_dir))
    artifacts["tokenizer"].save_pretrained(str(output_dir))

    metadata = {
        "base_model": artifacts["base_model"],
        "method": "qlora-4bit-nf4",
        "backend": args.backend,
        "lora_r": args.lora_r,
        "lora_alpha": args.lora_alpha,
        "lora_dropout": args.lora_dropout,
        "target_modules": artifacts["targets"],
        "max_seq_length": args.max_seq_length,
        "epochs": args.epochs,
        "learning_rate": args.learning_rate,
        "effective_batch_size": args.batch_size * args.grad_accum,
        "train_rows": artifacts["train_rows"],
        "hub_repo_id": args.hub_repo_id if args.push_to_hub else None,
    }
    (output_dir / "minch_adapter_metadata.json").write_text(
        json.dumps(metadata, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    print(f"LoRA adapter saved to {output_dir}")
    return output_dir


def export_gguf(args: argparse.Namespace, artifacts: dict[str, Any]) -> Path | None:
    """Merge the adapter into fp16 weights on CPU, then run llama.cpp's converter."""
    import subprocess

    converter = Path(os.environ.get("LLAMA_CPP_DIR", "llama.cpp")) / "convert_hf_to_gguf.py"
    if not converter.exists():
        print(
            "Skipping GGUF export: no llama.cpp checkout found.\n"
            "  git clone https://github.com/ggerganov/llama.cpp && "
            "pip install -r llama.cpp/requirements.txt"
        )
        return None

    merged_dir = Path(args.output_dir) / "merged-fp16"
    print(f"Merging adapter into fp16 weights → {merged_dir}")
    print("  (an 8B merge needs ~16 GB of CPU RAM; a 16 GB T4 still holds the 4-bit copy)")
    merge_adapter_to_fp16(args, artifacts, merged_dir)

    out = Path(args.output_dir) / f"minch-1-{args.gguf_quant}.gguf"
    subprocess.run(
        [sys.executable, str(converter), str(merged_dir), "--outfile", str(out), "--outtype", "f16"],
        check=True,
    )
    print(f"GGUF written to {out}")
    return out


def merge_adapter_to_fp16(args: argparse.Namespace, artifacts: dict[str, Any], destination: Path) -> None:
    from peft import PeftModel

    stack = artifacts["stack"]
    model = artifacts["model"]
    if hasattr(model, "save_pretrained_merged"):  # Unsloth path
        model.save_pretrained_merged(str(destination), artifacts["tokenizer"], save_method="merged_16bit")
        return

    # bitsandbytes cannot merge in 4-bit, so reload the base in fp16 on the CPU.
    base = stack["AutoModelForCausalLM"].from_pretrained(
        artifacts["base_model"], torch_dtype=stack["torch"].float16, device_map="cpu"
    )
    merged = PeftModel.from_pretrained(base, str(Path(args.output_dir))).merge_and_unload()
    merged.save_pretrained(str(destination), safe_serialization=True)
    artifacts["tokenizer"].save_pretrained(str(destination))


def push_adapter(args: argparse.Namespace, artifacts: dict[str, Any]) -> None:
    token = os.environ.get("HF_TOKEN") or os.environ.get("HUGGINGFACE_TOKEN")
    if not token:
        raise SystemExit("--push-to-hub requires the HF_TOKEN environment variable.")
    print(f"Pushing adapter to https://huggingface.co/{args.hub_repo_id}")
    artifacts["model"].push_to_hub(args.hub_repo_id, private=args.hub_private, token=token)
    artifacts["tokenizer"].push_to_hub(args.hub_repo_id, private=args.hub_private, token=token)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    artifacts = train(args)

    if not args.skip_eval:
        report = run_evaluation(args, artifacts)
        if args.require_eval_pass and not report["all_passed"]:
            raise SystemExit(
                "Evaluation gate failed: some prompts still produce broken script. "
                f"Adapter not exported. Inspect {args.eval_report} before shipping."
            )

    output_dir = export_adapter(args, artifacts)
    if args.export_gguf:
        export_gguf(args, artifacts)
    if args.push_to_hub:
        push_adapter(args, artifacts)

    print(
        "\nServe it with llama.cpp or vLLM, e.g.:\n"
        f"  llama-server -m minch-1-{args.gguf_quant}.gguf --alias minch-1.0 --port 7860\n"
        f"  vllm serve {artifacts['base_model']} --enable-lora "
        f"--lora-modules minch-1={output_dir} --max-model-len 4096"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
