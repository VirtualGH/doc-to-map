"""Tests for library.py: the cards, the search index, the shared ideas and the page it writes.

Run from the repo root: python -m unittest discover -s tests
"""
import datetime
import json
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
import library  # noqa: E402

PLANTS = """title: Plants
subtitle: Notes
source: notes.md
preset: study
---
- Plants
  - Light {#light p=2 status=understood} :: Light becomes energy.
    - ATP synthase {#atp} :: Makes ATP.
  - Calvin cycle {#calvin status=review} :: Fixes CO2.
  - Terms
    - Stomata :: Pores in the leaf.
"""

CELLS = """title: Cells
source: lecture.pdf
---
- Cells
  - ATP Synthase! {#synth} :: The same enzyme, another way to write it.
  - Mitochondria :: Where respiration happens.
  - Terms
    - Stómata :: With an accent, to test the match.
"""

LEZIONE = """title: Cellula
lang: it
---
- Cellula
  - Atp synthase
  - Membrana
"""


def save(path, outline, inbox=None):
    d = dtm.parse_outline(outline, today=datetime.date(2026, 12, 1))
    if inbox:
        d["inbox"] = inbox
    os.makedirs(os.path.dirname(path), exist_ok=True)
    dtm.write_text(path, dtm.render_page(dtm.validate_data(d)))


class Library(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp)
        save(os.path.join(self.tmp, "plants.map.html"), PLANTS,
             inbox=[{"id": "a1", "node": "light", "ask": "An example?", "at": "2026-12-02"}])
        save(os.path.join(self.tmp, "week 2", "cells.map.html"), CELLS)
        self.out = os.path.join(self.tmp, "library.html")

    def run_lib(self, *args):
        return subprocess.run([sys.executable, os.path.join(SCRIPTS, "library.py"), *args],
                              capture_output=True, text=True, encoding="utf-8")

    def test_idea_key_ignores_case_accents_and_punctuation(self):
        self.assertEqual(library.idea_key("ATP Synthase!"), "atp synthase")
        self.assertEqual(library.idea_key("Stómata"), library.idea_key("stomata"))
        self.assertEqual(library.idea_key("  CO₂-fixing   (dark) "), library.idea_key("co2 fixing dark"))

    def test_cards_and_search_index(self):
        lib, skipped = library.library(self.tmp, self.out, recursive=True, today=datetime.date(2026, 12, 9))
        self.assertEqual(skipped, [])
        self.assertEqual([m["title"] for m in lib["maps"]], ["Cells", "Plants"])
        cells, plants = lib["maps"]
        self.assertEqual(cells["href"], "week%202/cells.map.html", "relative to the library, escaped for a link")
        self.assertEqual(plants["sources"], ["notes.md"])
        self.assertEqual(plants["items"], 5)
        self.assertEqual(plants["branches"], 3)
        self.assertEqual(plants["tasks"], {"done": 1, "total": 2})
        self.assertEqual(plants["asks"], 1)
        self.assertEqual(plants["preset"], "Study")
        self.assertEqual(cells["preset"], "", "the generic preset isn't shown")
        atp = next(n for n in plants["nodes"] if n[0] == "atp")
        self.assertEqual(atp, ["atp", "ATP synthase", "Light", "Makes ATP."])
        self.assertEqual(lib["built"], "2026-12-09")
        self.assertEqual(lib["title"], os.path.basename(self.tmp))
        self.assertEqual(lib["lang"], "en")

    def test_shared_ideas(self):
        lib, _ = library.library(self.tmp, self.out, recursive=True)
        names = {library.idea_key(x["name"]): x for x in lib["shared"]}
        self.assertEqual(set(names), {"atp synthase", "stomata"}, "'Terms' is too common to count")
        maps = [m["title"] for m in lib["maps"]]
        at = {(maps[mi], nid) for mi, nid, _ in names["atp synthase"]["at"]}
        self.assertEqual(at, {("Plants", "atp"), ("Cells", "synth")})

    def test_only_the_top_folder_without_recursive(self):
        lib, _ = library.library(self.tmp, self.out)
        self.assertEqual([m["title"] for m in lib["maps"]], ["Plants"])
        self.assertEqual(lib["shared"], [])

    def test_italian_when_most_maps_are(self):
        save(os.path.join(self.tmp, "it", "a.map.html"), LEZIONE)
        save(os.path.join(self.tmp, "it", "b.map.html"), LEZIONE.replace("Cellula", "Tessuto"))
        lib, _ = library.library(os.path.join(self.tmp, "it"), self.out)
        self.assertEqual(lib["lang"], "it")

    def test_writes_the_page_and_skips_what_isnt_a_map(self):
        dtm.write_text(os.path.join(self.tmp, "broken.map.html"), "<html>not a map</html>")
        out = self.run_lib(self.tmp, "--recursive", "--title", "Biology </script> 101")
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertIn("Library of 2 maps (9 items, 2 shared ideas)", out.stdout)
        self.assertIn("Skipped", out.stderr)
        self.assertIn("broken.map.html", out.stderr)
        page = dtm.read_text(self.out)
        self.assertIn(dtm.LIBRARY_MARK, page)
        self.assertEqual(page.lower().count("</script"), 2, "the title can't close the data block")
        data = json.loads(page.split('id="dtm-library">', 1)[1].split("</script>", 1)[0])
        self.assertEqual(data["title"], "Biology </script> 101")
        self.assertEqual(len(data["maps"]), 2)
        self.assertIn("<title>Biology &lt;/script&gt; 101</title>", page)
        self.assertNotIn("{{", page)
        self.assertNotIn("/*@", page)

    def test_replaces_only_its_own_page(self):
        self.assertEqual(self.run_lib(self.tmp).returncode, 0)
        self.assertEqual(self.run_lib(self.tmp).returncode, 0, "its own page is replaced")
        mine = os.path.join(self.tmp, "notes.html")
        dtm.write_text(mine, "<p>My notes</p>")
        out = self.run_lib(self.tmp, "-o", mine)
        self.assertEqual(out.returncode, 1)
        self.assertIn("isn't a library made by doc-to-map", out.stderr)
        self.assertEqual(dtm.read_text(mine), "<p>My notes</p>")
        self.assertEqual(self.run_lib(self.tmp, "-o", mine, "--force").returncode, 0)

    def test_no_maps(self):
        empty = os.path.join(self.tmp, "empty")
        os.makedirs(empty)
        out = self.run_lib(empty)
        self.assertEqual(out.returncode, 1)
        self.assertIn("No maps", out.stderr)
        self.assertFalse(os.path.exists(os.path.join(empty, "library.html")))


if __name__ == "__main__":
    unittest.main()
