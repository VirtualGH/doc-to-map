"""Tests for fetch.py (web pages and doc sites) and web sources in maps.

A small site is served from a temporary folder on 127.0.0.1, so nothing leaves the machine.
Run from the repo root: python -m unittest discover -s tests
"""
import functools
import http.server
import json
import os
import subprocess
import sys
import tempfile
import threading
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPTS = os.path.join(ROOT, "plugins", "doc-to-map", "skills", "doc-to-map", "scripts")
sys.path.insert(0, SCRIPTS)
import dtm  # noqa: E402
import fetch  # noqa: E402

PAGE = """<!DOCTYPE html><html><head><meta charset="utf-8"><title>Ownership - The Book</title>
<style>body { color: red }</style><script>var x = "<p>not text</p>";</script></head>
<body>
<header><a href="/">Home</a> <span>Site header</span></header>
<nav class="sidebar"><ul><li><a href="a.html">A</a></li><li><a href="b.html">B</a></li></ul></nav>
<main>
<h1><a class="header" href="#ownership">Ownership</a><a class="headerlink" href="#x">¶</a></h1>
<p>Ownership is a set of <strong>rules</strong> that govern how a program manages memory.
<p>Each value has an <code>owner</code>.<sup class="reference">[1]</sup>
<h2 id="rules">The rules</h2>
<ul><li>One owner at a time
  <ul><li>Moved on assignment</li></ul>
<li>Dropped at the end of scope</ul>
<ol><li><p>First step</p></li><li>Second step</li></ol>
<pre><code class="language-rust">fn main() {
    let s = String::from("hi");
}</code></pre>
<table><caption>Sizes</caption><tr><th>Type</th><th>Size</th></tr><tr><td>i32</td><td>4 | bytes</td></tr></table>
<blockquote><p>Quoted advice.</p></blockquote>
<dl><dt>Heap</dt><dd>Memory asked for at run time.</dd></dl>
<img src="x.png" alt="A diagram of the stack">
<div hidden>Hidden text</div><span aria-hidden="true">Decoration</span>
<div>Loose text in a div</div>
</main>
<footer>Copyright footer</footer>
</body></html>
"""

CHAPTER = """<!DOCTYPE html><html><head><title>{title}</title></head><body>
<nav id="mdbook-sidebar" class="sidebar" aria-label="Table of contents">
<mdbook-sidebar-scrollbox></mdbook-sidebar-scrollbox>
<noscript><iframe class="sidebar-iframe-outer" src="toc.html"></iframe></noscript></nav>
<main><h1>{title}</h1><p>{text}</p></main>
<nav class="nav-wrapper" aria-label="Page navigation"><a href="ch2.html">Next</a></nav>
</body></html>"""

TOC = """<!DOCTYPE html><html><head><title>toc</title></head><body>
<ol class="chapter">
<li class="chapter-item"><a href="ch1.html" target="_parent"><strong aria-hidden="true">1.</strong> Getting started</a></li>
<li><ol class="section"><li class="chapter-item"><a href="ch1-1.html" target="_parent">Install</a></li></ol></li>
<li class="chapter-item"><a href="ch2.html" target="_parent">Ownership</a></li>
<li><ol class="section"><li class="chapter-item"><a href="ch2-1.html" target="_parent">Borrowing</a></li></ol></li>
<li class="chapter-item"><a href="ch3.html" target="_parent">Structs</a></li>
<li class="chapter-item"><a href="https://elsewhere.example/x.html">Off site</a></li>
<li class="chapter-item"><a href="../other/page.html">Outside the book</a></li>
<li class="chapter-item"><a href="print.css">A stylesheet</a></li>
</ol></body></html>"""


def site_files(ch2_text="Every value has one owner."):
    first = CHAPTER.format(title="Getting started", text="Rust is fast.")
    return {
        "book/index.html": first,  # mdBook's index is a copy of the first chapter
        "book/ch1.html": first,
        "book/ch1-1.html": CHAPTER.format(title="Install", text="Use rustup."),
        "book/ch2.html": CHAPTER.format(title="Ownership", text=ch2_text),
        "book/ch2-1.html": CHAPTER.format(title="Borrowing", text="References borrow."),
        "book/ch3.html": CHAPTER.format(title="Structs", text="Structs group data."),
        "book/toc.html": TOC,
        "book/manual.pdf": "%PDF-1.4 not a page",
        "page/ownership.html": PAGE,
        "private/robots-blocked.html": PAGE,
        "robots.txt": "User-agent: *\nDisallow: /private/\n",
    }


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


