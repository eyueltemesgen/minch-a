#!/usr/bin/env python3
"""Tests for the Minch multilingual data and evaluation plumbing.

Run with: python training/test_minch_data.py
"""

from __future__ import annotations

import json
import sys
import tempfile
import unicodedata
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import minch_data  # noqa: E402
import minch_eval  # noqa: E402

AMHARIC = "ኢትዮጵያ በአፍሪካ ቀንድ የምትገኝ ሀገር ናት። ዋና ከተማዋ አዲስ አበባ ናት።"
TIGRINYA = "ኤርትራ ኣብ ሰሜናዊ ምብራቕ ኣፍሪቃ እትርከብ ሃገር እያ። ርእሰ ከተማኣ ኣስመራ እያ።"
OROMO = "Itoophiyaan biyya Gaanfa Afrikaa keessa argamtu dha. Magaalaan guddoon ishee Finfinnee dha."
ENGLISH = "Ethiopia is a country in the Horn of Africa. Its capital city is Addis Ababa."


class NormalisationTests(unittest.TestCase):
    def test_nfc_composition(self):
        decomposed = "e\u0301cole"
        self.assertEqual(minch_data.normalize_text(decomposed), "école")
        self.assertEqual(minch_data.normalize_text(decomposed), unicodedata.normalize("NFC", decomposed))

    def test_strips_invisible_and_control_characters(self):
        dirty = "ሰላም\u200b\u200d ዓለም\n\t።\ufeff"
        self.assertEqual(minch_data.normalize_text(dirty), "ሰላም ዓለም\n።")

    def test_tidies_whitespace_but_keeps_newlines(self):
        self.assertEqual(minch_data.normalize_text("  a \t\n b  "), "a\nb")
        self.assertEqual(minch_data.normalize_text("a\n\n\n b"), "a\nb")

    def test_non_string_input(self):
        self.assertEqual(minch_data.normalize_text(None), "")
        self.assertEqual(minch_data.normalize_text(42), "")

    def test_wikipedia_markup_is_cleaned(self):
        raw = "<div>'''ኢትዮጵያ''' [[ሀገር|ሀገር]] {{ማስታወሻ}} ጽሑፍ</div>"
        cleaned = minch_data.clean_wikipedia_text(raw)
        self.assertNotIn("<div>", cleaned)
        self.assertNotIn("{{", cleaned)
        self.assertNotIn("[[", cleaned)
        self.assertIn("ኢትዮጵያ", cleaned)


class ScriptDetectionTests(unittest.TestCase):
    def test_geez_text_detected(self):
        self.assertGreater(minch_data.script_ratio(AMHARIC, "geez"), 0.9)
        self.assertGreater(minch_data.script_ratio(TIGRINYA, "geez"), 0.9)

    def test_latin_text_detected(self):
        self.assertGreater(minch_data.script_ratio(OROMO, "latin"), 0.9)
        self.assertGreater(minch_data.script_ratio(ENGLISH, "latin"), 0.9)

    def test_corrupted_geez_rejected(self):
        corrupted = AMHARIC.replace("ሀገር", "ማ命")
        problem = minch_data.language_problem(corrupted, "am")
        self.assertIsNotNone(problem)
        self.assertIn("CJK", problem)

    def test_mojibake_rejected(self):
        self.assertIn("replacement", minch_data.language_problem("ሰላም \ufffd", "am"))

    def test_latin_answer_fails_amharic_check(self):
        self.assertIsNotNone(minch_data.language_problem(ENGLISH, "am"))

    def test_geez_glyphs_in_oromo_rejected(self):
        self.assertIsNotNone(minch_data.language_problem(OROMO + " ሰላም", "om"))

    def test_clean_text_passes(self):
        self.assertIsNone(minch_data.language_problem(AMHARIC, "am"))
        self.assertIsNone(minch_data.language_problem(TIGRINYA, "ti"))
        self.assertIsNone(minch_data.language_problem(OROMO, "om"))
        self.assertIsNone(minch_data.language_problem(ENGLISH, "en"))


