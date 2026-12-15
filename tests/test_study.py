"""Tests for answers typed in study mode: the data checks, read.py --answers, the grades file,
grade.py, and keeping the answers through a rebuild, a refresh and a join.

Run from the repo root: python -m unittest discover -s tests
"""
import datetime
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPTS = os.path.join(ROOT, "plugins", "doc-to-map", "skills", "doc-to-map", "scripts")
sys.path.insert(0, SCRIPTS)
import dtm  # noqa: E402
import join  # noqa: E402
import merge  # noqa: E402

OUTLINE = """title: Plants
source: notes.md
preset: study
---
- Plants
  - Light {#light p=2} :: Water is split and oxygen is released.
    ? What is split? :: Water.
    - Water {#water}
  - Calvin {#calvin h="The Calvin cycle"} :: Fixes CO2 into sugar.
    - Rubisco {#rubisco kind=term} :: The enzyme.
"""


def answer(aid, node, said, card="t", typed="something", at="2026-12-12", **extra):
    front = {"light": "Light", "calvin": "Calvin", "rubisco": "Rubisco"}.get(node, node)
    return dict({"id": aid, "node": node, "card": card, "front": front, "typed": typed, "at": at, "said": said}, **extra)


def build():
    d = dtm.parse_outline(OUTLINE, today=datetime.date(2026, 12, 1))
    d["answers"] = [
        answer("t1", "light", "knew", card="q0", typed="Water", check=[1, 1]),
        answer("t2", "calvin", "knew", typed="It makes sugar", check=[1, 3]),
        answer("t3", "light", "partly", typed="Something is split"),
    ]
    d["study"] = {"light": {"seen": 2, "knew": 1, "partly": 1, "last": "2026-12-12", "ok": False, "half": True},
                  "calvin": {"seen": 1, "knew": 1, "last": "2026-12-12", "ok": True}}
    d["nodes"] = [dict(n, status="understood") if n["id"] == "calvin" else n for n in d["nodes"]]
    return dtm.validate_data(d)


def node(d, nid):
    return next(n for n in d["nodes"] if n["id"] == nid)


def problems(fn, *args):
    try:
        fn(*args)
    except dtm.MapError as e:
        return "\n".join(e.problems)
    raise AssertionError("expected MapError")


class Data(unittest.TestCase):
    def test_study_records_with_partly(self):
        d = build()
        good = {"seen": 3, "knew": 1, "partly": 1, "last": "2026-12-09", "ok": False, "half": True}
        d["study"] = {"light": good}
        dtm.validate_data(d)
        for bad in (dict(good, partly=3), dict(good, ok=True), dict(good, half=1), dict(good, partly=-1)):
            d["study"] = {"light": bad}
            with self.subTest(bad=bad), self.assertRaises(dtm.MapError):
                dtm.validate_data(d)

    def test_answers_are_checked(self):
        cases = {
            "the id must be unique": [answer("t1", "light", "knew"), answer("t1", "calvin", "not")],
            "node must be an item": [answer("t1", "gone", "knew")],
            "card must be q0 to q9, t or k": [answer("t1", "light", "knew", card="x")],
            "typed must be text": [answer("t1", "light", "knew", typed="  ")],
            "said must be knew, partly or not": [answer("t1", "light", "maybe")],
            "check must be [found, of]": [answer("t1", "light", "knew", check=[3, 2])],
            "grade must be {verdict, note, at}": [answer("t1", "light", "knew", grade={"verdict": "great", "note": "", "at": "2026-12-12"})],
            "at must be a date": [answer("t1", "light", "knew", at="today")],
        }
        for want, answers in cases.items():
            d = build()
            d["answers"] = answers
            with self.subTest(want=want):
                self.assertIn(want, problems(dtm.validate_data, d))
        d = build()
        d["answers"] = [answer(f"t{i + 1}", "light", "not") for i in range(dtm.ANSWERS_MAX + 1)]
        self.assertIn("the most is 200", problems(dtm.validate_data, d))
        d = build()
        d["graded"] = {"at": "2026-12-12", "ids": ["t9"]}
        self.assertIn("graded must be", problems(dtm.validate_data, d))

    def test_the_changes_text_counts_the_answers_to_grade(self):
        text = dtm.changes_text(build())
        self.assertIn("Answers to grade (grade them with /doc-to-map study):\n- 3 typed answers on 2 items", text)


