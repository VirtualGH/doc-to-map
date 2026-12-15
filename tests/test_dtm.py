"""Tests for the outline format, the data checks, the page and the command-line scripts.

Run from the repo root: python -m unittest discover -s tests
"""
import datetime
import json
import os
import re
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPTS = os.path.join(ROOT, "plugins", "doc-to-map", "skills", "doc-to-map", "scripts")
sys.path.insert(0, SCRIPTS)
import dtm  # noqa: E402

TODAY = datetime.date(2026, 11, 23)

OUTLINE = """title: Test map
subtitle: For the tests
source: notes.pdf
source: slides.pptx
lang: en
focus: only the basics
---
- Root :: What the map is about.
  = Kind: test
  - Branch A {p=2} :: First branch.
    > A second paragraph.
    - Item A1 {#a1 kind=task status=todo tags=exam,hard} :: Do this.
      + first point
      + second point
      - Deep A1x {h="Some heading" line=10-12} :: Third level.
        -> #b1 depends-on :: needs B1
  - Branch B {left c4 closed}
    - Item B1 {#b1 src=s2 p=5 origin=claude kind=question} :: A gap.
      -> #a1
"""


def parse(text=OUTLINE):
    return dtm.parse_outline(text, today=TODAY)


def errors(text):
    try:
        parse(text)
    except dtm.MapError as e:
        return e.problems
    raise AssertionError("expected MapError, the outline was accepted")


class OutlineTest(unittest.TestCase):
    def test_structure(self):
        data = parse()
        nodes = {n["id"]: n for n in data["nodes"]}
        self.assertEqual([n["id"] for n in data["nodes"]],
                         ["root", "branch-a", "a1", "deep-a1x", "branch-b", "b1"])
        self.assertIsNone(nodes["root"]["parent"])
        self.assertEqual(nodes["deep-a1x"]["parent"], "a1")
        self.assertEqual(nodes["branch-a"]["text"], "First branch.\nA second paragraph.")
        self.assertEqual(nodes["root"]["facts"], [["Kind", "test"]])
        self.assertEqual(nodes["a1"]["list"], ["first point", "second point"])
        self.assertEqual(nodes["a1"]["tags"], ["exam", "hard"])
        self.assertEqual((nodes["a1"]["kind"], nodes["a1"]["status"]), ("task", "todo"))
        self.assertEqual(nodes["deep-a1x"]["src"], {"heading": "Some heading", "line": "10-12", "s": "s1"})
        self.assertEqual(nodes["b1"]["src"], {"s": "s2", "page": 5})
        self.assertEqual(nodes["b1"]["origin"], "claude")
        self.assertTrue(nodes["branch-b"]["closed"])
        self.assertEqual((nodes["branch-b"]["side"], nodes["branch-b"]["color"]), ("left", 4))
        self.assertEqual(data["links"], [
            {"id": "l1", "from": "deep-a1x", "to": "b1", "type": "depends-on", "label": "needs B1"},
            {"id": "l2", "from": "b1", "to": "a1", "type": "relates"},
        ])

    def test_meta(self):
        meta = parse()["meta"]
        self.assertEqual(meta["title"], "Test map")
        self.assertEqual(meta["built"], "2026-11-23")
        self.assertEqual([s["id"] for s in meta["sources"]], ["s1", "s2"])
        self.assertEqual(meta["sources"][1]["type"], "pptx")
        self.assertFalse(meta["topic"])
        self.assertTrue(meta["credit"])
        self.assertEqual(meta["focus"], "only the basics")

    def test_round_trip(self):
        data = parse()
        again = parse(dtm.to_outline(data))
        self.assertEqual(again["nodes"], data["nodes"])
        self.assertEqual(again["links"], data["links"])
        self.assertEqual(again["meta"], data["meta"])

    def test_item_colours_round_trip(self):
        data = parse("title: T\n---\n- R\n  - A {c2}\n    - A1 {c5}\n    - A2\n")
        self.assertEqual([n.get("color") for n in data["nodes"]], [None, 2, 5, None])
        self.assertIn("- A1 {#a1 c5}", dtm.to_outline(data))
        self.assertEqual(parse(dtm.to_outline(data))["nodes"], data["nodes"])
        data["nodes"][0]["color"] = 3
        with self.assertRaises(dtm.MapError) as cm:
            dtm.validate_data(data)
        self.assertIn("the root has no colour", str(cm.exception))

    def test_round_trip_awkward_text(self):
        text = ('title: T\nsource: a.md\n---\n'
                '- Root {h="He said \\"hi\\" {there}"} :: x :: y\n'
                '  - Label ending in } {#x} :: a\n    >\n    > b\n')
        data = parse(text)
        self.assertEqual(data["nodes"][0]["src"]["heading"], 'He said "hi" {there}')
        self.assertEqual(data["nodes"][0]["text"], "x :: y")
        self.assertEqual(data["nodes"][1]["label"], "Label ending in }")
        self.assertEqual(data["nodes"][1]["text"], "a\n\nb")
        self.assertEqual(parse(dtm.to_outline(data))["nodes"], data["nodes"])

    def test_generated_ids_are_unique_and_ascii(self):
        text = "title: T\nsource: a.md\n---\n- Città\n  - Città\n  - Città\n  - 光合作用\n"
        self.assertEqual([n["id"] for n in parse(text)["nodes"]], ["citta", "citta-2", "citta-3", "n"])

    def test_topic_map(self):
        data = parse("title: The French Revolution\n---\n- French Revolution\n  - Causes\n")
        self.assertTrue(data["meta"]["topic"])
        self.assertEqual({n["origin"] for n in data["nodes"]}, {"claude"})
        self.assertNotIn("origin=", dtm.to_outline(data))

    def test_credit_off(self):
        data = parse("title: T\ncredit: no\n---\n- Root\n")
        self.assertFalse(data["meta"]["credit"])
        self.assertIn("credit: no", dtm.to_outline(data))

    def test_link_flags_round_trip(self):
        text = OUTLINE.replace("        -> #b1 depends-on :: needs B1\n",
                               "        -> #b1 depends-on :: needs B1\n        -> #a1 supports suggested :: maybe\n")
        text = text.replace("      -> #a1\n", "      -> #a1 relates user\n")
        data = parse(text)
        self.assertEqual(data["links"], [
            {"id": "l1", "from": "deep-a1x", "to": "b1", "type": "depends-on", "label": "needs B1"},
            {"id": "l2", "from": "deep-a1x", "to": "a1", "type": "supports", "label": "maybe", "suggested": True},
            {"id": "l3", "from": "b1", "to": "a1", "type": "relates", "origin": "user"}])
        out = dtm.to_outline(data)
        self.assertIn("-> #a1 supports suggested :: maybe\n", out)
        self.assertIn("-> #a1 relates user\n", out)
        self.assertEqual(parse(out)["links"], data["links"])
        self.assertIn("3 links (1 suggested)", dtm.summary(data))

    def test_layout_line(self):
        data = parse(OUTLINE.replace("focus: only the basics\n", "focus: only the basics\nlayout: Around\n"))
        self.assertEqual(data["view"], {"layout": "around"})
        dtm.validate_data(data)
        text = dtm.to_outline(data)
        self.assertIn("\nlayout: around\n", text)
        self.assertEqual(parse(text)["view"], data["view"])
        self.assertEqual(parse()["view"], {})
        self.assertNotIn("layout:", dtm.to_outline(parse()), "Two sides is the default")

    def test_sides_balance_in_order(self):
        text = "title: T\n---\n- R\n" + "".join(f"  - B{i}\n    - x{i}\n" for i in range(4))
        sides = [n["side"] for n in parse(text)["nodes"] if n["parent"] == "r"]
        self.assertEqual(sides, ["right", "right", "left", "left"])

    def test_notes_round_trip(self):
        text = ("title: T\nsource: a.md\n---\n- Root\n  - A {edited=label,parent origin=source} :: From the source.\n"
                "    ~ My own note\n    ~\n    ~ second paragraph\n    -> #b\n  - B {#b}\n")
        data = parse(text)
        a = data["nodes"][1]
        self.assertEqual(a["notes"], "My own note\n\nsecond paragraph")
        self.assertEqual(a["edited"], ["label", "parent"])
        out = dtm.to_outline(data)
        self.assertIn("    ~ My own note\n    ~\n    ~ second paragraph\n    -> #b\n", out)
        self.assertEqual(parse(out)["nodes"], data["nodes"])

    def test_stale_and_order_round_trip(self):
        text = "title: T\nsource: a.md\n---\n- Root {edited=order}\n  - A {stale origin=source}\n  - B\n"
        data = parse(text)
        self.assertTrue(data["nodes"][1]["stale"])
        self.assertEqual(data["nodes"][0]["edited"], ["order"])
        self.assertEqual(parse(dtm.to_outline(data))["nodes"], data["nodes"])

    def test_made_up_ids_avoid_reserved_ones(self):
        text = "title: T\n---\n- Root\n  - A\n  - A {#a}\n"
        self.assertEqual([n["id"] for n in dtm.parse_outline(text, reserved={"root", "a"})["nodes"]],
                         ["root-2", "a-2", "a"])

    def test_colours_skip_taken_ones(self):
        text = "title: T\n---\n- R\n  - A {c1}\n  - B\n  - C\n"
        colours = [n["color"] for n in parse(text)["nodes"] if n["parent"] == "r"]
        self.assertEqual(colours, [1, 2, 3])


