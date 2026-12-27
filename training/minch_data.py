#!/usr/bin/env python3
"""Multilingual training data for Minch 1.0 (Amharic, Afaan Oromoo, Tigrinya, English).

The curated seed file is merged with open African/multilingual corpora, every
record is UTF-8 + NFC normalised, and rows whose script does not match the
target language are dropped. Output is a language-balanced JSONL of
``{"messages": [...]}`` rows ready for ``finetune_minch_qlora.py``.

Why the script guard matters: a single corrupted row (replacement characters,
CJK glyphs spliced into Ge'ez text) teaches the model to emit broken tokens,
which is exactly the failure mode this pipeline exists to fix.

Probe the sources without training:

    python training/minch_data.py --probe
"""

from __future__ import annotations

import argparse
import hashlib
import json
import random
import re
import sys
import unicodedata
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterable, Iterator, Sequence

LANGUAGES = ("am", "om", "ti", "en")
SCRIPT_FOR_LANGUAGE = {"am": "geez", "om": "latin", "ti": "geez", "en": "latin"}

LANGUAGE_NAMES = {
    "am": "Amharic",
    "om": "Afaan Oromoo",
    "ti": "Tigrinya",
    "en": "English",
}

SEED_FILE = "knowledge/training-seed.jsonl"

ETHIOPIC_BLOCKS = (
    (0x1200, 0x139F),  # Ethiopic
    (0x2D80, 0x2DDF),  # Ethiopic Extended
    (0xAB00, 0xAB2F),  # Ethiopic Extended-A
    (0x1E7E0, 0x1E7FF),  # Ethiopic Extended-B
)

CJK_RE = re.compile(r"[\u3000-\u303f\u3040-\u30ff\u4e00-\u9fff\uf900-\ufaff\uff01-\uff60]")
INVISIBLE_CHARS = dict.fromkeys(map(ord, "\u200b\u200c\u200d\u2060\ufeff\u00ad"), None)
CONTROL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
HTML_TAG_RE = re.compile(r"<[^>]+>")
HORIZONTAL_WS_RE = re.compile(r"[ \t\r\f\v\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+")
NEWLINE_RE = re.compile(r" *\n[\n ]*")
REPLACEMENT = "\ufffd"
WIKIPEDIA_MAIN_PAGES = {
    "main page",
    "fuula dura",
    "መበገሲ ገጽ",
    "ዋና ገጽ",
    "wikipedia",
}
LATIN_RUN_RE = re.compile(r"[A-Za-z]{2,}")

# Natural, language-native prompt used to turn encyclopaedic prose into a
# supervised pair. Keeps the assistant turn native instead of machine-translated.
EXPLAIN_TEMPLATE = {
    "am": "ስለ «{title}» በአማርኛ በአጭሩ አስረዳ።",
    "ti": "ብዛዕባ «{title}» ብትግርኛ ብሓጺሩ ኣብራህ።",
    "om": "Waa'ee \"{title}\" Afaan Oromootiin gabaabinaan ibsi.",
    "en": "Explain \"{title}\" in English.",
}

TRANSLATE_TEMPLATE = {
    "to_am": "Translate this English text into Amharic: {text}",
    "to_en": "Translate this Amharic text into English: {text}",
}

SYSTEM_PROMPT = (
    "You are Minch AI (ምንጭ AI), Ethiopia's open multilingual assistant. "
    "Answer helpfully and accurately in the language of the user (Amharic, "
    "Afaan Oromoo, Tigrinya or English). Prefer clear, concrete explanations "
    "and show your working for maths and science."
)


# --------------------------------------------------------------------------- #
# Text hygiene
# --------------------------------------------------------------------------- #
def normalize_text(text: Any) -> str:
    """NFC-normalise, strip control/invisible characters, tidy whitespace.

    Newlines are preserved as single breaks so assistant answers keep their
    list and code formatting instead of collapsing into one line.
    """
    if not isinstance(text, str):
        return ""
    text = unicodedata.normalize("NFC", text)
    text = text.translate(INVISIBLE_CHARS)
    text = CONTROL_RE.sub("", text)
    text = HORIZONTAL_WS_RE.sub(" ", text)
    text = NEWLINE_RE.sub("\n", text)
    return text.strip()


def clean_wikipedia_text(raw: str) -> str:
    """Wikipedia dumps carry wiki markup and HTML; keep the readable prose."""
    text = HTML_TAG_RE.sub(" ", raw or "")
    text = re.sub(r"\{\{[^{}]*\}\}", " ", text)
    text = re.sub(r"\[\[(?:[^|\]]*\|)?([^\]]*)\]\]", r"\1", text)
    text = re.sub(r"''+", "", text)
    text = re.sub(r"^=+\s*(.*?)\s*=+$", r"\1", text, flags=re.MULTILINE)
    return normalize_text(text)


