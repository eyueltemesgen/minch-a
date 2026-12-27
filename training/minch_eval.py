#!/usr/bin/env python3
"""Post-training evaluation for Minch 1.0 on Amharic, Afaan Oromoo and Tigrinya.

Nine held-out prompts (three per language) are generated with the freshly
trained adapter and scored for script integrity — Ge'ez coverage, CJK
contamination, mojibake and Latin leakage. The report is the gate before
exporting GGUF/adapter weights: a checkpoint that cannot keep Ge'ez script
clean is not shippable.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from minch_data import SCRIPT_FOR_LANGUAGE, script_counts, SYSTEM_PROMPT

EVAL_PROMPTS: dict[str, list[str]] = {
    "am": [
        "ሰላም! አንተ ማን ነህ? ስለ ራስህ በአጭሩ አስተዋውቀኝ።",
        "የኢትዮጵያ ዋና ከተማ ስም ማን ነው? በአንድ ዓረፍተ ነገር መልስ።",
        "ቡና እንዴት እንደሚፈላ በአማርኛ በአጭሩ አስረዳኝ።",
    ],
    "om": [
        "Akkam! Ati eenyu? Gabaabinaan of beeksisi.",
        "Magaalaan guddoon Itoophiyaa maali? Himaa tokkoon deebisi.",
        "Buna akkamitti akka hojjetamu gabaabinaan Afaan Oromootiin ibsi.",
    ],
    "ti": [
        "ሰላም! መን ኢኻ? ብዛዕባ ርእስኻ ብሓጺሩ ኣብራህለይ።",
        "ርእሰ ከተማ ኢትዮጵያ መን እዩ? ብሓደ ሓረግ መልስ።",
        "ቡን ከመይ ከም ዝፍሕስ ብትግርኛ ብሓጺሩ ኣብራህለይ።",
    ],
}

MIN_SCRIPT_RATIO = 0.55


def build_prompt(tokenizer: Any, user: str) -> str:
    messages = [
        {"role": "system", "content": SYSTEM_PROMPT},
        {"role": "user", "content": user},
    ]
    try:
        return tokenizer.apply_chat_template(
            messages, tokenize=False, add_generation_prompt=True, enable_thinking=False
        )
    except TypeError:
        pass
    try:
        return tokenizer.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
    except Exception:
        return f"{SYSTEM_PROMPT}\n\n{user}\n"


def generate(model: Any, tokenizer: Any, prompt: str, max_new_tokens: int = 160, torch: Any = None) -> str:
    if torch is None:
        import torch  # noqa: PLC0415 - heavy import kept local
    device = getattr(model, "device", None) or next(model.parameters()).device
    inputs = tokenizer(build_prompt(tokenizer, prompt), return_tensors="pt").to(device)
    with torch.inference_mode():
        output = model.generate(
            **inputs,
            max_new_tokens=max_new_tokens,
            do_sample=True,
            temperature=0.3,
            top_p=0.9,
            repetition_penalty=1.05,
            pad_token_id=tokenizer.pad_token_id or tokenizer.eos_token_id,
        )
    return tokenizer.decode(output[0][inputs["input_ids"].shape[-1] :], skip_special_tokens=True).strip()


def score_answer(answer: str, language: str) -> dict[str, Any]:
    counts = script_counts(answer)
    letters = sum(counts.values())
    expected = SCRIPT_FOR_LANGUAGE[language]
    ratio = counts[expected] / letters if letters else 0.0
    problems: list[str] = []
    if not answer:
        problems.append("empty generation")
    if "\ufffd" in answer:
        problems.append("replacement character")
    if counts["cjk"]:
        problems.append("CJK contamination")
    if language in ("am", "ti") and counts["latin"] > counts["geez"]:
        problems.append("Latin script dominates Ge'ez answer")
    if letters and ratio < MIN_SCRIPT_RATIO:
        problems.append(f"{expected} ratio {ratio:.0%} < {MIN_SCRIPT_RATIO:.0%}")
    return {
        "script_ratio": round(ratio, 3),
        "geez_chars": counts["geez"],
        "latin_chars": counts["latin"],
        "cjk_chars": counts["cjk"],
        "problems": problems,
        "ok": not problems,
    }


def evaluate(model: Any, tokenizer: Any, max_new_tokens: int = 160, torch: Any = None) -> dict[str, Any]:
    results: list[dict[str, Any]] = []
    for language, prompts in EVAL_PROMPTS.items():
        for index, prompt in enumerate(prompts, start=1):
            try:
                answer = generate(model, tokenizer, prompt, max_new_tokens, torch)
                scored = score_answer(answer, language)
            except Exception as exc:  # a crashed generation is a failed prompt
                answer, scored = "", {"ok": False, "problems": [f"{type(exc).__name__}: {exc}"]}
            results.append(
                {
                    "language": language,
                    "prompt_index": index,
                    "prompt": prompt,
                    "answer": answer,
                    **scored,
                }
            )
            flag = "PASS" if scored["ok"] else "FAIL"
            print(f"[{flag}] {language}#{index}: {answer[:110]!r}")
            if scored["problems"]:
                print(f"        {'; '.join(scored['problems'])}")

    summary: dict[str, Any] = {}
    for language in EVAL_PROMPTS:
        rows = [r for r in results if r["language"] == language]
        summary[language] = {
            "passed": sum(1 for r in rows if r["ok"]),
            "total": len(rows),
            "mean_script_ratio": round(
                sum(r.get("script_ratio", 0.0) for r in rows) / max(len(rows), 1), 3
            ),
        }
    passed = sum(1 for r in results if r["ok"])
    return {
        "summary": summary,
        "passed": passed,
        "total": len(results),
        "all_passed": passed == len(results),
        "results": results,
    }


def print_summary(report: dict[str, Any]) -> None:
    print("\nEvaluation summary")
    for language, stats in report["summary"].items():
        print(
            f"  {language}: {stats['passed']}/{stats['total']} clean "
            f"(mean script ratio {stats['mean_script_ratio']:.0%})"
        )
    print(f"  overall: {report['passed']}/{report['total']}")


def save_report(report: dict[str, Any], destination: str | Path) -> Path:
    path = Path(destination)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return path