class OutlineErrorTest(unittest.TestCase):
    def assertProblem(self, text, *fragments):
        found = "\n".join(errors(text))
        for f in fragments:
            self.assertIn(f, found)

    def test_missing_separator(self):
        self.assertProblem("title: T\n- Root\n", "line 2", "'---'")

    def test_missing_title(self):
        self.assertProblem("source: a.md\n---\n- Root\n", "title")

    def test_two_roots(self):
        self.assertProblem("title: T\n---\n- A\n- B\n", "line 4", "one top-level node")

    def test_unknown_attribute_kind_status(self):
        self.assertProblem("title: T\n---\n- R\n  - A {bold}\n  - B {kind=chapter}\n  - C {status=maybe}\n",
                           "line 4: unknown attribute 'bold'", "line 5: unknown kind 'chapter'",
                           "line 6: unknown status 'maybe'")

    def test_bad_links(self):
        self.assertProblem("title: T\n---\n- R\n  - A {#a}\n    -> #nope\n    -> #a\n  - B\n    -> #a causes\n",
                           "line 5", "#nope", "line 6: a node can't link to itself",
                           "line 8: unknown link type 'causes'")

    def test_detail_outside_node_and_unknown_line(self):
        self.assertProblem("title: T\n---\n+ orphan\n- R\n  * star\n", "line 3", "line 5: unknown line")

    def test_side_only_on_branches(self):
        self.assertProblem("title: T\n---\n- R {left}\n  - A\n    - A1 {right}\n", "line 3", "line 5", "only on branches")

    def test_colour_on_items_but_not_the_root(self):
        self.assertProblem("title: T\n---\n- R {c2}\n  - A\n", "line 3", "the root has no colour")
        self.assertEqual(parse("title: T\n---\n- R\n  - A {c1}\n    - A1 {c3}\n")["nodes"][2]["color"], 3)

    def test_anchor_needs_source(self):
        self.assertProblem("title: T\n---\n- R {p=3}\n", "line 3", "source")

    def test_unknown_source_and_bad_page(self):
        self.assertProblem("title: T\nsource: a.pdf\n---\n- R {src=s3}\n  - A {p=zero}\n", "src=s3", "line 5")

    def test_duplicate_id(self):
        self.assertProblem("title: T\n---\n- R\n  - A {#x}\n  - B {#x}\n", "line 5", "used twice")

    def test_unknown_preset(self):
        self.assertProblem("title: T\npreset: nope\n---\n- R\n", "Unknown preset 'nope'")

    def test_bad_link_flags_and_twin_links(self):
        self.assertProblem("title: T\n---\n- R\n  - A {#a}\n    -> #b supports suggested user\n  - B {#b}\n",
                           "line 5: write a link as")
        self.assertProblem("title: T\n---\n- R\n  - A {#a}\n    -> #b\n  - B {#b}\n    -> #a relates\n",
                           "line 7: the same link is already on line 5")

    def test_unknown_layout(self):
        self.assertProblem("title: T\nlayout: spiral\n---\n- R\n", "layout 'spiral' isn't one of: sides, around")