def script_counts(text: str) -> dict[str, int]:
    counts = {"geez": 0, "latin": 0, "cjk": 0, "other_letters": 0}
    for char in text:
        code = ord(char)
        if any(start <= code <= end for start, end in ETHIOPIC_BLOCKS):
            counts["geez"] += 1
        elif char.isascii() and char.isalpha():
            counts["latin"] += 1
        elif CJK_RE.match(char):
            counts["cjk"] += 1
        elif char.isalpha():
            counts["other_letters"] += 1
    return counts


def script_ratio(text: str, script: str) -> float:
    counts = script_counts(text)
    total = sum(counts.values())
    return counts[script] / total if total else 0.0


def is_utf8_safe(text: str) -> bool:
    try:
        text.encode("utf-8")
    except UnicodeEncodeError:
        return False
    return True


def language_problem(text: str, language: str, min_ratio: float = 0.5) -> str | None:
    """Return a human-readable reason to reject ``text``, or ``None`` if usable."""
    if not text:
        return "empty"
    if REPLACEMENT in text:
        return "replacement character (mojibake)"
    if not is_utf8_safe(text):
        return "not encodable as UTF-8"
    counts = script_counts(text)
    if counts["cjk"]:
        return "CJK glyphs spliced into the text"
    expected = SCRIPT_FOR_LANGUAGE[language]
    if script_ratio(text, expected) < min_ratio:
        return f"{expected} script below {min_ratio:.0%} of letters"
    if expected == "latin" and counts["geez"]:
        return "Ge'ez glyphs in a Latin-script language"
    return None


# --------------------------------------------------------------------------- #
# Records
# --------------------------------------------------------------------------- #
def chat_record(user: str, assistant: str, system: str | None = None) -> dict[str, Any]:
    messages = []
    if system:
        messages.append({"role": "system", "content": system})
    messages.append({"role": "user", "content": user})
    messages.append({"role": "assistant", "content": assistant})
    return {"messages": messages}


def record_key(record: dict[str, Any]) -> str:
    payload = json.dumps(record["messages"], ensure_ascii=False, sort_keys=True)
    return hashlib.sha1(payload.encode("utf-8")).hexdigest()


def extract_pair(record: dict[str, Any]) -> tuple[str, str]:
    """Normalise either schema to (user, assistant)."""
    messages = record.get("messages")
    if isinstance(messages, list):
        user = next((m.get("content", "") for m in messages if m.get("role") == "user"), "")
        assistant = next(
            (m.get("content", "") for m in messages if m.get("role") == "assistant"), ""
        )
        return str(user), str(assistant)
    return str(record.get("prompt", "")), str(record.get("response") or "")


def sanitize_record(record: dict[str, Any], language: str) -> dict[str, Any] | None:
    user, assistant = extract_pair(record)
    user = normalize_text(user)
    assistant = normalize_text(assistant)
    if language_problem(user, language, min_ratio=0.3):
        # A short English instruction wrapped around Ge'ez content is fine;
        # only the assistant turn must be genuinely in the target language.
        if language_problem(assistant, language) is not None:
            return None
    if language_problem(assistant, language) is not None:
        return None
    if len(assistant) < 2:
        return None
    return chat_record(user, assistant, SYSTEM_PROMPT)


# --------------------------------------------------------------------------- #
# Source loaders
# --------------------------------------------------------------------------- #
def _stream(dataset_id: str, config: str | None, split: str) -> Iterable[dict[str, Any]]:
    from datasets import load_dataset

    if config:
        return load_dataset(dataset_id, name=config, split=split, streaming=True)
    return load_dataset(dataset_id, split=split, streaming=True)


def iter_seed(path: str | Path, limit: int | None = None) -> Iterator[tuple[str, dict[str, Any]]]:
    """Curated seed rows; the language tag comes from the row or is inferred."""
    source = Path(path)
    if not source.exists():
        return
    with source.open("r", encoding="utf-8") as handle:
        for index, line in enumerate(handle):
            if limit is not None and index >= limit:
                return
            line = line.strip()
            if not line:
                continue
            try:
                row = json.loads(line)
            except json.JSONDecodeError:
                print(f"  ! {source}:{index + 1} is not valid JSON, skipped")
                continue
            language = row.get("language") or detect_language(extract_pair(row)[1])
            if language not in LANGUAGES:
                continue
            yield language, row


def detect_language(text: str) -> str:
    """Cheap heuristic used only for unlabelled seed rows."""
    counts = script_counts(text)
    if counts["geez"] and counts["geez"] >= counts["latin"] * 2:
        # Amharic and Tigrinya share the script; Amharic is the sane default.
        return "am"
    return "en"


