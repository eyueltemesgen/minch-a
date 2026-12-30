#!/usr/bin/env python3
"""Build the 5,000-row QLoRA dataset for Minch AI.

Three layers, all offline:

* curated facts (``minch_dataset_data.FACTS``) written in all four languages,
  so ``om`` and ``ti`` are not starved by a thin Wikipedia shard;
* curated advice and small-talk rows for the everyday/business registers that
  an encyclopedia cannot teach;
* Horn-of-Africa entries from ``knowledge/`` compressed to two sentences.

Every row is filtered for foreign drift: CJK text is rejected outright, and
corpus entries must mention Ethiopia, Eritrea, Djibouti, Somalia or a named
Ethiopian region.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from minch_dataset_data import ADVICE, DIALOGUES, FACTS, QFORMS, SYSTEM  # noqa: E402

LANGS = ("am", "om", "ti", "en")
PER_LANGUAGE = 1250
DOMAINS = ("everyday", "coffee_culture", "business", "agriculture", "education")
DOMAIN_SHARE = {
    "everyday": 0.24,
    "coffee_culture": 0.24,
    "business": 0.20,
    "agriculture": 0.16,
    "education": 0.16,
}

# How many question phrasings each fact gets. Tigrinya and Oromo lean on this
# because their shards hold 63 and 346 usable entries respectively.
FORMS_PER_FACT = {"am": 4, "en": 4, "om": 6, "ti": 10}

CJK = re.compile(r"[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uff65-\uff9f]")
URL = re.compile(r"https?://\S+")
REFERENCE = re.compile(r"\breference\s*\d+.*$", re.IGNORECASE | re.MULTILINE)
WAYBACK = re.compile(r"\bArchived\b[^\n]*Wayback Machine[^\n]*", re.IGNORECASE)
GEEZ = re.compile(r"[\u1200-\u137F]")
LATIN = re.compile(r"[A-Za-z]")

HORN = (
    "ethiopia", "eritrea", "djibouti", "somalia", "somali", "oromia", "oromoo",
    "tigray", "amhara", "afar", "addis ababa", "harar", "gondar", "gonder",
    "mekelle", "asmara", "massawa", "shewa", "wollo", "ethiopian", "eritrean",
    "oromo", "habesha", "ኢትዮጵያ", "ኤርትራ", "ጅቡቲ", "ሶማሊያ", "ኦሮሚያ", "ኦሮሞ", "ትግራይ",
    "አማራ", "አፋር", "አዲስ አበባ", "ሐረር", "ሀረር", "ጎንደር", "መቐለ", "ኣስመራ", "ሸዋ", "ወሎ",
)

DOMAIN_KEYS = {
    "coffee_culture": (
        "coffee", "ቡና", "buna", "ቡን", "ceremony", "ሥነ ሥርዓት", "culture", "ባህል",
        "aadaa", "holiday", "በዓል", "ayyaana", "festival", "መስቀል", "ጥምቀት", "እንጀራ",
        "injera", "music", "ሙዚቃ", "dance", "ሽብሸባ", "history", "ታሪክ", "seenaa",
    ),
    "agriculture": (
        "agriculture", "farming", "crop", "teff", "ጤፍ", "maize", "በቆሎ", "sorghum",
        "ማሽላ", "wheat", "ስንዴ", "livestock", "እንስሳ", "qonna", "irrigation", "መስኖ",
        "harvest", "መኸር", "fertilizer", "ማዳበሪያ", "soil", "አፈር",
    ),
    "education": (
        "school", "ትምህርት", "university", "ዩኒቨርሲቲ", "student", "ተማሪ", "exam",
        "ፈተና", "teacher", "መምህር", "curriculum", "ትምህርቲ", "barnoota", "barataa",
    ),
    "business": (
        "market", "ገበያ", "gabaa", "trade", "ንግድ", "daldala", "business", "bank",
        "ባንክ", "baankii", "price", "ዋጋ", "tax", "ታክስ", "shop", "ሱቅ", "suuqii",
        "export", "ኤክስፖርት", "e-commerce", "telecom", "ቴሌኮም",
    ),
}


def clean(text: str) -> str:
    text = URL.sub(" ", text)
    text = REFERENCE.sub(" ", text)
    text = WAYBACK.sub(" ", text)
    text = re.sub(r"\[\s*\d+\s*\]", " ", text)
    text = re.sub(r"\s+", " ", text)
    return text.strip(" ,;:፣።-")


def compress(text: str, limit: int = 320) -> str:
    """First two sentences, capped: an answer, not an article."""
    text = clean(text)
    if len(text) <= limit:
        return text
    sentences = re.split(r"(?<=[።.!?])\s+", text)
    out = ""
    for sentence in sentences:
        if len(out) + len(sentence) + 1 > limit:
            break
        out = f"{out} {sentence}".strip()
    if out:
        return out
    cut = text[:limit]
    return cut[: cut.rfind(" ")].rstrip() + "…"


def script_ok(language: str, text: str) -> bool:
    if CJK.search(text):
        return False
    if language in ("am", "ti"):
        # Ge'ez must dominate; Latin names inside the sentence are normal.
        geez = len(GEEZ.findall(text))
        latin = len(LATIN.findall(text))
        return geez > 20 and latin <= geez
    latin = len(LATIN.findall(text))
    geez = len(GEEZ.findall(text))
    return latin > 20 and geez <= 4


def domain_of(text: str) -> str:
    low = text.lower()
    for name, keys in DOMAIN_KEYS.items():
        if any(key in low for key in keys):
            return name
    return "everyday"


def row(language: str, user: str, assistant: str, domain: str, source: str, key: str) -> dict:
    return {
        "messages": [
            {"role": "system", "content": SYSTEM[language]},
            {"role": "user", "content": user},
            {"role": "assistant", "content": assistant},
        ],
        "metadata": {"language": language, "source": source, "domain": domain, "id": key},
    }


def fact_rows() -> list[dict]:
    rows: list[dict] = []
    for fact in FACTS:
        for language in LANGS:
            payload = fact[language]
            forms = QFORMS[language][fact["domain"]]
            for index, template in enumerate(forms[: FORMS_PER_FACT[language]]):
                rows.append(
                    row(
                        language,
                        template.format(t=payload["topic"]),
                        payload["answer"],
                        fact["domain"],
                        "curated-fact",
                        f"{fact['id']}#{language}#{index}",
                    )
                )
    return rows


def scripted_rows() -> list[dict]:
    rows: list[dict] = []
    for item in DIALOGUES:
        for language in LANGS:
            rows.append(
                row(
                    language,
                    item[language]["q"],
                    item[language]["a"],
                    item.get("domain", "everyday"),
                    "curated-dialogue",
                    f"{item['id']}#{language}",
                )
            )
    for item in ADVICE:
        for language in LANGS:
            for index, template in enumerate(QFORMS[language][item["domain"]][:2]):
                rows.append(
                    row(
                        language,
                        template.format(t=item[language]["topic"]),
                        item[language]["answer"],
                        item["domain"],
                        "curated-advice",
                        f"{item['id']}#{language}#{index}",
                    )
                )
    return rows


def corpus_rows(knowledge_dir: Path) -> list[dict]:
    rows: list[dict] = []
    for path in sorted(knowledge_dir.rglob("*.jsonl")):
        for line in path.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            try:
                entry = json.loads(line)
            except json.JSONDecodeError:
                continue
            language = entry.get("language")
            if language not in LANGS:
                continue
            title = str(entry.get("title") or "").strip()
            body = str(entry.get("content") or "").strip()
            if not title or len(body) < 160:
                continue
            haystack = f"{title} {body}".lower()
            if not any(key in haystack for key in HORN):
                continue
            answer = compress(body)
            if len(answer) < 80 or not script_ok(language, answer):
                continue
            domain = domain_of(f"{title} {body[:400]}")
            for index, template in enumerate(QFORMS[language][domain][:2]):
                rows.append(
                    row(
                        language,
                        template.format(t=title),
                        answer,
                        domain,
                        "knowledge-corpus",
                        f"{entry.get('id', title)}#{language}#{index}",
                    )
                )
    return rows


def stable_order(items: list[dict], salt: str) -> list[dict]:
    return sorted(
        items,
        key=lambda item: hashlib.sha1(f"{salt}|{item['metadata']['id']}".encode()).hexdigest(),
    )


def pick(pool: list[dict], language: str, domain: str, count: int, used: set[str]) -> list[dict]:
    chosen: list[dict] = []
    for item in pool:
        if len(chosen) >= count:
            break
        meta = item["metadata"]
        if meta["language"] != language:
            continue
        if domain is not None and meta["domain"] != domain:
            continue
        fingerprint = hashlib.sha1(
            f"{item['messages'][1]['content']}|{item['messages'][2]['content']}".encode()
        ).hexdigest()
        if fingerprint in used:
            continue
        used.add(fingerprint)
        chosen.append(item)
    return chosen


def build(knowledge_dir: Path, out_path: Path) -> None:
    facts = fact_rows()
    scripted = scripted_rows()
    corpus = corpus_rows(knowledge_dir)
    pools = {
        "curated-fact": facts,
        "curated-dialogue": [r for r in scripted if r["metadata"]["source"] == "curated-dialogue"],
        "curated-advice": [r for r in scripted if r["metadata"]["source"] == "curated-advice"],
        "knowledge-corpus": corpus,
    }
    print(f"curated facts {len(facts)}, dialogue {len(pools['curated-dialogue'])}, "
          f"advice {len(pools['curated-advice'])}, corpus {len(corpus)}")
    print("corpus by language:", dict(Counter(r["metadata"]["language"] for r in corpus)))

    final: list[dict] = []
    used: set[str] = set()
    for language in LANGS:
        for domain in DOMAINS:
            quota = int(PER_LANGUAGE * DOMAIN_SHARE[domain])
            picked: list[dict] = []
            # Curated material first: it is the only source for om/ti volume and
            # the only place small talk and business advice exist at all.
            for source in ("curated-dialogue", "curated-advice", "curated-fact"):
                if len(picked) >= quota:
                    break
                picked += pick(stable_order(pools[source], language), language, domain, quota - len(picked), used)
            if len(picked) < quota:
                picked += pick(
                    stable_order(pools["knowledge-corpus"], language),
                    language,
                    domain,
                    quota - len(picked),
                    used,
                )
            if len(picked) < quota:
                print(f"  short {language}/{domain}: {len(picked)}/{quota}")
            final += picked

    # Top up any shortfall from the corpus regardless of domain, so the file is
    # exactly 5,000 rows.
    target = PER_LANGUAGE * len(LANGS)
    for language in LANGS:
        have = sum(1 for r in final if r["metadata"]["language"] == language)
        if have < PER_LANGUAGE:
            extra = pick(stable_order(pools["knowledge-corpus"], language), language, None, PER_LANGUAGE - have, used)
            if not extra:
                extra = pick(stable_order(pools["curated-fact"], language), language, None, PER_LANGUAGE - have, used)
            final += extra

    final = stable_order(final, "final")[:target]
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with out_path.open("w", encoding="utf-8") as handle:
        for item in final:
            handle.write(json.dumps(item, ensure_ascii=False) + "\n")

    by_language = Counter(r["metadata"]["language"] for r in final)
    by_domain = Counter(f"{r['metadata']['language']}/{r['metadata']['domain']}" for r in final)
    by_source = Counter(r["metadata"]["source"] for r in final)
    print(f"wrote {len(final)} rows to {out_path}")
    print("per language:", dict(by_language))
    print("per source:", dict(by_source))
    for language in LANGS:
        print(f"  {language}:", {d: by_domain[f'{language}/{d}'] for d in DOMAINS})


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--knowledge", default="knowledge")
    parser.add_argument("--out", default="../data/qlora-dataset.jsonl")
    args = parser.parse_args()
    build(Path(args.knowledge), Path(args.out))


if __name__ == "__main__":
    main()