class DataTest(unittest.TestCase):
    def test_validate_accepts_parsed_data(self):
        dtm.validate_data(parse())

    def test_validate_rejects_bad_data(self):
        data = parse()
        data["nodes"][3]["parent"] = "missing"
        data["nodes"].append({"id": "root", "parent": None, "label": "Again"})
        data["links"].append({"from": "a1", "to": "nowhere"})
        found = "\n".join(self._problems(data))
        for f in ("'missing' doesn't exist", "used twice", "exactly one root", "links[2]"):
            self.assertIn(f, found)

    def test_validate_rejects_loops(self):
        data = parse()
        data["nodes"][1]["parent"] = "a1"
        self.assertIn("loop", "\n".join(self._problems(data)))

    def test_validate_page_fields(self):
        data = parse()
        data["nodes"][2].update(notes="mine", orig={"label": "Old"}, edited=["label"])
        data["removed"] = [{"id": "gone", "label": "Gone"}]
        data["view"] = {"positions": {"a1": [10, -4.5]}}
        dtm.validate_data(data)
        data["nodes"][2]["notes"] = 3
        data["nodes"][2]["orig"] = ["label"]
        data["nodes"][3]["label"] = "Ends with ::"
        data["removed"] = ["gone"]
        data["view"] = {"positions": {"a1": [True, 2]}}
        found = "\n".join(self._problems(data))
        for f in ("notes must be a string", "orig must be an object", "' :: '", "removed must be", "view.positions"):
            self.assertIn(f, found)

    def test_validate_layout_fields(self):
        data = parse()
        data["view"] = {"layout": "around", "positions": {"a1": [1, 2]},
                        "around": {"positions": {"a1": [3, 4]}, "angles": {"branch-a": 30, "branch-b": 212.5}}}
        dtm.validate_data(data)
        data["view"] = {"layout": "spiral", "around": {"positions": {"a1": [3]}, "angles": {"branch-a": "north"}}}
        found = "\n".join(self._problems(data))
        for f in ("view.layout must be one of: sides, around", "view.around.positions", "view.around.angles"):
            self.assertIn(f, found)
        data["view"] = {"around": []}
        self.assertIn("view.around must be an object", "\n".join(self._problems(data)))
        data["view"] = {"layout": "fishbone", "org": {"positions": {"a1": [3, 4]}}, "timeline": {"positions": {"a1": [1, 2]}}}
        dtm.validate_data(data)
        data["view"] = {"layout": "org", "org": {"positions": {"a1": "here"}}, "tree": 3}
        found = "\n".join(self._problems(data))
        self.assertIn("view.org.positions must map node ids", found)
        self.assertIn("view.tree must be an object", found)

    def test_every_layout_line_and_view_trim(self):
        for layout in ("tree", "org", "timeline", "fishbone"):
            data = parse(OUTLINE.replace("title:", f"layout: {layout}\ntitle:", 1))
            self.assertEqual(data["view"], {"layout": layout})
            self.assertIn(f"\nlayout: {layout}\n", dtm.to_outline(data))
        view = dtm.trim_view({"org": {"positions": {"a1": [1, 1], "gone": [2, 2]}}, "tree": {"positions": {"gone": [1, 1]}}},
                             {"a1"}, lambda k: True, set())
        self.assertEqual(view, {"org": {"positions": {"a1": [1, 1]}}})

    def test_validate_link_fields(self):
        data = parse()
        data["links"][0].update(origin="user", label="fine")
        data["links"][1]["suggested"] = True
        data["removedLinks"] = [{"from": "a1", "to": "b1", "type": "relates", "suggested": True}]
        dtm.validate_data(data)
        data["links"][0]["origin"] = "claude"
        data["links"][1].update(suggested="yes", id="l1", label="two\nlines")
        data["links"].append({"id": "l9", "from": "a1", "to": "a1"})
        data["removedLinks"] = [{"from": "a1"}]
        found = "\n".join(self._problems(data))
        for f in ("origin can only be 'user'", "suggested can only be true", "the id must be unique",
                  "the label must be one line", "its own node", "removedLinks must be"):
            self.assertIn(f, found)
        loaded = parse()
        for ln in loaded["links"]:
            del ln["id"]
        loaded["links"][1]["id"] = "l1"
        dtm.fill_defaults(loaded)
        self.assertEqual([ln["id"] for ln in loaded["links"]], ["l2", "l1"], "missing link ids are filled in")

    def test_carry_over_trims_all_around(self):
        old = parse()
        old["view"] = {"layout": "around", "around": {"positions": {"a1": [3, 4], "gone": [1, 1]},
                                                      "angles": {"branch-a": 30, "branch-b": 200, "gone": 9}}}
        new = parse(OUTLINE.replace("  - Branch B {left c4 closed}\n    - Item B1",
                                    "    - Branch B {#branch-b}\n    - Item B1"))
        new["meta"]["id"] = old["meta"]["id"]
        self.assertTrue(dtm.carry_over(old, new))
        self.assertEqual(new["view"], {"layout": "around", "around": {"positions": {"a1": [3, 4]},
                                                                      "angles": {"branch-a": 30}}},
                         "branch-b is no longer a branch, so it has no angle")
        old["view"] = {"around": {"angles": {"gone": 9}}}
        again = parse()
        again["meta"]["id"] = old["meta"]["id"]
        dtm.carry_over(old, again)
        self.assertEqual(again["view"], {}, "an emptied part of the view goes")

    def test_carry_over_takes_the_outlines_layout(self):
        old = parse()
        old["view"] = {"layout": "around", "around": {"angles": {"branch-a": 30}}}

        def rebuilt(line):
            new = parse(OUTLINE.replace("lang: en\n", "lang: en\n" + line))
            new["meta"]["id"] = old["meta"]["id"]
            self.assertTrue(dtm.carry_over(old, new))
            return new["view"]

        self.assertEqual(rebuilt(""), old["view"], "without a layout line the layout stays")
        self.assertEqual(rebuilt("layout: sides\n"), {"layout": "sides", "around": {"angles": {"branch-a": 30}}},
                         "the line switches back; the angles wait in case the user switches again")
        old["view"] = {"positions": {"a1": [5, 5]}}
        self.assertEqual(rebuilt("layout: around\n"), {"layout": "around", "positions": {"a1": [5, 5]}})

    def test_validate_refresh_fields(self):
        data = parse()
        data["nodes"][2]["stale"] = True
        data["removed"] = [{"id": "gone", "label": "Gone", "parent": "root", "into": "a1"}]
        data["refresh"] = {"at": "2026-11-30", "added": ["a1"], "updated": {"b1": {"text": "old"}}, "dropped": 2}
        dtm.validate_data(data)
        data["nodes"][2]["stale"] = "yes"
        data["removed"][0]["into"] = 3
        data["refresh"]["added"] = "a1"
        found = "\n".join(self._problems(data))
        for f in ("stale must be true or false", "removed must be", "refresh must be"):
            self.assertIn(f, found)

    def test_changes_text_matches_the_page(self):
        fixtures = os.path.join(ROOT, "tests", "fixtures")
        with open(os.path.join(fixtures, "changes.json"), encoding="utf-8") as f:
            data = json.load(f)
        with open(os.path.join(fixtures, "changes.txt"), encoding="utf-8") as f:
            want = f.read()
        dtm.validate_data(data)
        self.assertEqual(dtm.changes_text(data, file="notes.map.html"), want)
        self.assertIn("\nMap id: fixture01\nNot saved yet", dtm.changes_text(data, unsaved=True))
        self.assertTrue(dtm.changes_text(parse()).endswith("\n\nNo changes: the map is as Claude built it.\n"))

    def test_carry_over_keeps_page_state(self):
        old = parse()
        old["nodes"][2].update(edited=["label"], orig={"label": "Old A1", "status": None})
        old["view"] = {"positions": {"a1": [5, 5], "gone": [1, 1]}, "theme": "dark"}
        old["removed"] = [{"id": "gone", "label": "Gone"}, {"id": "b1", "label": "Back again"}]
        old["inbox"] = [{"id": "q1", "node": "a1", "ask": "why", "at": "2026-11-23"},
                        {"id": "q2", "node": "gone", "ask": "x", "at": "2026-11-23"}]
        old["removedLinks"] = [{"from": "a1", "to": "b1", "type": "blocks"}, {"from": "gone", "to": "a1", "type": "relates"}]
        new = parse()
        new["meta"]["id"] = old["meta"]["id"]
        new["nodes"][2]["edited"] = ["label"]
        self.assertTrue(dtm.carry_over(old, new))
        self.assertEqual(new["view"], {"positions": {"a1": [5, 5]}, "theme": "dark"})
        self.assertEqual(new["removed"], [{"id": "gone", "label": "Gone"}])
        self.assertEqual(new["removedLinks"], [{"from": "a1", "to": "b1", "type": "blocks"}])
        self.assertEqual(new["inbox"], [{"id": "q1", "node": "a1", "ask": "why", "at": "2026-11-23"}])
        self.assertEqual(new["nodes"][2]["orig"], {"label": "Old A1"}, "orig only for fields still edited")
        old["refresh"] = {"at": "2026-11-30", "since": "2026-11-23", "added": ["a1", "gone"], "moved": {"gone": "root"}}
        again = parse()
        again["meta"]["id"] = old["meta"]["id"]
        dtm.carry_over(old, again)
        self.assertEqual(again["refresh"], {"at": "2026-11-30", "since": "2026-11-23", "added": ["a1"]})
        other = parse()
        other["meta"]["id"] = "someone-else"
        self.assertFalse(dtm.carry_over(old, other))
        self.assertEqual(other["view"], {})

    def test_validate_rejects_other_json(self):
        self.assertIn("isn't doc-to-map data", self._problems({"nodes": []})[0])

    def _problems(self, data):
        try:
            dtm.validate_data(data)
        except dtm.MapError as e:
            return e.problems
        self.fail("expected MapError")

    def test_warnings(self):
        text = "title: T\n---\n- R\n  - One two three four five six seven eight nine\n" + \
               "".join(f"  - B{i}\n" for i in range(13))
        found = "\n".join(dtm.warnings(parse(text)))
        self.assertIn("9 words", found)
        self.assertIn("14 children", found)