def iter_wikipedia(language: str, limit: int) -> Iterator[tuple[str, dict[str, Any]]]:
    rows = _stream("wikimedia/wikipedia", f"20231101.{language}", "train")
    produced = 0
    for row in rows:
        if produced >= limit:
            return
        body = clean_wikipedia_text(row.get("text", ""))
        title = normalize_text(row.get("title", ""))
        if len(body) < 120 or language_problem(title, language, 0.2):
            continue
        if title.lower() in WIKIPEDIA_MAIN_PAGES or body[:24].lower().startswith("intro"):
            continue
        paragraph = body[:800]
        if len(paragraph) < 120:
            continue
        produced += 1
        prompt = EXPLAIN_TEMPLATE[language].format(title=title or body[:40])
        yield language, chat_record(prompt, paragraph, SYSTEM_PROMPT)


def iter_opus_am_en(limit: int) -> Iterator[tuple[str, dict[str, Any]]]:
    """Amharic↔English parallel text from OPUS-100, both directions."""
    rows = _stream("Helsinki-NLP/opus-100", "am-en", "train")
    produced = 0
    for row in rows:
        if produced >= limit:
            return
        translation = row.get("translation") or {}
        amharic = normalize_text(translation.get("am", ""))
        english = normalize_text(translation.get("en", ""))
        if len(amharic) < 20 or len(english) < 20:
            continue
        if language_problem(amharic, "am") is not None:
            continue
        if LATIN_RUN_RE.search(amharic):
            # "አዲስ ዶሴ ፍጠርNew" — half-translated strings teach broken output.
            continue
        if CJK_RE.search(english):
            continue
        produced += 1
        yield "am", chat_record(
            TRANSLATE_TEMPLATE["to_am"].format(text=english), amharic, SYSTEM_PROMPT
        )
        yield "en", chat_record(
            TRANSLATE_TEMPLATE["to_en"].format(text=amharic), english, SYSTEM_PROMPT
        )


def iter_dolly(limit: int) -> Iterator[tuple[str, dict[str, Any]]]:
    rows = _stream("databricks/databricks-dolly-15k", None, "train")
    produced = 0
    for row in rows:
        if produced >= limit:
            return
        instruction = normalize_text(row.get("instruction", ""))
        context = normalize_text(row.get("context", ""))
        response = normalize_text(row.get("response", ""))
        if not instruction or not response or len(response) < 5:
            continue
        if language_problem(response, "en", 0.6) is not None:
            continue
        prompt = f"{instruction}\n\n{context}" if context else instruction
        produced += 1
        yield "en", chat_record(prompt[:1200], response[:1200], SYSTEM_PROMPT)


@dataclass
class BuildResult:
    rows: list[dict[str, Any]] = field(default_factory=list)
    per_language: dict[str, int] = field(default_factory=dict)
    dropped: dict[str, int] = field(default_factory=dict)
    sources: dict[str, int] = field(default_factory=dict)


def _source_specs(seed_path: Path, per_language: int, enabled: dict[str, bool]) -> list[tuple[str, str, Iterator]]:
    """(label, language, iterator) triples in collection order."""
    specs: list[tuple[str, str, Iterator]] = []

    if enabled["seed"] and seed_path.exists():
        grouped: dict[str, list[dict[str, Any]]] = {lang: [] for lang in LANGUAGES}
        for language, row in iter_seed(seed_path):
            grouped[language].append(row)
        for language, rows in grouped.items():
            if rows:
                specs.append(("seed", language, iter(rows)))

    # OPUS gives Amharic real parallel text in both directions; Oromo and
    # Tigrinya lean on native Wikipedia prose.
    if enabled["opus"]:
        specs.append(("opus-100/am-en", "am", iter_opus_am_en(per_language)))
    for language in ("am", "ti", "om"):
        if enabled["wikipedia"]:
            specs.append((f"wikipedia/{language}", language, iter_wikipedia(language, per_language)))
    if enabled["dolly"]:
        specs.append(("dolly-15k/en", "en", iter_dolly(per_language)))
    return specs