class RecordTests(unittest.TestCase):
    def test_extract_pair_from_messages(self):
        record = {"messages": [{"role": "user", "content": "u"}, {"role": "assistant", "content": "a"}]}
        self.assertEqual(minch_data.extract_pair(record), ("u", "a"))

    def test_extract_pair_from_prompt_response(self):
        self.assertEqual(minch_data.extract_pair({"prompt": "p", "response": "r"}), ("p", "r"))

    def test_sanitize_keeps_clean_and_drops_corrupted(self):
        good = minch_data.sanitize_record({"prompt": "ስለ ኢትዮጵያ ንገረኝ", "response": AMHARIC}, "am")
        self.assertIsNotNone(good)
        self.assertEqual(good["messages"][0]["role"], "system")
        bad = minch_data.sanitize_record({"prompt": "ስለ ኢትዮጵያ ንገረኝ", "response": "ማ命 ታሪክ"}, "am")
        self.assertIsNone(bad)

    def test_language_tagged_rows_survive_jsonl_roundtrip(self):
        rows = [minch_data.chat_record("ሰላም", AMHARIC, None) | {"language": "am", "source": "test"}]
        with tempfile.TemporaryDirectory() as tmp:
            path = minch_data.write_jsonl(rows, Path(tmp) / "rows.jsonl")
            reloaded = [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()]
            self.assertEqual(reloaded[0]["messages"][1]["content"], AMHARIC)
            self.assertEqual(path.read_bytes().decode("utf-8"), path.read_text(encoding="utf-8"))


class BalancingTests(unittest.TestCase):
    def _rows(self, per_language: int) -> list[dict]:
        rows = []
        for language in minch_data.LANGUAGES:
            for index in range(per_language):
                rows.append({"messages": [], "language": language, "source": "test", "index": index})
        return rows

    def test_balanced_output_alternates_languages(self):
        balanced = minch_data.balance(self._rows(3), per_language=10)
        self.assertEqual(len(balanced), 12)
        self.assertEqual([row["language"] for row in balanced[:4]], ["am", "om", "ti", "en"])

    def test_cap_is_applied_to_oversized_language(self):
        rows = self._rows(5) + [{"messages": [], "language": "am", "source": "test", "index": 99}]
        balanced = minch_data.balance(rows, per_language=3)
        per_language = {lang: sum(1 for r in balanced if r["language"] == lang) for lang in minch_data.LANGUAGES}
        self.assertEqual(per_language, {lang: 3 for lang in minch_data.LANGUAGES})


class EvaluationTests(unittest.TestCase):
    def test_clean_geez_answer_passes(self):
        scored = minch_eval.score_answer(AMHARIC, "am")
        self.assertTrue(scored["ok"], scored["problems"])
        self.assertGreater(scored["script_ratio"], 0.9)

    def test_cjk_contamination_fails(self):
        scored = minch_eval.score_answer("ሰላም ማ命 ይስጥናል", "am")
        self.assertFalse(scored["ok"])
        self.assertIn("CJK contamination", scored["problems"])

    def test_empty_answer_fails(self):
        self.assertFalse(minch_eval.score_answer("", "ti")["ok"])

    def test_latin_dominant_geez_answer_fails(self):
        scored = minch_eval.score_answer("The capital of Ethiopia is Addis Ababa (አዲስ አበባ).", "am")
        self.assertFalse(scored["ok"])

    def test_all_three_languages_have_three_prompts(self):
        self.assertEqual(sorted(minch_eval.EVAL_PROMPTS), ["am", "om", "ti"])
        for prompts in minch_eval.EVAL_PROMPTS.values():
            self.assertEqual(len(prompts), 3)


if __name__ == "__main__":
    unittest.main(verbosity=2)