class PageTest(unittest.TestCase):
    def test_page_round_trip_and_script_safety(self):
        data = parse("title: A <b>bold</b> & title\n---\n- Root :: </script><script>alert(1)</script>\n")
        page = dtm.render_page(data)
        self.assertEqual(dtm.extract_data(page), data)
        self.assertEqual(page.lower().count("</script>"), 3, "the presets, the data and the code")
        self.assertIn("<title>A &lt;b&gt;bold&lt;/b&gt; &amp; title</title>", page)
        self.assertNotIn("{{", page)
        self.assertNotIn("/*@", page)
        self.assertIn("Copyright (c) 2026 Andrea Fantini", page)
        self.assertIn('<meta charset="utf-8">', page.encode("utf-8")[:1024].decode("utf-8", "ignore"),
                      "browsers look for the charset in the first 1024 bytes")
        self.assertIn("const Edit = ", page)
        self.assertIn('<style id="dtm-style">', page, "the page finds its own style by this id when it saves")

    def test_page_without_data_block(self):
        with self.assertRaises(dtm.MapError):
            dtm.extract_data("<html></html>")

    def test_page_embeds_the_fonts_with_their_licence(self):
        import base64
        import re
        page = dtm.render_page(parse())
        style = page[page.index('<style id="dtm-style">'):page.index("</style>")]
        fonts = re.findall(r'@font-face \{ font-family: "([^"]+)";.*?url\(data:font/woff2;base64,([A-Za-z0-9+/=]+)\)', style)
        self.assertEqual(sorted({f for f, _ in fonts}), ["Atkinson Hyperlegible Mono", "Atkinson Hyperlegible Next"])
        self.assertEqual(len(fonts), 4, "Latin and Latin Extended of each")
        for _, b64 in fonts:
            self.assertEqual(base64.b64decode(b64)[:4], b"wOF2")
        comment = page[page.index("<!--"):page.index("-->")]
        self.assertIn("The Atkinson Hyperlegible Next Project Authors", comment)
        self.assertIn("The Atkinson Hyperlegible Mono Project Authors", comment)
        self.assertIn("SIL OPEN FONT LICENSE Version 1.1", comment)
        self.assertIn("OTHER DEALINGS IN THE FONT SOFTWARE.", comment, "the whole licence is inside the comment")


