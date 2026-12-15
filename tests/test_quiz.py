"""Tests for Claude's questions ('? Question :: Answer') and the study records the page writes.

Run from the repo root: python -m unittest discover -s tests
"""
import datetime
import os
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "plugins", "doc-to-map", "skills", "doc-to-map", "scripts"))
import dtm  # noqa: E402
import merge  # noqa: E402

OUTLINE = """title: Photosynthesis
preset: study
---
- Photosynthesis {#root} :: Plants make sugar from light.
  - Light reactions {#light} :: Light energy becomes chemical energy.
    = Where: thylakoids
    ? What do the light reactions make? :: ATP and NADPH, and oxygen from water.
    ? Where do they happen? :: In the thylakoid membranes.
  - Calvin cycle {#calvin} :: Fixes CO2 into sugar.
"""


def node(data, nid):
    return next(n for n in data["nodes"] if n["id"] == nid)


class QuizTest(unittest.TestCase):
    def test_questions_parse_and_round_trip(self):
        data = dtm.parse_outline(OUTLINE)
        self.assertEqual(node(data, "light")["quiz"], [
            ["What do the light reactions make?", "ATP and NADPH, and oxygen from water."],
            ["Where do they happen?", "In the thylakoid membranes."]])
        self.assertNotIn("quiz", node(data, "calvin"))
        text = dtm.to_outline(data)
        self.assertIn("    = Where: thylakoids\n    ? What do the light reactions make? :: ATP and NADPH", text,
                      "questions come after the facts")
        self.assertEqual(dtm.parse_outline(text)["nodes"], data["nodes"])
        self.assertIn("? Where do they happen?", dtm.base_outline(data), "a refresh's base keeps them")

    def test_an_answer_may_hold_the_separator_but_a_question_needs_both_parts(self):
        data = dtm.parse_outline(OUTLINE.replace(":: In the thylakoid membranes.", ":: In the membranes :: of thylakoids."))
        self.assertEqual(node(data, "light")["quiz"][1][1], "In the membranes :: of thylakoids.")
        for bad in ("    ? Where do they happen?\n", "    ? :: Only an answer.\n", "    ? Only a question ::\n"):
            with self.subTest(bad=bad), self.assertRaises(dtm.MapError) as e:
                dtm.parse_outline(OUTLINE.replace("    ? Where do they happen? :: In the thylakoid membranes.\n", bad))
            self.assertIn("write a question as '? Question :: Answer'", e.exception.problems[0])

    def test_questions_are_checked(self):
        for quiz in ([], [["Q?"]], [["", "A"]], [["Q?", "two\nlines"]], [["a :: b", "A"]],
                     [["Q" * 301, "A"]], [["Q?", "A" * 1001]], [["Q?", "A"]] * 6, "Q? :: A"):
            data = dtm.parse_outline(OUTLINE)
            node(data, "calvin")["quiz"] = quiz
            with self.subTest(quiz=str(quiz)[:40]), self.assertRaises(dtm.MapError):
                dtm.validate_data(data)

    def test_a_refresh_replaces_questions_and_reports_them(self):
        old = dtm.parse_outline(OUTLINE)
        fresh = dtm.parse_outline(OUTLINE.replace("? Where do they happen? :: In the thylakoid membranes.",
                                                  "? Where do they happen? :: In the thylakoids, inside the chloroplast.")
                                  .replace("  - Calvin cycle {#calvin} :: Fixes CO2 into sugar.\n",
                                           "  - Calvin cycle {#calvin} :: Fixes CO2 into sugar.\n    ? What does it fix? :: CO2.\n"))
        new = merge.merge(old, fresh, today=datetime.date(2026, 12, 10))[0]
        self.assertEqual(node(new, "light")["quiz"][1][1], "In the thylakoids, inside the chloroplast.")
        self.assertEqual(node(new, "calvin")["quiz"], [["What does it fix?", "CO2."]])
        self.assertEqual(set(new["refresh"]["updated"]), {"light", "calvin"})


class StudyTest(unittest.TestCase):
    def test_study_records_are_checked(self):
        good = {"seen": 3, "knew": 2, "last": "2026-12-09", "ok": True}
        data = dtm.parse_outline(OUTLINE)
        data["study"] = {"light": good, "calvin": dict(good, knew=0, ok=False)}
        dtm.validate_data(data)
        for bad in ({"gone": good}, {"light": dict(good, knew=4)}, {"light": dict(good, last="9 Dec")},
                    {"light": dict(good, ok=1)}, {"light": dict(good, seen=True)}, {"light": dict(good, extra=1)},
                    {"light": {"seen": 1}}, []):
            data["study"] = bad
            with self.subTest(bad=str(bad)[:50]), self.assertRaises(dtm.MapError):
                dtm.validate_data(data)


if __name__ == "__main__":
    unittest.main()
