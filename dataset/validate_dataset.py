#!/usr/bin/env python3
"""Validate and clean Minch AI's multilingual evaluation benchmark.

Checks performed:
  1. The file is valid UTF-8 and the top-level JSON schema is well formed.
  2. Every entry matches the entry schema (required fields, enums, lengths).
  3. Ethiopic-script entries really contain Ge'ez characters, are free of
     replacement characters / control characters / mojibake, and are NFC.
  4. Duplicate entries (same language + normalised prompt) are removed.
  5. Coverage: all four languages and every category are represented.

Usage:
    python3 dataset/validate_dataset.py            # validate, then remove duplicates
    python3 dataset/validate_dataset.py --check    # validate only (CI mode, never writes)
    python3 dataset/validate_dataset.py --file other.json --min-entries 10

Exit codes: 0 = clean, 1 = validation failed, 2 = file could not be read/parsed.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import unicodedata
from collections import Counter
from pathlib import Path
from typing import Any

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DATASET = PROJECT_ROOT / "dataset" / "eval_benchmark.json"

LANGUAGE_NAMES = {
    "am": "Amharic (Ge'ez)",
    "om": "Afaan Oromoo (Qubee)",
    "ti": "Tigrinya",
    "en": "English",
}
EXPECTED_SCRIPT = {"am": "ethiopic", "ti": "ethiopic", "om": "latin", "en": "latin"}
ALLOWED_CATEGORIES = {
    "conversation",
    "knowledge",
    "translation",
    "culture",
    "math",
    "science",
    "coding",
}
ALLOWED_DIFFICULTIES = {"easy", "medium", "hard"}
REQUIRED_CATEGORIES = {"conversation", "knowledge", "translation", "math", "science", "coding"}

TOP_LEVEL_FIELDS = {"name": str, "version": str, "description": str, "entries": list}
ENTRY_FIELDS = {
    "id": str,
    "category": str,
    "language": str,
    "script": str,
    "difficulty": str,
    "prompt": str,
    "reference": str,
    "tags": list,
}

ID_PATTERN = re.compile(r"^[a-z]{2,4}-\d{3}$")
SEMVER_PATTERN = re.compile(r"^\d+\.\d+\.\d+$")
TAG_PATTERN = re.compile(r"^[a-z0-9][a-z0-9-]*$")

# Ethiopic, Ethiopic Supplement, Ethiopic Extended, Ethiopic Extended-A.
ETHIOPIC_RANGES = ((0x1200, 0x137F), (0x1380, 0x139F), (0x2D80, 0x2DDF), (0xAB00, 0xAB2F))
CONTROL_CHARS = {chr(cp) for cp in range(0x20) if chr(cp) not in "\n\t"}
CONTROL_CHARS |= {chr(cp) for cp in range(0x7F, 0xA0)}
MOJIBAKE_MARKERS = ("\u00c3", "\u00e2\u20ac", "\u00e1\u0160", "\u00e1\u2030", "\ufffd")


class DatasetError(Exception):
    """Raised when the file cannot be read or decoded."""


class Report:
    def __init__(self) -> None:
        self.errors: list[str] = []
        self.warnings: list[str] = []
        self.removed: list[dict[str, str]] = []

    def error(self, message: str) -> None:
        self.errors.append(message)

    def warn(self, message: str) -> None:
        self.warnings.append(message)

    @property
    def ok(self) -> bool:
        return not self.errors


def is_ethiopic(char: str) -> bool:
    return any(start <= ord(char) <= end for start, end in ETHIOPIC_RANGES)


def has_ethiopic(text: str) -> bool:
    return any(is_ethiopic(char) for char in text)


def duplicate_key(entry: dict[str, Any]) -> tuple[str, str]:
    text = unicodedata.normalize("NFC", str(entry.get("prompt", ""))).casefold()
    text = re.sub(r"[^\w\s]", "", text)
    text = re.sub(r"\s+", " ", text).strip()
    return str(entry.get("language", "")), text


def load_dataset(path: Path) -> tuple[dict[str, Any], bool]:
    """Return (data, had_bom). Raises DatasetError on undecodable/invalid input."""
    try:
        raw = path.read_bytes()
    except OSError as exc:
        raise DatasetError(f"Cannot read {path}: {exc}") from exc

    had_bom = raw.startswith(b"\xef\xbb\xbf")
    if had_bom:
        raw = raw[3:]

    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise DatasetError(f"{path} is not valid UTF-8: {exc}") from exc

    try:
        data = json.loads(text)
    except json.JSONDecodeError as exc:
        raise DatasetError(
            f"{path} is not valid JSON (line {exc.lineno}, column {exc.colno}): {exc.msg}"
        ) from exc

    if not isinstance(data, dict):
        raise DatasetError(f"{path} must contain a JSON object at the top level")
    return data, had_bom


def validate_top_level(data: dict[str, Any], report: Report) -> bool:
    for field, expected in TOP_LEVEL_FIELDS.items():
        value = data.get(field)
        if value is None:
            report.error(f"Missing top-level field '{field}'")
        elif not isinstance(value, expected):
            report.error(f"Top-level field '{field}' must be {expected.__name__}")
    version = data.get("version")
    if isinstance(version, str) and not SEMVER_PATTERN.match(version):
        report.error(f"Top-level 'version' must be semver, got '{version}'")
    return not report.errors


def validate_entry(index: int, entry: Any, seen_ids: set[str], report: Report) -> bool:
    label = f"entries[{index}]"
    if not isinstance(entry, dict):
        report.error(f"{label} must be an object")
        return False

    valid = True
    for field, expected in ENTRY_FIELDS.items():
        value = entry.get(field)
        if value is None:
            report.error(f"{label} is missing '{field}'")
            valid = False
        elif not isinstance(value, expected):
            report.error(f"{label}.{field} must be {expected.__name__}")
            valid = False

    if not valid:
        return False

    label = f"{label} ({entry['id']})"
    entry_id = entry["id"].strip()
    if not ID_PATTERN.match(entry_id):
        report.error(f"{label}: id must look like 'amh-001', got '{entry_id}'")
    if entry_id in seen_ids:
        report.error(f"{label}: duplicate id '{entry_id}'")
    seen_ids.add(entry_id)

    language = entry["language"]
    if language not in LANGUAGE_NAMES:
        report.error(f"{label}: unsupported language '{language}'")
    elif entry["script"] != EXPECTED_SCRIPT[language]:
        report.error(
            f"{label}: script for '{language}' must be '{EXPECTED_SCRIPT[language]}', "
            f"got '{entry['script']}'"
        )

    if entry["category"] not in ALLOWED_CATEGORIES:
        report.error(f"{label}: unsupported category '{entry['category']}'")
    if entry["difficulty"] not in ALLOWED_DIFFICULTIES:
        report.error(f"{label}: unsupported difficulty '{entry['difficulty']}'")

    prompt, reference = entry["prompt"].strip(), entry["reference"].strip()
    if len(prompt) < 10:
        report.error(f"{label}: prompt is shorter than 10 characters")
    if len(prompt) > 4000:
        report.error(f"{label}: prompt exceeds 4000 characters")
    if len(reference) < 20:
        report.error(f"{label}: reference answer is shorter than 20 characters")
    if len(reference) > 8000:
        report.error(f"{label}: reference answer exceeds 8000 characters")

    tags = entry["tags"]
    if not tags:
        report.error(f"{label}: tags must contain at least one entry")
    for tag in tags:
        if not isinstance(tag, str) or not TAG_PATTERN.match(tag):
            report.error(f"{label}: invalid tag {tag!r} (use lowercase-kebab-case)")

    validate_text_integrity(label, entry, report)
    return True


def validate_text_integrity(label: str, entry: dict[str, Any], report: Report) -> None:
    fields = ("prompt", "reference")
    for field in fields:
        text = entry[field]
        if text != text.strip():
            report.warn(f"{label}: '{field}' has leading/trailing whitespace")
        if unicodedata.normalize("NFC", text) != text:
            report.warn(f"{label}: '{field}' is not Unicode NFC normalised")
        if any(marker in text for marker in MOJIBAKE_MARKERS):
            report.error(f"{label}: '{field}' contains replacement/mojibake characters")
        bad_chars = sorted({char for char in text if char in CONTROL_CHARS})
        if bad_chars:
            report.error(f"{label}: '{field}' contains control characters {bad_chars!r}")

    if entry["script"] == "ethiopic":
        for field in fields:
            if not has_ethiopic(entry[field]):
                report.error(f"{label}: '{field}' is tagged Ethiopic but contains no Ge'ez characters")
        ethiopic_count = sum(1 for char in entry["prompt"] if is_ethiopic(char))
        latin_count = len(re.findall(r"[A-Za-z]", entry["prompt"]))
        if ethiopic_count < 5 and latin_count > 10:
            report.warn(f"{label}: prompt looks transliterated rather than Ge'ez script")
    else:
        for field in fields:
            if has_ethiopic(entry[field]):
                report.warn(f"{label}: '{field}' is tagged latin but contains Ethiopic characters")


def prune_duplicates(entries: list[dict[str, Any]], report: Report) -> list[dict[str, Any]]:
    kept: list[dict[str, Any]] = []
    by_key: dict[tuple[str, str], str] = {}
    for entry in entries:
        key = duplicate_key(entry)
        if key in by_key:
            report.removed.append({"removed": str(entry.get("id")), "kept": by_key[key]})
            continue
        by_key[key] = str(entry.get("id"))
        kept.append(entry)
    return kept


def check_coverage(entries: list[dict[str, Any]], min_entries: int, report: Report) -> None:
    if len(entries) < min_entries:
        report.error(f"Expected at least {min_entries} entries, found {len(entries)}")

    languages = Counter(entry["language"] for entry in entries)
    for code, name in LANGUAGE_NAMES.items():
        if languages[code] == 0:
            report.error(f"Coverage: no {name} entries")

    categories = Counter(entry["category"] for entry in entries)
    for category in sorted(REQUIRED_CATEGORIES):
        if categories[category] == 0:
            report.error(f"Coverage: no '{category}' entries")


def write_dataset(path: Path, data: dict[str, Any]) -> None:
    payload = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
    path.write_text(payload, encoding="utf-8")


def print_summary(path: Path, entries: list[dict[str, Any]], report: Report) -> None:
    languages = Counter(entry["language"] for entry in entries)
    categories = Counter(entry["category"] for entry in entries)
    difficulties = Counter(entry["difficulty"] for entry in entries)

    print(f"\nDataset: {path}")
    print(f"Entries : {len(entries)}")
    print("Languages : " + ", ".join(f"{code}={languages[code]}" for code in LANGUAGE_NAMES))
    print("Categories: " + ", ".join(f"{name}={count}" for name, count in sorted(categories.items())))
    print("Difficulty: " + ", ".join(f"{name}={count}" for name, count in sorted(difficulties.items())))

    for item in report.removed:
        print(f"  removed duplicate {item['removed']} (kept {item['kept']})")
    for warning in report.warnings:
        print(f"  warning: {warning}")
    for error in report.errors:
        print(f"  error: {error}", file=sys.stderr)


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--file", type=Path, default=DEFAULT_DATASET, help="dataset JSON path")
    parser.add_argument(
        "--check",
        action="store_true",
        help="validate only; fail instead of rewriting the file when duplicates are found",
    )
    parser.add_argument("--min-entries", type=int, default=25, help="minimum required entry count")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv or sys.argv[1:])
    path: Path = args.file

    try:
        data, had_bom = load_dataset(path)
    except DatasetError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2

    report = Report()
    if had_bom:
        report.warn("file starts with a UTF-8 BOM; it will be removed on rewrite")

    if not validate_top_level(data, report):
        print_summary(path, [], report)
        return 1

    raw_entries = data["entries"]
    seen_ids: set[str] = set()
    schema_ok = all(
        validate_entry(index, entry, seen_ids, report) for index, entry in enumerate(raw_entries)
    )

    entries: list[dict[str, Any]] = []
    if schema_ok:
        entries = prune_duplicates(raw_entries, report)
        check_coverage(entries, args.min_entries, report)
    else:
        entries = [entry for entry in raw_entries if isinstance(entry, dict)]

    print_summary(path, entries, report)

    if not report.ok:
        print("\nValidation failed.", file=sys.stderr)
        return 1

    if report.removed or had_bom:
        if args.check:
            print("\nDuplicates/BOM found and --check is set; file left unchanged.", file=sys.stderr)
            return 1
        data["entries"] = entries
        data["version"] = data.get("version", "1.0.0")
        write_dataset(path, data)
        print(f"\nRewrote {path} with {len(entries)} unique entries.")

    print("\nValidation passed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