CODE_OUTLINE = """title: Code
source: https://doc.rust-lang.org/book/
---
- Rust
  - Method syntax {kind=example url=ch05-03-method-syntax.html} :: Methods go in an `impl` block.
    ```rust
    #[derive(Debug)]
    struct Rectangle {
        width: u32,
    }

    // a comment, not an outline comment
    - not a node
    impl Rectangle {
    \tfn area(&self) -> u32 { self.width }
    }
    ```
    + `&self` borrows the instance
    ````markdown

    Use ``` to fence code.

    ````
  - Plain
    ```
    no language
    ```
"""


class CodeTest(unittest.TestCase):
    def test_fenced_blocks_are_an_items_code(self):
        nodes = {n["id"]: n for n in parse(CODE_OUTLINE)["nodes"]}
        method = nodes["method-syntax"]
        self.assertEqual(method["text"], "Methods go in an `impl` block.")
        self.assertEqual([b["lang"] for b in method["code"]], ["rust", "markdown"])
        self.assertEqual(method["code"][0]["text"],
                         "#[derive(Debug)]\nstruct Rectangle {\n    width: u32,\n}\n\n"
                         "// a comment, not an outline comment\n- not a node\nimpl Rectangle {\n"
                         "\tfn area(&self) -> u32 { self.width }\n}")
        self.assertEqual(method["code"][1]["text"], "Use ``` to fence code.", "blank lines around it go")
        self.assertEqual(method["list"], ["`&self` borrows the instance"], "details after a block still count")
        self.assertEqual(nodes["plain"]["code"], [{"lang": "", "text": "no language"}])
        self.assertEqual(len(nodes), 3, "a '- ' line inside a block isn't a node")

    def test_round_trip(self):
        data = parse(CODE_OUTLINE)
        text = dtm.to_outline(data)
        self.assertIn("    ````markdown\n    Use ``` to fence code.\n    ````\n", text)
        self.assertEqual(parse(text)["nodes"], data["nodes"])
        data["nodes"][1]["code"].append({"lang": "text", "text": "````\n  odd ` and `` \n````"})
        again = parse(dtm.to_outline(data))
        self.assertEqual(again["nodes"][1]["code"][-1]["text"], "````\n  odd ` and ``\n````")

    def test_the_language_tag_keeps_its_first_word(self):
        text = "title: T\n---\n- R\n  ```Rust,ignore\n  x\n  ```\n  ```rust {.numberLines}\n  y\n  ```\n"
        self.assertEqual([b["lang"] for b in parse(text)["nodes"][0]["code"]], ["rust", "rust"])

    def test_problems(self):
        self.assertIn("line 4: the code block that starts here has no closing ``` line.",
                      errors("title: T\n---\n- R\n  ```rust\n  fn x() {}\n"))
        self.assertIn("line 3: this code block must be indented under a node.",
                      errors("title: T\n---\n```\nx\n```\n- R\n"))
        self.assertIn("line 4: the code block is empty.", errors("title: T\n---\n- R\n  ```\n\n  ```\n"))
        self.assertTrue(any("isn't a language name" in p for p in errors("title: T\n---\n- R\n  ```r<b>\n  x\n  ```\n")))
        many = "".join("  ```\n  x\n  ```\n" for _ in range(dtm.CODE_MAX + 1))
        self.assertTrue(any(f"up to {dtm.CODE_MAX} code blocks" in p for p in errors("title: T\n---\n- R\n" + many)))

    def test_validate(self):
        data = parse(CODE_OUTLINE)
        dtm.validate_data(data)
        for bad in ([{"lang": "rust"}], [{"text": " "}], [{"text": "x", "lang": 5}], [{"text": "x", "extra": 1}],
                    {"text": "x"}, ["x"], [{"text": "x", "lang": "a b"}]):
            d = json.loads(json.dumps(data))
            d["nodes"][1]["code"] = bad
            with self.assertRaises(dtm.MapError, msg=repr(bad)):
                dtm.validate_data(d)

    def test_long_blocks_warn(self):
        data = parse(CODE_OUTLINE)
        self.assertEqual([w for w in dtm.warnings(data) if "code block" in w], [])
        data["nodes"][1]["code"][0]["text"] = "\n".join(["x"] * (dtm.CODE_LINES + 1))
        self.assertTrue(any(f"code block of {dtm.CODE_LINES + 1} lines" in w for w in dtm.warnings(data)))

    def test_code_is_never_math(self):
        data = parse("title: T\n---\n- R :: A macro takes `$x:expr`, and `$y` too.\n  ```rust\n  ($x:expr) => { $x }\n  ```\n")
        self.assertFalse(dtm.map_has_math(data))
        self.assertTrue(dtm.map_has_math(parse("title: T\n---\n- R :: `code` then $x$\n")))

    def test_the_study_card_back_shows_the_code(self):
        data = parse(CODE_OUTLINE)
        node = data["nodes"][1]
        back = dtm._card_back(data, node, "t")
        self.assertEqual(back[0], node["text"])
        self.assertEqual(back[1], "```rust")
        self.assertIn("- `&self` borrows the instance", back)

    def test_refresh_reports_changed_code(self):
        self.assertIn("code", dtm.CONTENT)


