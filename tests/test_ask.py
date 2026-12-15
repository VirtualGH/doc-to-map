"""Tests for the Ask-Claude inbox: read.py --inbox, the answers file, ask.py and a refresh after it.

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
import merge  # noqa: E402

BASE = """title: Plants
source: notes.md
---
- Plants
  - Light {#light p=2} :: Light becomes energy.
    + In the thylakoids
    - Water {#water} :: Split for electrons.
  - Calvin {#calvin} :: Fixes CO2.
    - Rubisco {#rubisco kind=term} :: The enzyme.
"""

ANSWERS = """// Claude's answers
@a1
- Example: noon {p=3} :: A leaf in full sun.
  + Water is split
  - Even more {kind=example}
  -> #calvin relates :: feeds
@a2
- Not in the source :: The notes don't say why.
"""


def build(inbox=True):
    d = dtm.parse_outline(BASE, today=datetime.date(2026, 11, 23))
    if inbox:
        d["inbox"] = [{"id": "a1", "node": "light", "ask": "Give an example", "at": "2026-12-01"},
                      {"id": "a2", "node": "rubisco", "ask": "Why so slow?", "at": "2026-12-01"},
                      {"id": "a3", "node": "water", "ask": "Break it down", "at": "2026-12-02"}]
    return dtm.validate_data(d)


def node(d, label):
    return next(n for n in d["nodes"] if n["label"] == label)


def problems(text, data=None):
    with self_raises() as ctx:
        dtm.parse_answers(text, data or build())
    return "\n".join(ctx.problems)


class self_raises:
    def __enter__(self):
        return self

    def __exit__(self, kind, err, tb):
        assert kind is dtm.MapError, f"expected MapError, got {kind}"
        self.problems = err.problems
        return True


class InboxText(unittest.TestCase):
    def test_lists_each_request_with_its_item(self):
        text = dtm.inbox_text(build())
        self.assertIn('Requests to Claude in the doc-to-map map "Plants"', text)
        self.assertIn("Sources: s1 notes.md", text)
        self.assertIn('@a1 · 2026-12-01 · "Give an example"', text)
        self.assertIn("  on: Plants › Light", text)
        self.assertIn("  - Light {#light p=2} :: Light becomes energy.", text)
        self.assertIn("    + In the thylakoids", text)
        self.assertIn("  inside: Water", text)
        self.assertIn("  on: Plants › Calvin › Rubisco", text)

    def test_empty_inbox_and_topic_map(self):
        d = dtm.parse_outline("title: T\n---\n- T\n  - A\n")
        text = dtm.inbox_text(d)
        self.assertIn("none (a topic map: answer from your own knowledge)", text)
        self.assertTrue(text.endswith("No requests: the inbox is empty.\n"))

    def test_read_py_inbox(self):
        tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, tmp)
        page = os.path.join(tmp, "p.map.html")
        dtm.write_text(page, dtm.render_page(build()))
        out = subprocess.run([sys.executable, os.path.join(SCRIPTS, "read.py"), page, "--inbox"],
                             capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertEqual(out.stdout, dtm.inbox_text(dtm.validate_data(dtm.extract_data(dtm.read_text(page)))))


class Answers(unittest.TestCase):
    def test_blocks_become_claudes_items_under_the_asked_item(self):
        data = build()
        answers, links = dtm.parse_answers(ANSWERS, data)
        self.assertEqual(sorted(answers), ["a1", "a2"])
        ex, more = answers["a1"]
        self.assertEqual((ex["parent"], ex["origin"], ex["asked"]), ("light", "claude", "Give an example"))
        self.assertEqual(ex["src"], {"page": 3, "s": "s1"})
        self.assertEqual(ex["list"], ["Water is split"])
        self.assertEqual((more["parent"], more["kind"], more["asked"]), (ex["id"], "example", "Give an example"))
        self.assertEqual(answers["a2"][0]["parent"], "rubisco")
        self.assertEqual([(ln["from"], ln["to"], ln["label"]) for ln in links], [(ex["id"], "calvin", "feeds")])

    def test_apply_adds_them_and_empties_the_answered_requests(self):
        data = build()
        answers, links = dtm.parse_answers(ANSWERS, data)
        new = dtm.apply_answers(data, answers, links, "2026-12-09")
        self.assertEqual([x["id"] for x in new["inbox"]], ["a3"])
        ex = node(new, "Example: noon")
        self.assertEqual(new["answered"], {"at": "2026-12-09", "items": [ex["id"], node(new, "Not in the source")["id"]]})
        self.assertEqual(len({ln["id"] for ln in new["links"]}), len(new["links"]))
        # Answered after what was already inside the asked item.
        self.assertEqual([n["label"] for n in new["nodes"] if n.get("parent") == "light"], ["Water", "Example: noon"])
        self.assertEqual(len(build()["inbox"]), 3, "the map given isn't changed")

    def test_ids_never_clash_with_the_map(self):
        data = build()
        answers, _ = dtm.parse_answers("@a1\n- Water :: Another water.\n@a2\n- Water\n", data)
        made = [answers["a1"][0]["id"], answers["a2"][0]["id"]]
        self.assertEqual(len(set(made) | {n["id"] for n in data["nodes"]}), len(data["nodes"]) + 2)

    def test_mistakes_are_reported_with_line_numbers(self):
        self.assertIn("line 1: answers start with a '@<request id>' line", problems("- Loose item\n@a1\n- A\n"))
        self.assertIn("No answers", problems("// nothing\n"))
        self.assertIn("line 1: @zz isn't a request in the inbox", problems("@zz\n- A\n"))
        self.assertIn("@a1 is answered twice", problems("@a1\n- A\n@a1\n- B\n"))
        self.assertIn("@a1 has no items", problems("@a1\n\n@a2\n- B\n"))
        self.assertIn("line 2: details go under an item", problems("@a1\n+ loose detail\n- A\n"))
        self.assertIn("line 2: '~' notes are the user's", problems("@a1\n- A\n  ~ my note\n"))
        self.assertIn("origin can't go on an answer", problems("@a1\n- A {origin=user}\n"))
        self.assertIn("asked can't go on an answer", problems('@a1\n- A {asked="x"}\n'))
        self.assertIn("#water is already an item of the map", problems("@a1\n- A {#water}\n"))
        self.assertIn("points to '#nowhere'", problems("@a1\n- A\n  -> #nowhere\n"))
        self.assertIn("unknown kind 'spell'", problems("@a1\n- A {kind=spell}\n"))

    def test_a_topic_map_has_no_anchors(self):
        d = dtm.parse_outline("title: T\n---\n- T\n  - A {#a}\n")
        d["inbox"] = [{"id": "a1", "node": "a", "ask": "more", "at": "2026-12-01"}]
        self.assertIn("a source anchor needs a 'source:' line", problems("@a1\n- B {p=2}\n", d))
        answers, _ = dtm.parse_answers("@a1\n- B :: From what Claude knows.\n", d)
        self.assertEqual(answers["a1"][0]["origin"], "claude")


class Data(unittest.TestCase):
    def test_validation_of_the_inbox_answered_and_asked(self):
        def found(change):
            d = build()
            change(d)
            with self_raises() as ctx:
                dtm.validate_data(d)
            return "\n".join(ctx.problems)

        self.assertIn("node must be an item", found(lambda d: d["inbox"].append(
            {"id": "a9", "node": "gone", "ask": "x", "at": "2026-12-01"})))
        self.assertIn("the id must be unique", found(lambda d: d["inbox"].append(dict(d["inbox"][0]))))
        self.assertIn("at must be a date", found(lambda d: d["inbox"][0].update(at="today")))
        self.assertIn("ask must be text of up to 500", found(lambda d: d["inbox"][0].update(ask="x" * 501)))
        self.assertIn("must be {id, node, ask, at}", found(lambda d: d["inbox"][0].update(extra=1)))
        self.assertIn("answered must be", found(lambda d: d.update(answered={"at": "2026-12-01", "items": ["gone"]})))
        self.assertIn("asked must be one line", found(lambda d: node(d, "Water").update(asked="why")))

    def test_the_outline_keeps_asked_and_rebuilds_to_the_same_data(self):
        data = build()
        answers, links = dtm.parse_answers(ANSWERS, data)
        new = dtm.apply_answers(data, answers, links, "2026-12-09")
        text = dtm.to_outline(new)
        self.assertIn('origin=claude asked="Give an example" p=3', text)
        again = dtm.parse_outline(text)
        self.assertEqual(node(again, "Even more")["asked"], "Give an example")
        self.assertIn("asked= goes only on Claude's answers", "\n".join(
            _parse_problems(BASE.replace("{#water}", '{#water asked="x"}'))))

    def test_the_changes_text_lists_the_requests(self):
        text = dtm.changes_text(build())
        self.assertIn('Requests to Claude (answer them with /doc-to-map ask):\n- @a1 on #light "Light": "Give an example"', text)


def _parse_problems(text):
    try:
        dtm.parse_outline(text)
    except dtm.MapError as e:
        return e.problems
    return []


class Refresh(unittest.TestCase):
    def setUp(self):
        data = build()
        answers, links = dtm.parse_answers(ANSWERS, data)
        self.map = dtm.apply_answers(data, answers, links, "2026-12-09")

    def test_the_base_leaves_the_answers_out(self):
        base = dtm.base_outline(self.map)
        self.assertNotIn("Example: noon", base)
        self.assertNotIn("asked=", base)
        self.assertNotIn("feeds", base)

    def test_a_refresh_keeps_answers_their_links_and_the_record(self):
        fresh_text = dtm.base_outline(self.map).replace("Fixes CO2.", "Fixes carbon dioxide.")
        reserved = {n["id"] for n in self.map["nodes"]}
        fresh = dtm.parse_outline(fresh_text, reserved=reserved)
        new, _ = merge.merge(self.map, fresh, today=datetime.date(2026, 12, 10))
        ex = node(new, "Example: noon")
        self.assertEqual((ex["parent"], ex["asked"]), ("light", "Give an example"))
        self.assertEqual(node(new, "Even more")["parent"], ex["id"])
        self.assertTrue(any(ln["from"] == ex["id"] and ln["to"] == "calvin" for ln in new["links"]))
        self.assertEqual(new["answered"]["items"], self.map["answered"]["items"])
        self.assertEqual(node(new, "Calvin")["text"], "Fixes carbon dioxide.")

    def test_a_refresh_outline_cant_carry_answers(self):
        fresh = dtm.parse_outline(dtm.base_outline(self.map) + '    - Sneaky {origin=claude asked="Give an example"}\n',
                                  reserved={n["id"] for n in self.map["nodes"]})
        with self_raises() as ctx:
            merge.merge(self.map, fresh, today=datetime.date(2026, 12, 10))
        self.assertIn("asked= can't be in a refresh outline", "\n".join(ctx.problems))


class AskScript(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp)
        self.page = os.path.join(self.tmp, "p.map.html")
        self.answers = os.path.join(self.tmp, "p.answers.txt")
        dtm.write_text(self.page, dtm.render_page(build()))

    def run_ask(self, text, *extra):
        dtm.write_text(self.answers, text)
        return subprocess.run([sys.executable, os.path.join(SCRIPTS, "ask.py"), self.page, self.answers, *extra],
                              capture_output=True, text=True, encoding="utf-8")

    def data(self):
        return dtm.validate_data(dtm.extract_data(dtm.read_text(self.page)))

    def test_adds_the_answers_keeps_a_backup_and_deletes_the_file(self):
        before = dtm.read_text(self.page)
        out = self.run_ask(ANSWERS)
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertIn("Answered 2 of 3 requests in p.map.html: 3 new items by Claude.", out.stdout)
        self.assertIn('- @a1 on “Light”: “Example: noon”', out.stdout)
        self.assertIn("Still in the inbox: 1 request without an answer.", out.stdout)
        self.assertEqual(dtm.read_text(self.page + ".bak"), before)
        self.assertFalse(os.path.exists(self.answers))
        d = self.data()
        self.assertEqual([x["id"] for x in d["inbox"]], ["a3"])
        self.assertEqual(len(d["answered"]["items"]), 2)

    def test_mistakes_change_nothing(self):
        before = dtm.read_text(self.page)
        out = self.run_ask("@a1\n- A {#water}\n")
        self.assertEqual(out.returncode, 1)
        self.assertIn("The answers weren't added. Fix these and run again:", out.stderr)
        self.assertIn("#water is already an item of the map", out.stderr)
        self.assertEqual(dtm.read_text(self.page), before)
        self.assertTrue(os.path.exists(self.answers))
        self.assertFalse(os.path.exists(self.page + ".bak"))

    def test_dry_run_writes_nothing(self):
        before = dtm.read_text(self.page)
        out = self.run_ask(ANSWERS, "--dry-run")
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertIn("Would answer 2 of 3 requests", out.stdout)
        self.assertEqual(dtm.read_text(self.page), before)
        self.assertTrue(os.path.exists(self.answers))


if __name__ == "__main__":
    unittest.main()
