"""Tests for join.py: joining maps into a new one.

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

PLANTS = """title: Plants
source: notes.md
source: extra.md
---
- Plants
  - Light {#light p=2 kind=term} :: Light becomes energy.
    - Water {#water src=s2 line=4} :: Split for electrons.
  - Calvin {#calvin closed} :: Fixes CO2.
    -> #light depends-on :: needs ATP
"""

CELLS = """title: Cells
source: notes.md
preset: study
---
- Cells
  - Mitochondria {#mito p=3 status=understood} :: Where respiration happens.
  - Light {#light} :: Same id as in Plants.
"""

TOPIC = """title: History
---
- History
  - Rome {#rome} :: An empire.
"""


def make(outline, **extra):
    d = dtm.parse_outline(outline, today=datetime.date(2026, 12, 1))
    d.update(extra)
    return dtm.validate_data(d)


class Join(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp)
        self.out = os.path.join(self.tmp, "joined.map.html")

    def plants(self):
        return make(PLANTS, study={"light": {"seen": 2, "knew": 1, "last": "2026-12-02", "ok": True}},
                    inbox=[{"id": "a1", "node": "water", "ask": "Why?", "at": "2026-12-03"}],
                    view={"layout": "org", "positions": {"water": [4, 5]}, "org": {"positions": {"calvin": [1, 2]}},
                          "around": {"angles": {"light": 30}}},
                    removed=[{"id": "gone", "label": "Gone", "parent": "light"}],
                    removedLinks=[{"from": "water", "to": "calvin", "type": "relates"}],
                    answered={"at": "2026-12-04", "items": ["water"]})

    def cells(self, preset=True):
        return make(CELLS if preset else CELLS.replace("preset: study\n", "").replace(" status=understood", ""),
                    inbox=[{"id": "a1", "node": "mito", "ask": "More", "at": "2026-12-03"}],
                    view={"layout": "org"})

    def paths(self):
        return os.path.join(self.tmp, "plants.map.html"), os.path.join(self.tmp, "week 2", "cells.map.html")

    def test_each_map_becomes_a_branch_with_prefixed_ids(self):
        p, c = self.paths()
        data, report = join.join([(p, self.plants()), (c, self.cells(False))], self.out, "Biology")
        by = {n["id"]: n for n in data["nodes"]}
        self.assertEqual(by["root"]["label"], "Biology")
        self.assertEqual([n["id"] for n in data["nodes"] if n.get("parent") == "root"], ["m1-plants", "m2-cells"])
        self.assertEqual(by["m1-light"]["parent"], "m1-plants")
        self.assertEqual(by["m2-light"]["label"], "Light", "the same id in two maps is kept apart")
        self.assertNotIn("side", by["m1-light"], "an old branch is now an item inside one")
        self.assertIn("color", by["m1-light"], "each map keeps its colours")
        self.assertIn("side", by["m1-plants"])
        self.assertTrue(by["m1-calvin"]["closed"], "folds are kept")
        self.assertEqual(by["m1-light"]["kind"], "term")
        self.assertEqual([m["prefix"] for m in report["maps"]], ["m1-", "m2-"])

    def test_sources_listed_once_and_anchors_renumbered(self):
        p, c = self.paths()
        data, _ = join.join([(p, self.plants()), (c, self.cells(False))], self.out, "Biology")
        self.assertEqual([(s["id"], s["name"]) for s in data["meta"]["sources"]],
                         [("s1", "notes.md"), ("s2", "extra.md"), ("s3", "week 2/notes.md")])
        by = {n["id"]: n for n in data["nodes"]}
        self.assertEqual(by["m1-water"]["src"], {"s": "s2", "line": "4"})
        self.assertEqual(by["m2-mito"]["src"], {"s": "s3", "page": 3})
        same, _ = join.join([(p, self.plants()), (p, self.plants())], self.out, "Twice")
        self.assertEqual([s["name"] for s in same["meta"]["sources"]], ["notes.md", "extra.md"], "the same file once")
        self.assertEqual({n["src"]["s"] for n in same["nodes"] if n.get("src")}, {"s1", "s2"})

    def test_page_state_is_kept_under_the_new_ids(self):
        p, c = self.paths()
        data, _ = join.join([(p, self.plants()), (c, self.cells(False))], self.out, "Biology")
        self.assertEqual(data["links"], [{"id": "m1-l1", "from": "m1-calvin", "to": "m1-light", "type": "depends-on", "label": "needs ATP"}])
        self.assertEqual(list(data["study"]), ["m1-light"])
        self.assertEqual([(x["id"], x["node"]) for x in data["inbox"]], [("a1", "m1-water"), ("a2", "m2-mito")])
        self.assertEqual(data["removed"], [{"id": "m1-gone", "label": "Gone", "parent": "m1-light"}])
        self.assertEqual(data["removedLinks"], [{"from": "m1-water", "to": "m1-calvin", "type": "relates"}])
        self.assertEqual(data["view"], {"layout": "org", "positions": {"m1-water": [4, 5]}, "org": {"positions": {"m1-calvin": [1, 2]}}},
                         "offsets kept; old branch angles dropped; the layout both maps use")
        self.assertNotIn("answered", data, "a new map has nothing to show as changed")
        self.assertNotEqual(data["meta"]["id"], self.plants()["meta"]["id"])

    def test_the_outline_round_trips(self):
        p, c = self.paths()
        data, _ = join.join([(p, self.plants()), (c, self.cells(False))], self.out, "Biology")
        again = dtm.parse_outline(dtm.to_outline(data))
        self.assertEqual([(n["id"], n.get("src")) for n in again["nodes"]], [(n["id"], n.get("src")) for n in data["nodes"]])

    def test_presets(self):
        p, c = self.paths()
        maps = [(p, self.plants()), (c, self.cells())]
        problem = join.preset_problem(maps)
        self.assertIn("different presets", problem)
        self.assertIn("plants.map.html: Generic (generic)", problem)
        self.assertIn("cells.map.html: Study (study)", problem)
        data, report = join.join(maps, self.out, "Biology", preset="study")
        self.assertEqual(data["preset"]["id"], "study")
        by = {n["id"]: n for n in data["nodes"]}
        self.assertEqual(by["m2-mito"]["status"], "understood")
        self.assertIsNone(join.preset_problem([(p, self.plants()), (p, self.plants())]))
        data, report = join.join(maps, self.out, "Biology", preset="meeting")
        self.assertEqual(report["cleared"]["statuses"], {"understood": 1})
        self.assertEqual(report["cleared"]["kinds"], {} if "term" in dtm.load_preset("meeting")["kinds"] else {"term": 1})
        self.assertNotIn("status", {n["id"]: n for n in data["nodes"]}["m2-mito"])

    def test_topic_maps(self):
        p, c = self.paths()
        data, _ = join.join([(p, self.plants()), (c, make(TOPIC))], self.out, "Mixed")
        by = {n["id"]: n for n in data["nodes"]}
        self.assertEqual(by["m2-rome"]["origin"], "claude", "still Claude's in a map with sources")
        self.assertNotIn("origin", by["m1-light"])
        both, _ = join.join([(p, make(TOPIC)), (c, make(TOPIC))], self.out, "Topics")
        self.assertTrue(both["meta"]["topic"])
        self.assertEqual(both["meta"]["sources"], [])

    def test_long_ids_still_fit(self):
        long = "x" * 64
        d = make(f"title: L\n---\n- L\n  - A {{#{long}}}\n  - B {{#{long[:62]}-2}}\n")
        p, _ = self.paths()
        data, _ = join.join([(p, d), (p, d)], self.out, "L")
        ids = [n["id"] for n in data["nodes"]]
        self.assertEqual(len(ids), len(set(ids)))
        self.assertTrue(all(dtm.ID_RE.match(i) for i in ids))


class JoinScript(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp)
        self.a = os.path.join(self.tmp, "a.map.html")
        self.b = os.path.join(self.tmp, "b.map.html")
        dtm.write_text(self.a, dtm.render_page(make(PLANTS)))
        dtm.write_text(self.b, dtm.render_page(make(CELLS)))
        self.out = os.path.join(self.tmp, "both.map.html")

    def run_join(self, *args):
        return subprocess.run([sys.executable, os.path.join(SCRIPTS, "join.py"), *args],
                              capture_output=True, text=True, encoding="utf-8")

    def test_joins_and_leaves_the_maps_alone(self):
        before = dtm.read_text(self.a), dtm.read_text(self.b)
        out = self.run_join(self.a, self.b, "-o", self.out)
        self.assertEqual(out.returncode, 1)
        self.assertIn("different presets", out.stderr)
        self.assertFalse(os.path.exists(self.out))
        out = self.run_join(self.a, self.b, "-o", self.out, "--preset", "study")
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertIn("“Plants · Cells”", out.stdout)
        self.assertIn("- m1-  Plants (a.map.html, 3 items)", out.stdout)
        data = dtm.validate_data(dtm.extract_data(dtm.read_text(self.out)))
        self.assertEqual(data["meta"]["title"], "Plants · Cells")
        self.assertEqual((dtm.read_text(self.a), dtm.read_text(self.b)), before)

    def test_refuses(self):
        self.assertIn("at least two maps", self.run_join(self.a, "-o", self.out).stderr)
        self.assertIn("one of the maps to join", self.run_join(self.a, self.b, "-o", self.a, "--preset", "study").stderr)
        dtm.write_text(self.out, "mine")
        out = self.run_join(self.a, self.b, "-o", self.out, "--preset", "study")
        self.assertIn("already exists", out.stderr)
        self.assertEqual(dtm.read_text(self.out), "mine")
        self.assertEqual(self.run_join(self.a, self.b, "-o", self.out, "--preset", "study", "--force").returncode, 0)
        dtm.write_text(self.b, "<p>not a map</p>")
        out = self.run_join(self.a, self.b, "-o", os.path.join(self.tmp, "x.map.html"))
        self.assertEqual(out.returncode, 1)
        self.assertIn("Can't join", out.stderr)


if __name__ == "__main__":
    unittest.main()