class MathTest(unittest.TestCase):
    def test_split_math_follows_the_shared_cases(self):
        with open(os.path.join(ROOT, "tests", "fixtures", "math.json"), encoding="utf-8") as f:
            cases = json.load(f)
        for text, want in cases:
            self.assertEqual(dtm.split_math(text), want, text)

    def test_any_text_field_with_a_formula_counts(self):
        base = parse()
        self.assertFalse(dtm.map_has_math(base))
        prices = json.loads(json.dumps(base))
        prices["nodes"][1]["text"] = "From $20,000 to $30,000, or \\$5 each."
        self.assertFalse(dtm.map_has_math(prices), "prices stay text")
        for field, value in (("label", "Area $\\pi r^2$"), ("text", "$$E = mc^2$$"), ("notes", "mine: $x$"),
                             ("list", ["$y$"]), ("facts", [["Rate", "$5\\%$"]]), ("quiz", [["What is $a$?", "b"]])):
            data = json.loads(json.dumps(base))
            data["nodes"][2][field] = value
            self.assertTrue(dtm.map_has_math(data), field)

    def test_only_a_map_with_a_formula_carries_katex(self):
        base = parse()
        plain = dtm.render_page(base)
        self.assertNotIn("Khan Academy", plain)
        self.assertNotIn("font-family:KaTeX_", plain)
        data = json.loads(json.dumps(base))
        data["nodes"][1]["label"] = "Area $\\pi r^2$"
        page = dtm.render_page(data)
        self.assertEqual(dtm.extract_data(page), data)
        self.assertEqual(page.lower().count("</script>"), 3, "KaTeX goes in the page's own script")
        style = page[page.index('<style id="dtm-style">'):page.index("</style>")]
        self.assertNotIn("url(fonts/", style, "every KaTeX font is inlined")
        self.assertEqual(style.count('format("woff2")'), 4 + 20, "Atkinson's 4, KaTeX's 20")
        self.assertNotIn('format("woff")', style)
        self.assertNotIn('format("truetype")', style)
        self.assertLess(style.index("KaTeX_Main"), style.index(".app"), "the page's style comes after KaTeX's")
        script = page[page.index("<script>\n", page.index('id="dtm-data"')):]
        self.assertIn("KaTeX " + dtm.KATEX_VERSION, script)
        self.assertIn("Copyright (c) 2013-2020 Khan Academy and other contributors", script, "KaTeX's licence")
        self.assertLess(script.index("Khan Academy"), script.index("const Core = "))
        extra = len(page.encode("utf-8")) - len(plain.encode("utf-8"))
        self.assertTrue(500_000 < extra < 800_000, extra)