class AnswersText(unittest.TestCase):
    def test_lists_each_waiting_answer_with_what_grading_needs(self):
        d = build()
        d["answers"][1]["grade"] = {"verdict": "partly", "note": "n", "at": "2026-12-12"}
        text = dtm.answers_text(d)
        self.assertIn("Sources: s1 notes.md", text)
        self.assertIn("@t1 · 2026-12-12 · on: Plants › Light\n  item: - Light {#light p=2}\n  question: Light\n  the map says: Water.", text)
        self.assertIn('  typed: "Water"\n  the user said: knew (the page found 1 of 1 key terms)', text)
        self.assertIn("@t3", text)
        self.assertIn("  the map says: Water is split and oxygen is released.", text)
        self.assertNotIn("@t2", text, "graded answers aren't listed")

    def test_a_kids_card_and_nothing_to_grade(self):
        d = build()
        d["answers"] = [answer("t1", "calvin", "not", card="k")]
        self.assertIn("  the map says: - Rubisco", dtm.answers_text(d))
        d["answers"] = []
        self.assertIn("No answers to grade.", dtm.answers_text(d))

    def test_read_py_answers(self):
        tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, tmp)
        page = os.path.join(tmp, "p.map.html")
        dtm.write_text(page, dtm.render_page(build()))
        out = subprocess.run([sys.executable, os.path.join(SCRIPTS, "read.py"), page, "--answers"],
                             capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertIn('Answers to grade in the doc-to-map map "Plants"', out.stdout)


class Grades(unittest.TestCase):
    def test_parse(self):
        g = dtm.parse_grades("// grades\n@t1 knew :: Right: water.\n@t2  not ::  It fixes   CO2.\n", build())
        self.assertEqual(g, {"t1": ("knew", "Right: water."), "t2": ("not", "It fixes CO2.")})
        d = build()
        d["answers"][0]["grade"] = {"verdict": "knew", "note": "n", "at": "2026-12-12"}
        text = problems(dtm.parse_grades, "@t1 knew :: a\n@t9 not :: b\n@t2 maybe :: c\n@t3 not ::\n@t3 not :: x\n@t3 not :: y\n"
                        f"@t2 not :: {'z' * 401}\n", d)
        for want in ("line 1: @t1 is graded already.", "line 2: @t9 isn't an answer waiting", "line 3: write '@<answer id> knew|partly|not",
                     "line 4: @t3 needs a note", "line 6: @t3 is graded twice.", "line 7: the note on @t2 is 401 characters"):
            self.assertIn(want, text)
        self.assertIn("No grades", problems(dtm.parse_grades, "\n", build()))

    def test_claudes_grade_counts_for_the_latest_answer(self):
        d = build()
        new = dtm.apply_grades(d, {"t2": ("not", "It fixes CO2; sugar comes later.")}, "2026-12-13")
        a = next(x for x in new["answers"] if x["id"] == "t2")
        self.assertEqual(a["grade"], {"verdict": "not", "note": "It fixes CO2; sugar comes later.", "at": "2026-12-13"})
        self.assertEqual(a["said"], "knew", "what the user said stays")
        self.assertEqual(new["study"]["calvin"], {"seen": 1, "knew": 0, "last": "2026-12-12", "ok": False})
        calvin = node(new, "calvin")
        self.assertEqual(calvin["status"], "review")
        self.assertEqual((calvin["edited"], calvin["orig"]), (["status"], {"status": "understood"}))
        self.assertEqual(new["graded"], {"at": "2026-12-13", "ids": ["t2"]})

    def test_an_older_answer_fixes_the_counts_only(self):
        new = dtm.apply_grades(build(), {"t1": ("partly", "Water, but say what splits it.")}, "2026-12-13")
        self.assertEqual(new["study"]["light"], {"seen": 2, "knew": 0, "partly": 2, "last": "2026-12-12", "ok": False, "half": True})
        self.assertNotIn("status", node(new, "light"))

    def test_partly_and_knew_set_half_and_ok(self):
        new = dtm.apply_grades(build(), {"t3": ("knew", "Yes: water is split.")}, "2026-12-13")
        self.assertEqual(new["study"]["light"], {"seen": 2, "knew": 2, "last": "2026-12-12", "ok": True})
        self.assertEqual(node(new, "light")["status"], "understood")

    def test_only_the_last_graded_answer_of_a_card_stays(self):
        d = build()
        d["answers"].append(answer("t4", "calvin", "not", typed="no idea", at="2026-12-12"))
        first = dtm.apply_grades(d, {"t2": ("partly", "a"), "t3": ("partly", "b")}, "2026-12-13")
        d2 = first
        d2["answers"].append(answer("t5", "calvin", "partly", typed="sugar from CO2", at="2026-12-13"))
        second = dtm.apply_grades(d2, {"t4": ("not", "c"), "t5": ("knew", "d")}, "2026-12-14")
        self.assertEqual([x["id"] for x in second["answers"]], ["t1", "t3", "t5"], "t1 waits; t2 and t4 gave way to t5")
        self.assertEqual(second["graded"]["ids"], ["t5"])


class Kept(unittest.TestCase):
    def test_a_rebuild_keeps_the_answers_of_items_that_remain(self):
        old = build()
        old["graded"] = {"at": "2026-12-12", "ids": ["t2"]}
        old["answers"][1]["grade"] = {"verdict": "knew", "note": "n", "at": "2026-12-12"}
        new = dtm.parse_outline(OUTLINE.replace("  - Calvin {#calvin", "  - Calvin2 {#calvin2").replace("#rubisco", "#rub"))
        new["meta"]["id"] = old["meta"]["id"]
        dtm.carry_over(old, new)
        self.assertEqual([a["id"] for a in new["answers"]], ["t1", "t3"])
        self.assertNotIn("graded", new)

    def test_a_refresh_keeps_them(self):
        old = build()
        fresh = dtm.parse_outline(dtm.base_outline(old).replace("Fixes CO2 into sugar.", "Fixes carbon."),
                                  reserved={n["id"] for n in old["nodes"]})
        new, _ = merge.merge(old, fresh, today=datetime.date(2026, 12, 14))
        self.assertEqual([a["id"] for a in new["answers"]], ["t1", "t2", "t3"])

    def test_a_join_renumbers_them(self):
        tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, tmp)
        a, b, out = (os.path.join(tmp, n) for n in ("a.map.html", "b.map.html", "j.map.html"))
        dtm.write_text(a, dtm.render_page(build()))
        dtm.write_text(b, dtm.render_page(build()))
        run = subprocess.run([sys.executable, os.path.join(SCRIPTS, "join.py"), a, b, "-o", out, "--title", "Both"],
                             capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(run.returncode, 0, run.stderr)
        d = dtm.validate_data(dtm.extract_data(dtm.read_text(out)))
        self.assertEqual([(x["id"], x["node"]) for x in d["answers"]],
                         [("t1", "m1-light"), ("t2", "m1-calvin"), ("t3", "m1-light"), ("t4", "m2-light"), ("t5", "m2-calvin"), ("t6", "m2-light")])


class GradeScript(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp)
        self.page = os.path.join(self.tmp, "p.map.html")
        self.grades = os.path.join(self.tmp, "p.grades.txt")
        dtm.write_text(self.page, dtm.render_page(build()))

    def run_grade(self, text, *extra):
        dtm.write_text(self.grades, text)
        return subprocess.run([sys.executable, os.path.join(SCRIPTS, "grade.py"), self.page, self.grades, *extra],
                              capture_output=True, text=True, encoding="utf-8")

    def test_adds_the_grades_keeps_a_backup_and_deletes_the_file(self):
        before = dtm.read_text(self.page)
        out = self.run_grade("@t1 knew :: Right.\n@t2 not :: Sugar comes later.\n")
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertIn("Graded 2 of 3 answers in p.map.html: 1 knew it, 0 partly, 1 not yet.", out.stdout)
        self.assertIn("- @t2 on “Calvin”: the user said knew it, Claude not yet", out.stdout)
        self.assertIn("Still waiting: 1 answer without a grade.", out.stdout)
        self.assertEqual(dtm.read_text(self.page + ".bak"), before)
        self.assertFalse(os.path.exists(self.grades))
        d = dtm.validate_data(dtm.extract_data(dtm.read_text(self.page)))
        self.assertEqual(d["graded"]["ids"], ["t1", "t2"])

    def test_mistakes_change_nothing_and_dry_run_writes_nothing(self):
        before = dtm.read_text(self.page)
        out = self.run_grade("@t9 knew :: x\n")
        self.assertEqual(out.returncode, 1)
        self.assertIn("The grades weren't added. Fix these and run again:", out.stderr)
        self.assertEqual(dtm.read_text(self.page), before)
        out = self.run_grade("@t1 knew :: Right.\n", "--dry-run")
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertIn("Would grade 1 of 3 answers", out.stdout)
        self.assertEqual(dtm.read_text(self.page), before)
        self.assertTrue(os.path.exists(self.grades))


if __name__ == "__main__":
    unittest.main()
