"""Tests for the imports: convert.py (OPML and Markdown outlines), and a refresh of an imported map.

Run from the repo root: python -m unittest discover -s tests
"""
import contextlib
import io
import os
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPTS = os.path.join(ROOT, "plugins", "doc-to-map", "skills", "doc-to-map", "scripts")
sys.path.insert(0, SCRIPTS)
import build  # noqa: E402
import convert  # noqa: E402
import dtm  # noqa: E402
import merge  # noqa: E402

OPML = """<?xml version="1.0" encoding="UTF-8"?>
<opml version="2.0"><head><title>Launch &amp; plan</title></head><body>
  <outline text="Goals">
    <outline text="Ship &lt;b&gt;v1&lt;/b&gt; by May" _note="Hard date.&#10;&#10;Second paragraph."/>
    <outline text="Grow to 1k users"/>
  </outline>
  <outline text="Risks :: and issues"><outline text="Set {a, b}"/></outline>
</body></opml>
"""

MD = """---
tags: [plan]
---
# Launch plan
The whole plan.

## Goals
- Ship **v1** by [May](https://example.com)
  - Design review
    Lazy text for the review.
- [x] Pick a name
- [ ] Book the venue

Text for Goals, after the list.

**Budget:** 10k
**Owner:** Ann

```
- not a bullet
# not a heading
```

## Risks
1. Late hiring
2) Rain
"""


def run(*args):
    """convert.main with its output captured -> (exit code, stdout, stderr)."""
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        code = convert.main([str(a) for a in args])
    return code, out.getvalue(), err.getvalue()


class ConvertTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()

    def write(self, name, text):
        path = os.path.join(self.dir, name)
        with open(path, "w", encoding="utf-8", newline="\n") as f:
            f.write(text)
        return path

    def outline(self, name, *args):
        code, out, err = run(self.write(name, OPML if name.endswith(".opml") else MD), *args)
        self.assertEqual(code, 0, err)
        path = os.path.join(self.dir, os.path.splitext(name)[0] + ".outline.txt")
        text = dtm.read_text(path)
        return dtm.parse_outline(text), text, out

    def node(self, data, label):
        return next(n for n in data["nodes"] if n["label"] == label)

    def test_opml_one_top_or_several(self):
        data, text, out = self.outline("plan.opml")
        labels = [n["label"] for n in data["nodes"]]
        self.assertEqual(labels, ["Launch & plan", "Goals", "Ship v1 by May", "Grow to 1k users", "Risks : and issues", "Set (a, b)"],
                         "several tops go under the head's title; HTML, ' :: ' and a closing brace are cleaned")
        self.assertEqual(self.node(data, "Ship v1 by May")["text"], "Hard date.\nSecond paragraph.")
        self.assertEqual(data["meta"]["imported"], "opml")
        self.assertEqual(data["meta"]["sources"][0]["name"], "plan.opml")
        self.assertIn("imported: opml", text)
        self.assertIn("6 items, 3 levels", out)
        self.assertIn("Next: build.py", out)
        one = self.write("one.opml", '<opml version="2.0"><head/><body><outline text="Only"><outline text="Kid"/></outline></body></opml>')
        code, _, err = run(one)
        self.assertEqual(code, 0, err)
        only = dtm.parse_outline(dtm.read_text(os.path.join(self.dir, "one.outline.txt")))
        self.assertEqual([n["label"] for n in only["nodes"]], ["Only", "Kid"], "one top outline is the root")

    def test_long_label_is_cut_and_kept_in_the_text(self):
        long = " ".join(f"word{i}" for i in range(60))
        path = self.write("long.opml", f'<opml version="2.0"><body><outline text="{long}" _note="Note."/></body></opml>')
        self.assertEqual(run(path)[0], 0)
        data = dtm.parse_outline(dtm.read_text(os.path.join(self.dir, "long.outline.txt")))
        root = data["nodes"][0]
        self.assertLessEqual(len(root["label"]), 200)
        self.assertTrue(root["label"].endswith("…"))
        self.assertEqual(root["label"][:-1] + " " + root["text"].split("\n")[0], long)
        self.assertTrue(root["text"].endswith("Note."))

    def test_markdown_code_blocks_and_inline_code(self):
        md = ("# Rust\n## Structs\nUse `struct` and **`impl`**.\n\n- Method\n  ```rust\n  fn area(&self) -> u32 {\n"
              "  \tself.w\n  }\n  ```\n\n```toml,ignore\n[package]\n~~~\n```\n\n~~~~\n```\nnot closed by ```\n~~~~\n")
        code, _, err = run(self.write("rust.md", md))
        self.assertEqual(code, 0, err)
        data = dtm.parse_outline(dtm.read_text(os.path.join(self.dir, "rust.outline.txt")))
        tree = {n["label"]: n for n in data["nodes"]}
        self.assertEqual(tree["Structs"]["text"], "Use `struct` and `impl`.", "inline code keeps its backticks")
        self.assertEqual(tree["Method"]["code"], [{"lang": "rust", "text": "fn area(&self) -> u32 {\n\tself.w\n}"}],
                         "a block indented under a bullet is the bullet's, without the indent")
        self.assertEqual(tree["Structs"]["code"], [{"lang": "toml", "text": "[package]\n~~~"},
                                                   {"lang": "", "text": "```\nnot closed by ```"}],
                         "after a blank line, the heading's; a fence closes only with its own marker")
        self.assertEqual(convert.plain("a `<b>` and *it* `x*y*z`"), "a `<b>` and it `x*y*z`")

    def test_markdown_headings_bullets_text_facts_and_lines(self):
        data, _, _ = self.outline("plan.md")
        tree = {n["label"]: n for n in data["nodes"]}
        parent = lambda label: next(n["label"] for n in data["nodes"] if n["id"] == tree[label]["parent"])  # noqa: E731
        self.assertEqual(data["nodes"][0]["label"], "Launch plan", "the only # heading is the root")
        self.assertEqual(tree["Launch plan"]["text"], "The whole plan.")
        self.assertEqual(parent("Ship v1 by May"), "Goals", "inline formatting and links keep their text")
        self.assertEqual(parent("Design review"), "Ship v1 by May")
        self.assertEqual(tree["Design review"]["text"], "Lazy text for the review.")
        self.assertEqual(tree["Goals"]["text"], "Text for Goals, after the list.", "a paragraph after a list is the heading's")
        self.assertEqual(tree["Goals"]["facts"], [["Budget", "10k"], ["Owner", "Ann"]])
        self.assertEqual([parent("Late hiring"), parent("Rain")], ["Risks", "Risks"], "numbered lists, '.' or ')'")
        self.assertNotIn("not a bullet", tree, "code blocks are skipped")
        self.assertNotIn("tags: [plan]", str(data), "front matter is skipped")
        self.assertEqual(tree["Goals"]["src"], {"s": "s1", "line": "7"})
        self.assertEqual(tree["Rain"]["src"]["line"], "26")
        self.assertEqual(data["meta"]["imported"], "md")

    def test_checkboxes_take_the_presets_words(self):
        data, _, out = self.outline("plan.md")
        self.assertEqual((self.node(data, "Pick a name")["kind"], self.node(data, "Pick a name")["status"]), ("task", "done"))
        self.assertEqual((self.node(data, "Book the venue")["kind"], self.node(data, "Book the venue")["status"]), ("task", "todo"))
        self.assertNotIn("status", self.node(data, "Ship v1 by May"))
        self.assertIn("Checkboxes: 2 items", out)
        meeting, _, _ = self.outline("m.md", "--preset", "meeting")
        self.assertEqual((self.node(meeting, "Pick a name")["kind"], self.node(meeting, "Pick a name")["status"]), ("action", "done"))
        study, _, _ = self.outline("s.md", "--preset", "study", "--lang", "it")
        n = self.node(study, "Book the venue")
        self.assertEqual((n.get("kind"), n["status"]), (None, "review"), "no task kind in study; the status of tone todo")
        self.assertEqual(study["meta"]["lang"], "it")

    def test_several_top_headings_go_under_the_file_name(self):
        path = self.write("two-parts.md", "# One\n- a\n# Two\n- b\n")
        self.assertEqual(run(path)[0], 0)
        data = dtm.parse_outline(dtm.read_text(os.path.join(self.dir, "two-parts.outline.txt")))
        self.assertEqual([n["label"] for n in data["nodes"]], ["two-parts", "One", "a", "Two", "b"])

    def test_refusals(self):
        self.assertEqual(run(self.write("x.docx", "nope"))[0], 1)
        self.assertEqual(run(self.write("bad.opml", "<html><body/></html>"))[0], 1)
        self.assertEqual(run(self.write("broken.opml", "<opml"))[0], 1)
        path = self.write("p.md", MD)
        self.assertEqual(run(path)[0], 0)
        self.assertEqual(run(path)[0], 2, "an outline already there needs --force")
        self.assertEqual(run(path, "--force")[0], 0)

    def test_refresh_keeps_ids_finds_moves_and_leaves_deleted_items_out(self):
        src = self.write("plan.opml", OPML)
        self.assertEqual(run(src)[0], 0)
        outline = os.path.join(self.dir, "plan.outline.txt")
        page = os.path.join(self.dir, "plan.map.html")
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(build.main([outline]), 0)
        old = dtm.extract_data(dtm.read_text(page))
        ids = {n["label"]: n["id"] for n in old["nodes"]}
        # The user deletes "Grow to 1k users" in the page; the source moves "Set (a, b)", adds one item and drops one.
        old["nodes"] = [n for n in old["nodes"] if n["label"] != "Grow to 1k users"]
        old["removed"] = [{"id": ids["Grow to 1k users"], "label": "Grow to 1k users", "parent": ids["Goals"]}]
        dtm.write_text(page, dtm.render_page(old))
        self.write("plan.opml", """<opml version="2.0"><head><title>Launch &amp; plan</title></head><body>
          <outline text="Goals"><outline text="grow to 1K users"/><outline text="Set {a, b}"/><outline text="Hire a designer"/></outline>
          <outline text="Risks :: and issues"/></body></opml>""")
        code, out, err = run(src, "--map", page)
        self.assertEqual(code, 0, err)
        text = dtm.read_text(outline)
        self.assertIn(f"id: {old['meta']['id']}", text)
        self.assertIn(f"- Set (a, b) {{#{ids['Set (a, b)']}}}", text, "moved: the only item with that label")
        self.assertIn(f"- grow to 1K users {{#{ids['Grow to 1k users']}}}", text, "case and spaces don't matter; a deleted item keeps its id")
        self.assertIn("    - Hire a designer\n", text, "a new item has no id")
        self.assertIn("Ids kept for 5 of 6 items", out)
        with contextlib.redirect_stdout(io.StringIO()) as report:
            self.assertEqual(merge.main([page, outline]), 0)
        merged = dtm.extract_data(dtm.read_text(page))
        labels = {n["label"]: n for n in merged["nodes"]}
        self.assertNotIn("grow to 1K users", labels, "the user's delete holds")
        self.assertEqual(labels["Set (a, b)"]["parent"], ids["Goals"])
        self.assertNotIn("Ship v1 by May", labels)
        self.assertIn("Hire a designer", labels)
        self.assertEqual(merged["meta"]["imported"], "opml")
        self.assertIn("1 new", report.getvalue())

    def test_imported_round_trips_and_is_checked(self):
        data, text, _ = self.outline("plan.opml")
        self.assertEqual(dtm.parse_outline(dtm.to_outline(data))["meta"]["imported"], "opml")
        with self.assertRaises(dtm.MapError):
            dtm.parse_outline(text.replace("imported: opml", "imported: xmind"))
        data["meta"]["imported"] = "xmind"
        with self.assertRaises(dtm.MapError):
            dtm.validate_data(data)


if __name__ == "__main__":
    unittest.main()