class PresetLanguageTest(unittest.TestCase):
    def test_load_preset_in_the_maps_language(self):
        it = dtm.load_preset("generic", "it-IT")
        self.assertEqual(it["kinds"]["note"], {"label": "Nota", "badge": "NOTA"})
        self.assertEqual(it["statuses"]["doing"], {"label": "In corso", "tone": "partial"})
        en = dtm.load_preset("generic", "pt-BR")
        self.assertEqual(en["kinds"]["note"], {"label": "Note", "badge": "NOTE"}, "a language the preset hasn't gives English")
        self.assertNotIn("it", json.dumps(en["kinds"]["note"]), "the other languages aren't embedded")

    def test_outline_and_rebuild_use_the_maps_language(self):
        data = parse(OUTLINE.replace("lang: en", "lang: it"))
        self.assertEqual(data["preset"]["kinds"]["task"]["label"], "Attività")
        old = dict(data, preset=dtm.load_preset("generic", "en"))  # a map built before the presets spoke Italian
        self.assertEqual(dtm.current_preset(old)["statuses"]["todo"]["label"], "Da fare")
        gone = dict(data, preset=dict(data["preset"], id="no-such-preset"))
        self.assertEqual(dtm.current_preset(gone), gone["preset"], "a preset file that's gone keeps the embedded one")


class PresetsTest(unittest.TestCase):
    TONES = {"todo", "partial", "done", "blocked", "open", "closed"}

    def test_every_preset_is_complete_in_both_languages(self):
        names = dtm.preset_names()
        self.assertEqual(set(names), {"generic", "study", "paper", "meeting", "project", "requirements", "contract", "process"})
        for name in names:
            with open(os.path.join(dtm.PRESET_DIR, name + ".json"), encoding="utf-8") as f:
                raw = json.load(f)
            self.assertEqual(raw["id"], name)
            self.assertTrue(raw.get("guide"), f"{name} has a guide for Claude")
            self.assertTrue(raw.get("it", {}).get("name"), f"{name} has an Italian name")
            self.assertIn("topic", raw["kinds"], f"{name}: every preset has the plain kind")
            for table in ("kinds", "statuses"):
                for key, entry in raw[table].items():
                    self.assertRegex(key, r"^[a-z][a-z0-9-]*$")
                    self.assertTrue(entry["it"]["label"], f"{name}.{table}.{key} has an Italian label")
                    self.assertEqual("badge" in entry, "badge" in entry["it"], f"{name}.{table}.{key}: badge in both")
            for key, entry in raw["statuses"].items():
                self.assertIn(entry["tone"], self.TONES, f"{name}.{key}: a tone the page draws")
            it = dtm.load_preset(name, "it")
            self.assertEqual(it["name"], raw["it"]["name"])
            self.assertNotIn("guide", it, "the guide is for Claude, not embedded in maps")

    def test_an_outline_can_use_a_preset(self):
        data = parse("title: T\npreset: meeting\n---\n- Call\n  - Ship it {kind=action status=todo}\n    = Owner: Ann\n")
        self.assertEqual(data["preset"]["id"], "meeting")
        with self.assertRaises(dtm.MapError) as e:
            parse("title: T\npreset: meeting\n---\n- Call\n  - Ship it {kind=task}\n")
        self.assertIn("unknown kind 'task'", str(e.exception))

    def test_the_page_embeds_every_preset_in_its_language(self):
        page = dtm.render_page(parse(OUTLINE.replace("lang: en", "lang: it")))
        m = re.search(r'<script type="application/json" id="dtm-presets">(.*?)</script>', page, re.S)
        catalogue = json.loads(m.group(1))
        self.assertEqual(list(catalogue)[0], "generic")
        self.assertEqual(set(catalogue), set(dtm.preset_names()))
        self.assertEqual(catalogue["meeting"]["name"], "Riunione")
        self.assertEqual(catalogue["study"]["statuses"]["review"]["label"], "Da ripassare")
        self.assertLess(page.index('id="dtm-presets"'), page.index('id="dtm-data"'), "edit.js pageText keeps this order")

    def test_a_preset_changed_in_the_page(self):
        data = parse()
        data["preset"] = dtm.load_preset("project")
        data["meta"]["presetWas"] = "generic"
        dtm.validate_data(data)
        self.assertIn("Preset changed by the user:\n- from generic to project", dtm.changes_text(data))
        data["meta"]["presetWas"] = "no good!"
        with self.assertRaises(dtm.MapError):
            dtm.validate_data(data)


class MermaidTest(unittest.TestCase):
    def test_labels_are_safe(self):
        text = "title: T\nsource: a.md\n---\n- Root (main)\n  - [Draft] {status=done}\n  - -dash::icon x\n"
        note = dtm.to_mermaid(parse(text))
        self.assertIn("  root((Root main))", note)
        self.assertIn("    ✅ Draft", note)
        self.assertIn("    dash:icon x", note)
        self.assertTrue(note.startswith("Source: a.md · 2026-11-23"))

    def test_same_text_as_the_pages_export(self):
        fixtures = os.path.join(ROOT, "tests", "fixtures")
        with open(os.path.join(fixtures, "mermaid.json"), encoding="utf-8") as f:
            data = json.load(f)
        dtm.validate_data(data)
        with open(os.path.join(fixtures, "mermaid.md"), encoding="utf-8") as f:
            self.assertEqual(dtm.to_mermaid(data), f.read(), "export.js mermaid() is checked against the same file")