def build_dataset(
    seed_path: str | Path = SEED_FILE,
    per_language: int = 1500,
    enabled: dict[str, bool] | None = None,
    shuffle_seed: int = 42,
    verbose: bool = True,
) -> BuildResult:
    """Collect, sanitise, de-duplicate and balance rows for each language.

    Each language's quota is split across its sources so Amharic, for example,
    ends up with both translation pairs and native prose rather than whichever
    source happens to be listed first.
    """
    flags = {"seed": True, "wikipedia": True, "opus": True, "dolly": True}
    flags.update(enabled or {})
    seed = Path(seed_path)
    if flags["seed"] and not seed.exists() and verbose:
        print(f"warning: {seed} not found — training on open datasets only.")

    plans = _source_specs(seed, per_language, flags)
    sources_per_language: dict[str, int] = {}
    for _label, language, _iterator in plans:
        sources_per_language[language] = sources_per_language.get(language, 0) + 1

    collected: dict[str, list[dict[str, Any]]] = {lang: [] for lang in LANGUAGES}
    seen: set[str] = set()
    result = BuildResult()

    for label, language, iterator in plans:
        budget = max(1, -(-per_language // sources_per_language.get(language, 1)))
        kept = 0
        try:
            for row_language, record in iterator:
                if row_language != language or kept >= budget:
                    if kept >= budget:
                        break
                    continue
                clean = sanitize_record(record, language)
                if clean is None:
                    result.dropped[label] = result.dropped.get(label, 0) + 1
                    continue
                key = record_key(clean)
                if key in seen:
                    continue
                seen.add(key)
                collected[language].append(clean | {"language": language, "source": label})
                kept += 1
        except Exception as exc:  # network/API failure must not kill the run
            print(f"warning: source {label} failed ({type(exc).__name__}: {exc})")
        result.sources[label] = kept
        if verbose:
            print(f"  {label:22s} kept {kept:5d} rows")

    rng = random.Random(shuffle_seed)
    for language, rows in collected.items():
        rng.shuffle(rows)
        result.rows.extend(rows[:per_language])

    result.rows = balance(result.rows, per_language)
    result.per_language = {lang: sum(1 for r in result.rows if r["language"] == lang) for lang in LANGUAGES}
    if verbose:
        print(f"Balanced rows per language: {result.per_language}")
        print(f"Total rows: {len(result.rows)}")
    return result


def balance(rows: Sequence[dict[str, Any]], per_language: int) -> list[dict[str, Any]]:
    """Interleave languages so every gradient batch sees each script."""
    buckets: dict[str, list[dict[str, Any]]] = {lang: [] for lang in LANGUAGES}
    for row in rows:
        buckets[row["language"]].append(row)
    cap = min(per_language, max((len(b) for b in buckets.values()), default=0))
    for language, bucket in buckets.items():
        buckets[language] = bucket[:cap]
    ordered: list[dict[str, Any]] = []
    for index in range(cap):
        for language in LANGUAGES:
            if index < len(buckets[language]):
                ordered.append(buckets[language][index])
    return ordered


def write_jsonl(rows: Sequence[dict[str, Any]], destination: str | Path) -> Path:
    path = Path(destination)
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8", newline="\n") as handle:
        for row in rows:
            handle.write(json.dumps(row, ensure_ascii=False) + "\n")
    return path


def probe(seed_path: str | Path = SEED_FILE, per_source: int = 3) -> None:
    """Fetch a couple of rows from every source so failures surface early."""
    flags = {"seed": True, "wikipedia": True, "opus": True, "dolly": True}
    for label, language, iterator in _source_specs(Path(seed_path), per_source * 8, flags):
        print(f"\n--- {label} ({LANGUAGE_NAMES[language]}) ---")
        shown = 0
        try:
            for row_language, record in iterator:
                if row_language != language:
                    continue
                user, assistant = extract_pair(record)
                problem = language_problem(assistant, language)
                status = "OK" if problem is None else f"REJECT ({problem})"
                print(f"  [{status}] user={normalize_text(user)[:70]!r}")
                print(f"             assistant={normalize_text(assistant)[:90]!r}")
                shown += 1
                if shown >= per_source:
                    break
        except Exception as exc:
            print(f"  FAILED: {type(exc).__name__}: {exc}")
        if shown == 0:
            print("  (no rows)")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Build Minch 1.0 multilingual SFT data")
    parser.add_argument("--seed-file", default=SEED_FILE)
    parser.add_argument("--out", default="dataset/train_minch_multilingual.jsonl")
    parser.add_argument("--per-language", type=int, default=1500)
    parser.add_argument("--probe", action="store_true", help="print a few rows per source and exit")
    parser.add_argument("--no-wikipedia", action="store_true")
    parser.add_argument("--no-opus", action="store_true")
    parser.add_argument("--no-dolly", action="store_true")
    args = parser.parse_args(argv)

    if args.probe:
        probe(args.seed_file)
        return 0

    enabled = {
        "wikipedia": not args.no_wikipedia,
        "opus": not args.no_opus,
        "dolly": not args.no_dolly,
    }
    result = build_dataset(args.seed_file, args.per_language, enabled)
    if not result.rows:
        print("error: no usable rows were produced", file=sys.stderr)
        return 1
    path = write_jsonl(result.rows, args.out)
    print(f"Wrote {len(result.rows)} rows to {path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
