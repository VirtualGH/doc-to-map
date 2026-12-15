"""Tests for the checklist write-back: src.box in the build, checklist.py, and a refresh after it.

Run from the repo root: python -m unittest discover -s tests
"""
import contextlib
import io
import os
import sys
import tempfile
import unittest
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPTS = os.path.join(ROOT, "plugins", "doc-to-map", "skills", "doc-to-map", "scripts")
sys.path.insert(0, SCRIPTS)
import build  # noqa: E402
import checklist  # noqa: E402
import convert  # noqa: E402
import dtm  # noqa: E402
import merge  # noqa: E402

TRIP = "# Trip\n- [ ] Book flights\n- [x] Pack bags\n* [ ] Buy  sunscreen\n1. [ ] Call mum\nPlain line\n- Not a task\n"


def quiet(fn, *args):
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        code = fn([str(a) for a in args])
    return code, out.getvalue(), err.getvalue()


class ChecklistTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.src = os.path.join(self.dir, "trip.md")
        self.page = os.path.join(self.dir, "trip.map.html")

    def make(self, raw=TRIP.encode("utf-8")):
        with open(self.src, "wb") as f:
            f.write(raw)
        self.assertEqual(quiet(convert.main, self.src)[0], 0)
        self.assertEqual(quiet(build.main, os.path.join(self.dir, "trip.outline.txt"))[0], 0)
        return dtm.extract_data(dtm.read_text(self.page))

    def edit(self, data, statuses):
        """Status changes made the way the page makes them (edited, orig)."""
        for n in data["nodes"]:
            if n["label"] in statuses:
                n.setdefault("orig", {})["status"] = n.get("status")
                n["edited"] = ["status"]
                n["status"] = statuses[n["label"]]
        dtm.write_text(self.page, dtm.render_page(data))

    def source(self):
        with open(self.src, "rb") as f:
            return f.read()

    def test_the_build_stores_a_hash_for_checklist_lines_only(self):
        data = self.make()
        boxes = {n["label"]: n.get("src", {}).get("box") for n in data["nodes"]}
        self.assertEqual(boxes["Book flights"], dtm.box_hash("Book flights"))
        self.assertEqual(boxes["Buy sunscreen"], dtm.box_hash("Buy sunscreen"), "spaces don't count")
        self.assertIsNotNone(boxes["Call mum"])
        self.assertIsNone(boxes["Not a task"])
        self.assertIsNone(boxes["Trip"])
        dtm.validate_data(data)
        data["nodes"][1]["src"]["box"] = "nothex!!"
        with self.assertRaises(dtm.MapError):
            dtm.validate_data(data)

    def test_ticks_and_unticks_keeping_the_rest_of_the_file(self):
        raw = b"\xef\xbb\xbf" + TRIP.replace("\n", "\r\n").encode("utf-8")
        self.edit(self.make(raw), {"Book flights": "done", "Pack bags": "todo", "Call mum": "doing"})
        code, out, _ = quiet(checklist.main, self.page)
        self.assertEqual(code, 0)
        want = b"\xef\xbb\xbf" + TRIP.replace("- [ ] Book", "- [x] Book").replace("- [x] Pack", "- [ ] Pack").replace("\n", "\r\n").encode("utf-8")
        self.assertEqual(self.source(), want, "only the two boxes change; the BOM, CRLF and spaces stay")
        with open(self.src + ".bak", "rb") as f:
            self.assertEqual(f.read(), raw)
        self.assertIn("2 to change, 1 already right, 1 with another status (not written)", out)
        self.assertEqual(quiet(checklist.main, self.page)[1].count("Set ["), 0, "a second run has nothing to do")

    def test_a_moved_line_is_found_by_its_text_and_unclear_ones_are_skipped(self):
        data = self.make()
        self.edit(data, {"Book flights": "done", "Pack bags": "todo", "Call mum": "done"})
        moved = "Intro line\n\n" + TRIP.replace("1. [ ] Call mum\n", "").replace("* [ ] Buy  sunscreen\n", "* [ ] Buy sunscreen\n- [x] Pack bags\n")
        with open(self.src, "w", encoding="utf-8", newline="\n") as f:
            f.write(moved)
        code, out, _ = quiet(checklist.main, self.page, "--dry-run")
        self.assertEqual(code, 0)
        self.assertEqual(self.source().decode("utf-8"), moved, "--dry-run writes nothing")
        self.assertIn("Would set [x] on line 4: Book flights", out, "the anchor moved down two lines")
        self.assertIn("Skipped 'Pack bags'", out)
        self.assertIn("found 2 times", out)
        self.assertIn("Skipped 'Call mum'", out)
        self.assertIn("not found", out)

    def test_stops_if_the_file_changes_while_it_runs(self):
        self.edit(self.make(), {"Book flights": "done"})
        real = checklist.plan

        def plan_then_edit(*args):
            result = real(*args)
            with open(self.src, "a", encoding="utf-8") as f:
                f.write("- [ ] Added meanwhile\n")
            return result

        with mock.patch.object(checklist, "plan", plan_then_edit):
            code, _, err = quiet(checklist.main, self.page)
        self.assertEqual(code, 3)
        self.assertIn("changed while this ran", err)
        self.assertIn(b"- [ ] Book flights", self.source())
        self.assertFalse(os.path.exists(self.src + ".bak"))

    def test_a_map_without_checklist_items(self):
        with open(self.src, "w", encoding="utf-8") as f:
            f.write("# Notes\n- one\n- two\n")
        quiet(convert.main, self.src)
        quiet(build.main, os.path.join(self.dir, "trip.outline.txt"))
        code, out, _ = quiet(checklist.main, self.page)
        self.assertEqual(code, 0)
        self.assertIn("no checklist items", out)

    def test_the_next_refresh_catches_up(self):
        self.edit(self.make(), {"Book flights": "done"})
        self.assertEqual(quiet(checklist.main, self.page)[0], 0)
        self.assertEqual(quiet(convert.main, self.src, "--map", self.page, "--force")[0], 0)
        code, out, err = quiet(merge.main, self.page, os.path.join(self.dir, "trip.outline.txt"))
        self.assertEqual(code, 0, err)
        n = next(x for x in dtm.extract_data(dtm.read_text(self.page))["nodes"] if x["label"] == "Book flights")
        self.assertEqual(n["status"], "done")
        self.assertNotIn("edited", n, "the source caught up with the user's change")
        self.assertEqual(n["src"]["box"], dtm.box_hash("Book flights"), "merge.py stores the hash again")


if __name__ == "__main__":
    unittest.main()