class CliTest(unittest.TestCase):
    def run_script(self, name, *args):
        return subprocess.run([sys.executable, os.path.join(SCRIPTS, name), *args],
                              capture_output=True, text=True, encoding="utf-8")

    def test_build_read_rebuild(self):
        with tempfile.TemporaryDirectory() as tmp:
            outline = os.path.join(tmp, "notes.outline.txt")
            with open(outline, "w", encoding="utf-8") as f:
                f.write(OUTLINE)
            r = self.run_script("build.py", outline)
            self.assertEqual(r.returncode, 0, r.stderr)
            page = os.path.join(tmp, "notes.map.html")
            self.assertTrue(os.path.exists(page))
            self.assertFalse(os.path.exists(outline), "the outline should be deleted after a build")
            self.assertIn("6 nodes, 2 branches, 3 levels, 2 links", r.stdout)

            again = self.run_script("build.py", page)
            self.assertEqual(again.returncode, 2)
            self.assertIn("--force", again.stderr)
            self.assertEqual(self.run_script("build.py", page, "--force").returncode, 0)

            out = os.path.join(tmp, "back.outline.txt")
            r = self.run_script("read.py", page, "-o", out)
            self.assertEqual(r.returncode, 0, r.stderr)
            with open(out, encoding="utf-8") as f:
                self.assertEqual(dtm.parse_outline(f.read())["nodes"], parse()["nodes"])
            r = self.run_script("read.py", page, "--json")
            self.assertEqual(json.loads(r.stdout)["format"], "doc-to-map")
            r = self.run_script("read.py", page, "--ids")
            self.assertIn("    a1  Item A1", r.stdout)

    def test_build_from_parts(self):
        head, rest = OUTLINE.split("  - Branch B", 1)
        with tempfile.TemporaryDirectory() as tmp:
            outline = os.path.join(tmp, "notes.outline.txt")
            part = os.path.join(tmp, "notes.outline.part01.txt")
            with open(outline, "w", encoding="utf-8") as f:
                f.write(head)
            with open(part, "w", encoding="utf-8-sig") as f:  # a BOM in a part is fine
                f.write("  - Branch B" + rest.rstrip("\n"))
            r = self.run_script("build.py", outline, part)
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertIn("6 nodes, 2 branches, 3 levels, 2 links", r.stdout)
            self.assertFalse(os.path.exists(outline) or os.path.exists(part), "the parts should be deleted too")
            built = dtm.extract_data(dtm.read_text(os.path.join(tmp, "notes.map.html")))
            self.assertEqual([n["label"] for n in built["nodes"]], [n["label"] for n in parse()["nodes"]])

            # a problem in a part names the part and its own line
            with open(outline, "w", encoding="utf-8") as f:
                f.write(head)
            with open(part, "w", encoding="utf-8") as f:
                f.write("  - Branch B\n    = no colon here\n")
            r = self.run_script("build.py", outline, part, "-o", os.path.join(tmp, "other.map.html"))
            self.assertEqual(r.returncode, 1)
            self.assertIn("notes.outline.part01.txt line 2: write a fact", r.stderr)
            self.assertTrue(os.path.exists(part), "a failed build keeps the parts")

            r = self.run_script("build.py", os.path.join(tmp, "notes.map.html"), part, "--force")
            self.assertEqual(r.returncode, 1)
            self.assertIn("Parts go only with an outline", r.stderr)

    def test_changes_and_carry_over_through_the_scripts(self):
        with tempfile.TemporaryDirectory() as tmp:
            page = os.path.join(tmp, "notes.map.html")
            data = parse()
            nodes = {n["id"]: n for n in data["nodes"]}
            nodes["a1"].update(label="Item A1 renamed", edited=["label"], orig={"label": "Item A1"})
            data["nodes"].append({"id": "u1", "parent": "b1", "label": "Mine", "notes": "note", "origin": "user"})
            data["view"] = {"positions": {"a1": [12, -4]}}
            data["removed"] = [{"id": "c9", "label": "Gone"}]
            dtm.write_text(page, dtm.render_page(data))

            r = self.run_script("read.py", page, "--changes")
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertTrue(r.stdout.startswith('Changes in the doc-to-map map "Test map"\nFile: notes.map.html\n'))
            self.assertIn('- #a1 "Item A1 renamed": label (was "Item A1")', r.stdout)
            self.assertIn('- #u1 "Mine" under #b1 "Item B1"\n  notes: "note"', r.stdout)

            outline = os.path.join(tmp, "notes.outline.txt")
            self.assertEqual(self.run_script("read.py", page, "-o", outline).returncode, 0)
            with open(outline, encoding="utf-8") as f:
                self.assertIn("~ note", f.read())
            r = self.run_script("build.py", outline, "--force")
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertIn("Kept the page state", r.stdout)
            rebuilt = dtm.extract_data(dtm.read_text(page))
            self.assertEqual(rebuilt["view"], {"positions": {"a1": [12, -4]}})
            self.assertEqual(rebuilt["removed"], [{"id": "c9", "label": "Gone"}])
            self.assertEqual({n["id"]: n for n in rebuilt["nodes"]}["a1"]["orig"], {"label": "Item A1"})

    def test_build_reports_problems(self):
        with tempfile.TemporaryDirectory() as tmp:
            outline = os.path.join(tmp, "bad.outline.txt")
            with open(outline, "w", encoding="utf-8") as f:
                f.write("title: T\n---\n- R\n  - A {kind=nope}\n")
            r = self.run_script("build.py", outline)
            self.assertEqual(r.returncode, 1)
            self.assertIn("line 4: unknown kind 'nope'", r.stderr)
            self.assertTrue(os.path.exists(outline), "a failed build keeps the outline")

    def test_mermaid_output(self):
        with tempfile.TemporaryDirectory() as tmp:
            outline = os.path.join(tmp, "n.outline.txt")
            with open(outline, "w", encoding="utf-8") as f:
                f.write(OUTLINE)
            r = self.run_script("build.py", outline, "--mermaid", "--keep-outline")
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertTrue(os.path.exists(os.path.join(tmp, "n.mermaid.md")))
            self.assertTrue(os.path.exists(outline))


if __name__ == "__main__":
    unittest.main()