class Server:
    def __init__(self, folder):
        handler = functools.partial(Quiet, directory=folder)
        self.httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}/"
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()

    def stop(self):
        self.httpd.shutdown()
        self.httpd.server_close()


def write_files(folder, files):
    for name, text in files.items():
        path = os.path.join(folder, *name.split("/"))
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            f.write(text)


class HtmlTest(unittest.TestCase):
    def test_page_to_text(self):
        title, text, codes = fetch.html_to_text(PAGE)
        self.assertEqual(title, "Ownership - The Book")
        self.assertEqual(codes, 1)
        self.assertEqual(text, "\n".join([
            "# Ownership",
            "",
            "Ownership is a set of rules that govern how a program manages memory.",
            "",
            "Each value has an `owner`.",
            "",
            "## The rules",
            "",
            "- One owner at a time",
            "  - Moved on assignment",
            "- Dropped at the end of scope",
            "",
            "1. First step",
            "2. Second step",
            "",
            "[code: 3 lines]",
            "",
            "Sizes",
            "",
            "| Type | Size |",
            "| i32 | 4 \\| bytes |",
            "",
            "> Quoted advice.",
            "",
            "- Heap",
            "  Memory asked for at run time.",
            "",
            "[image: A diagram of the stack]",
            "",
            "Loose text in a div",
        ]))

    def test_code_kept(self):
        _, text, _ = fetch.html_to_text(PAGE, keep_code=True)
        self.assertIn('```rust\nfn main() {\n    let s = String::from("hi");\n}\n```', text)

    def test_no_main_uses_the_body_without_its_furniture(self):
        html = ("<html><body><header><h1>Site</h1></header><nav><a href='x'>x</a></nav>"
                "<div class='content'><h1>Title</h1><p>Body text.</p></div><footer><p>Foot</p></footer></body></html>")
        self.assertEqual(fetch.html_to_text(html)[1], "# Title\n\nBody text.")

    def test_article_inside_main(self):
        html = ("<main><div class='toc'><a href='#a'>A</a></div><article><header><h1>Doc</h1></header>"
                "<p>Text.</p></article><div class='pagination-nav'><a href='n'>Next</a></div></main>")
        self.assertEqual(fetch.html_to_text(html)[1], "# Doc\n\nText.")

    def test_toc_from_a_menu(self):
        doc = fetch.parse_html(TOC)
        base = "http://h/book/"
        entries = fetch.toc_entries(doc, base + "toc.html", base)
        self.assertEqual(entries, [(base + "ch1.html", "Getting started", 0),
                                   (base + "ch1-1.html", "Install", 1),
                                   (base + "ch2.html", "Ownership", 0),
                                   (base + "ch2-1.html", "Borrowing", 1),
                                   (base + "ch3.html", "Structs", 0)])

    def test_names_and_paths(self):
        self.assertEqual(fetch.default_name("https://doc.rust-lang.org/book/"), "book")
        self.assertEqual(fetch.default_name("https://x.org/docs/index.html"), "docs")
        self.assertEqual(fetch.default_name("https://en.wikipedia.org/wiki/Water_cycle"), "Water_cycle")
        self.assertEqual(fetch.default_name("https://example.com"), "example.com")
        self.assertEqual(fetch.base_of("https://x.org/book/ch1.html"), "https://x.org/book/")
        self.assertEqual(fetch.rel_path("https://x.org/book/ch1.html", "https://x.org/book/"), "ch1.html")
        self.assertEqual(fetch.rel_path("https://x.org/book/", "https://x.org/book/"), ".")


class FetchCliTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.web = os.path.join(self.tmp.name, "web")
        self.out = os.path.join(self.tmp.name, "out")
        write_files(self.web, site_files())
        self.server = Server(self.web)

    def tearDown(self):
        self.server.stop()
        self.tmp.cleanup()

    def run_script(self, name, *args):
        env = dict(os.environ, NO_PROXY="127.0.0.1,localhost", no_proxy="127.0.0.1,localhost")
        return subprocess.run([sys.executable, os.path.join(SCRIPTS, name), *args], capture_output=True,
                              text=True, encoding="utf-8", env=env)

    def fetch(self, *args):
        return self.run_script("fetch.py", *args, "--delay", "0")

    def files(self):
        return sorted(os.listdir(self.out)) if os.path.isdir(self.out) else []

    def test_one_page(self):
        url = self.server.url + "page/ownership.html"
        r = self.fetch(url, "--out", self.out)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertTrue(r.stdout.startswith("# Ownership\n"))
        self.assertIn(f"source: {url}\n", r.stdout)
        self.assertIn(f"Outline: {os.path.join(self.out, 'ownership.outline.txt')}", r.stdout)
        self.assertIn("1 code block left out; add --code", r.stdout)
        self.assertEqual(self.files(), ["ownership.dtm-extract.json"])
        with open(os.path.join(self.out, "ownership.dtm-extract.json"), encoding="utf-8") as f:
            rec = json.load(f)
        self.assertEqual(rec["url"], url)
        self.assertRegex(rec["sha256"], r"^[0-9a-f]{16}$")

        r = self.fetch(url, "--out", self.out, "--max-chars", "100")
        self.assertIn("The text is long", r.stdout)
        self.assertIn("ownership.dtm-extract.md", self.files())

    def test_refusals(self):
        r = self.fetch(self.server.url + "private/robots-blocked.html", "--out", self.out)
        self.assertEqual(r.returncode, 1)
        self.assertIn("robots.txt", r.stderr)
        r = self.fetch(self.server.url + "book/manual.pdf", "--out", self.out)
        self.assertEqual(r.returncode, 1)
        self.assertIn("not a web page: download it", r.stderr)
        r = self.fetch(self.server.url + "book/missing.html", "--out", self.out)
        self.assertEqual(r.returncode, 1)
        self.assertIn("404", r.stderr)
        r = self.fetch("ftp://x/y", "--out", self.out)
        self.assertEqual(r.returncode, 2)
        self.assertEqual(self.files(), [])

    def test_site(self):
        start = self.server.url + "book/"
        r = self.fetch(start, "--site", "--out", self.out, "--name", "rust")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("5 pages, about", r.stdout)
        self.assertIn("- Getting started · url=ch1.html · 001", r.stdout)
        self.assertIn("  - Install · url=ch1-1.html · 002", r.stdout)
        self.assertIn("- Ownership · url=ch2.html · 003", r.stdout)
        self.assertIn("  - Borrowing · url=ch2-1.html · 004", r.stdout)
        self.assertNotIn("Off site", r.stdout)
        self.assertNotIn("Outside the book", r.stdout)
        self.assertEqual(self.files(), [f"rust.dtm-extract-00{i}.md" for i in range(1, 6)] +
                         ["rust.dtm-extract.json", "rust.dtm-extract.md"])
        with open(os.path.join(self.out, "rust.dtm-extract-003.md"), encoding="utf-8") as f:
            self.assertEqual(f.read(), "# Ownership\nurl=ch2.html\n\n# Ownership\n\nEvery value has one owner.\n")
        with open(os.path.join(self.out, "rust.dtm-extract.json"), encoding="utf-8") as f:
            rec = json.load(f)
        self.assertEqual(sorted(rec["pages"]), ["ch1-1.html", "ch1.html", "ch2-1.html", "ch2.html", "ch3.html"])

        r = self.fetch(start, "--site", "--out", os.path.join(self.tmp.name, "few"), "--max-pages", "4")
        self.assertEqual(r.returncode, 2)
        self.assertIn("lists 5 pages, more than --max-pages 4", r.stderr)
        self.assertIn("- Getting started · " + start + "ch1.html", r.stderr)

        r = self.fetch(start + "ch2.html", "--out", os.path.join(self.tmp.name, "one"))
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertNotIn("--site", r.stdout, "a menu of 5 pages is too small to suggest --site")

    def test_web_source_through_build_refresh_and_join(self):
        start = self.server.url + "book/"
        self.assertEqual(self.fetch(start, "--site", "--out", self.out, "--name", "rust").returncode, 0)
        outline = os.path.join(self.out, "rust.outline.txt")
        with open(outline, "w", encoding="utf-8") as f:
            f.write(f"title: Rust\nsource: {start}\n---\n- Rust\n"
                    "  - Getting started {url=ch1.html h=\"Getting started\"} :: Rust is fast.\n"
                    "  - Ownership {#own url=ch2.html} :: One owner.\n")
        r = self.run_script("build.py", outline)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(self.files(), ["rust.map.html"], "the build deletes what fetch.py wrote")
        page = os.path.join(self.out, "rust.map.html")
        data = dtm.extract_data(dtm.read_text(page))
        source = data["meta"]["sources"][0]
        self.assertEqual((source["name"], source["type"]), (start, "web"))
        self.assertEqual(len(source["pages"]), 5)
        own = next(n for n in data["nodes"] if n["id"] == "own")
        self.assertEqual(own["src"], {"s": "s1", "url": "ch2.html"})

        r = self.run_script("read.py", page, "--base")
        self.assertIn(f"// source {start}: a web page: fetch it again with fetch.py --map", r.stdout)
        self.assertIn('url=ch1.html h="Getting started"} :: Rust is fast.', r.stdout)

        # rebuilt from its outline without fetching: the hashes stay
        self.assertEqual(self.run_script("read.py", page, "-o", outline).returncode, 0)
        self.assertEqual(self.run_script("build.py", outline, "--force").returncode, 0)
        self.assertEqual(dtm.extract_data(dtm.read_text(page))["meta"]["sources"][0], source)

        # nothing changed: says so and cleans up
        r = self.fetch("--map", page)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("Unchanged since the build.", r.stdout)
        self.assertEqual(self.files(), ["rust.map.html"])

        # one page changed: names it; the merge stores the new hashes and deletes the files
        write_files(self.web, {"book/ch2.html": CHAPTER.format(title="Ownership", text="Values move.")})
        r = self.fetch("--map", page)
        self.assertIn("Changed: ch2.html (003)", r.stdout)
        self.assertNotIn("New:", r.stdout)
        self.assertIn("rust.dtm-extract-003.md", self.files())
        self.assertEqual(self.run_script("read.py", page, "--base", "-o", outline).returncode, 0)
        r = self.run_script("merge.py", page, outline)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(self.files(), ["rust.map.html", "rust.map.html.bak"])
        after = dtm.extract_data(dtm.read_text(page))["meta"]["sources"][0]
        self.assertNotEqual(after["pages"]["ch2.html"], source["pages"]["ch2.html"])
        self.assertEqual(after["pages"]["ch1.html"], source["pages"]["ch1.html"])

        joined = os.path.join(self.tmp.name, "elsewhere", "joined.map.html")
        os.makedirs(os.path.dirname(joined))
        other = os.path.join(self.out, "other.map.html")
        with open(os.path.join(self.out, "other.outline.txt"), "w", encoding="utf-8") as f:
            f.write("title: Other\nsource: notes.md\n---\n- Other\n  - A {line=1}\n")
        self.assertEqual(self.run_script("build.py", os.path.join(self.out, "other.outline.txt")).returncode, 0)
        r = self.run_script("join.py", page, other, "-o", joined)
        self.assertEqual(r.returncode, 0, r.stderr)
        names = [s["name"] for s in dtm.extract_data(dtm.read_text(joined))["meta"]["sources"]]
        self.assertEqual(names, [start, "../out/notes.md"])


class WebAnchorTest(unittest.TestCase):
    def problems(self, text):
        try:
            dtm.parse_outline(text)
        except dtm.MapError as e:
            return e.problems
        return []

    def test_url_anchor_rules(self):
        self.assertEqual(self.problems("title: T\nsource: https://x.org/book/\n---\n- R\n  - A {url=ch1.html}\n"), [])
        self.assertIn("line 5: url= goes only with a web source (a 'source:' line with an http(s) address).",
                      self.problems("title: T\nsource: notes.md\n---\n- R\n  - A {url=ch1.html}\n"))
        self.assertIn("line 5: url= takes the page's path as fetch.py gives it, such as url=ch04-01.html.",
                      self.problems("title: T\nsource: https://x.org/\n---\n- R\n  - A {url=javascript:alert(1)}\n"))

    def test_web_type(self):
        data = dtm.parse_outline("title: T\nsource: HTTPS://x.org/a.html\nsource: a.html\n---\n- R\n")
        self.assertEqual([s["type"] for s in data["meta"]["sources"]], ["web", "html"])


if __name__ == "__main__":
    unittest.main()
