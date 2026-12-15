"""Fetch a web page, or a whole documentation site, as text for doc-to-map.

A page: its main content as Markdown-like text (headings '#', lists '-', tables '|', quotes '>'),
without menus, scripts or code blocks (--code keeps them). A doc site (--site: mdBook, Sphinx,
MkDocs, Docusaurus and the like): the table of contents from its menu, then every page in it, one
file each, and an index of them in order.

Text longer than --max-chars, a site's pages and a record of the text's hashes are written as
<name>.dtm-extract*; build.py stores the hashes in the map, so a refresh can tell what changed,
and deletes the files, as merge.py does.

Usage: fetch.py <url> [--site] [--out <folder>] [--name <name>] [--max-pages N] [--code] [--max-chars N]
       fetch.py --map <map.html>     fetch a map's web sources again, and say what changed
Exit codes: 0 done, 1 can't fetch, 2 too many pages (the message lists the sections).
"""
import argparse
import hashlib
import json
import os
import re
import socket
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import urllib.robotparser
from html.parser import HTMLParser

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dtm  # noqa: E402

AGENT = "doc-to-map/0.1 (+https://github.com/VirtualGH/doc-to-map)"
TIMEOUT = 30
MAX_BYTES = 10 << 20
MARK = dtm.EXTRACT_MARK
HTML_TYPES = ("text/html", "application/xhtml+xml")
TEXT_TYPES = ("text/plain", "text/markdown", "text/x-markdown")
MIN_TOC = 5                      # pages: fewer, and a menu isn't a table of contents
SITE_HINT = 20                   # pages: from this many, a page's menu suggests --site

VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"}
INLINE = {"a", "abbr", "b", "bdi", "bdo", "big", "br", "cite", "code", "data", "del", "dfn", "em", "font", "i",
          "img", "ins", "kbd", "label", "mark", "nobr", "q", "s", "samp", "small", "span", "strike", "strong",
          "sub", "sup", "time", "tt", "u", "var", "wbr"}
HEADINGS = {"h1", "h2", "h3", "h4", "h5", "h6"}
SKIP_TAGS = {"script", "style", "template", "noscript", "nav", "aside", "form", "button", "svg", "iframe",
             "select", "input", "textarea", "dialog", "object", "embed", "canvas", "video", "audio", "map",
             "head", "title", "meta", "link"}
# Class names of page furniture: heading anchors, menus, edit links, screen-reader copies, footnote marks.
SKIP_CLASSES = {"headerlink", "hash-link", "anchor", "anchor-link", "sr-only", "visually-hidden",
                "screen-reader-text", "skip-link", "boring", "mw-editsection", "mw-jump-link", "navbox",
                "noprint", "catlinks", "printfooter", "reflist", "mw-references-wrap", "reference",
                "mw-indicators", "hatnote"}
SKIP_CLASS_PARTS = {"sidebar", "toc", "tableofcontents", "breadcrumb", "breadcrumbs", "navbar", "pagination"}
NOT_MENUS = {"html", "body", "main", "article", "table", "thead", "tbody", "tr", "td", "th"}
NOT_PAGES = (".css", ".js", ".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp", ".ico", ".pdf", ".zip", ".json",
             ".xml", ".woff", ".woff2", ".ttf", ".mp4", ".mp3")


class FetchError(Exception):
    pass


# ---------------------------------------------------------------- fetching

class Fetcher:
    """One request at a time, `delay` seconds apart, asking each site's robots.txt first."""

    def __init__(self, delay=0.5):
        self.delay, self.last, self.robots = delay, 0.0, {}

    def _get(self, url):
        wait = self.delay - (time.monotonic() - self.last)
        if wait > 0:
            time.sleep(wait)
        req = urllib.request.Request(url, headers={
            "User-Agent": AGENT, "Accept": "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5"})
        try:
            with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
                body = r.read(MAX_BYTES + 1)
                return body, r.geturl(), r.headers.get_content_type(), r.headers.get_content_charset()
        finally:
            self.last = time.monotonic()

    def allowed(self, url):
        p = urllib.parse.urlsplit(url)
        root = f"{p.scheme}://{p.netloc}"
        if root not in self.robots:
            rp = urllib.robotparser.RobotFileParser()
            try:
                body = self._get(root + "/robots.txt")[0]
                rp.parse(body.decode("utf-8", "replace").splitlines())
            except urllib.error.HTTPError as e:
                if e.code in (401, 403):
                    rp.disallow_all = True
                else:
                    rp.allow_all = True
            except (urllib.error.URLError, OSError, ValueError):
                rp.allow_all = True
            self.robots[root] = rp
        rp = self.robots[root]
        if rp.disallow_all or rp.allow_all:
            return rp.allow_all
        # The group for our whole name, else '*' (RFC 9309). RobotFileParser.can_fetch matches names by
        # substring, so a group for a bot called 'DOC' would shut us out of Wikipedia.
        p = urllib.parse.urlparse(urllib.parse.unquote(url))
        path = urllib.parse.quote(urllib.parse.urlunparse(("", "", p.path, p.params, p.query, ""))) or "/"
        for entry in rp.entries:
            if any(ua.lower() == "doc-to-map" for ua in entry.useragents):
                return entry.allowance(path)
        return rp.default_entry.allowance(path) if rp.default_entry else True

    def page(self, url):
        """-> (final url, text, is_html)"""
        if not self.allowed(url):
            raise FetchError(f"The site's robots.txt asks programs not to fetch {url}.")
        try:
            body, final, ctype, charset = self._get(url)
        except urllib.error.HTTPError as e:
            raise FetchError(f"{url}: the server answered {e.code} {e.reason}.")
        except urllib.error.URLError as e:
            raise FetchError(f"Can't reach {url}: {e.reason}.")
        except (socket.timeout, TimeoutError):
            raise FetchError(f"{url} took longer than {TIMEOUT} seconds.")
        except (OSError, ValueError) as e:
            raise FetchError(f"Can't fetch {url}: {e}.")
        if len(body) > MAX_BYTES:
            raise FetchError(f"{url} is over {MAX_BYTES >> 20} MB.")
        if ctype not in HTML_TYPES + TEXT_TYPES:
            raise FetchError(f"{url} is a file ({ctype}), not a web page: download it and map the file.")
        return final, decode(body, charset), ctype in HTML_TYPES


def decode(body, charset):
    if body.startswith(b"\xef\xbb\xbf"):
        return body[3:].decode("utf-8", "replace")
    if not charset:
        m = re.search(rb"""<meta[^>]+charset\s*=\s*["']?([A-Za-z0-9_.:-]+)""", body[:4096], re.I)
        charset = m.group(1).decode("ascii") if m else "utf-8"
    try:
        return body.decode(charset, "replace")
    except LookupError:
        return body.decode("utf-8", "replace")


# ---------------------------------------------------------------- HTML -> tree

class Node:
    __slots__ = ("tag", "attrs", "children", "parent")

    def __init__(self, tag, attrs, parent):
        self.tag, self.attrs, self.children, self.parent = tag, attrs, [], parent


class TreeBuilder(HTMLParser):
    """A forgiving tree: unclosed p, li, dt, dd, tr, td and th close as browsers close them."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.root = Node("#root", {}, None)
        self.cur = self.root

    def _close(self, tags, boundary):
        n = self.cur
        while n is not self.root and n.tag not in boundary:
            if n.tag in tags:
                self.cur = n.parent
                return
            n = n.parent

    def _open(self, tag, attrs):
        attrs = {k.lower(): (v or "") for k, v in attrs}
        if tag not in INLINE:
            n = self.cur
            while n is not self.root and n.tag in INLINE:
                n = n.parent
            if n.tag == "p":
                self.cur = n.parent
        if tag == "li":
            self._close({"li"}, {"ul", "ol", "menu"})
        elif tag in ("dt", "dd"):
            self._close({"dt", "dd"}, {"dl"})
        elif tag == "tr":
            self._close({"tr"}, {"table", "thead", "tbody", "tfoot"})
        elif tag in ("td", "th"):
            self._close({"td", "th"}, {"tr", "table"})
        node = Node(tag, attrs, self.cur)
        self.cur.children.append(node)
        return node

    def handle_starttag(self, tag, attrs):
        node = self._open(tag, attrs)
        if tag not in VOID:
            self.cur = node

    def handle_startendtag(self, tag, attrs):
        self._open(tag, attrs)

    def handle_endtag(self, tag):
        n = self.cur
        while n is not self.root and n.tag != tag:
            n = n.parent
        if n is not self.root:
            self.cur = n.parent

    def handle_data(self, data):
        self.cur.children.append(data)


def parse_html(text):
    b = TreeBuilder()
    b.feed(text)
    b.close()
    return b.root


def walk(node):
    for c in node.children:
        if isinstance(c, Node):
            yield c
            yield from walk(c)


def first(node, tag):
    return next((n for n in walk(node) if n.tag == tag), None)


def classes(node):
    return node.attrs.get("class", "").lower().split()


def skipped(node):
    if node.tag in SKIP_TAGS or "hidden" in node.attrs or node.attrs.get("aria-hidden") == "true":
        return True
    if re.search(r"display\s*:\s*none", node.attrs.get("style", ""), re.I):
        return True
    for c in classes(node):
        if c in SKIP_CLASSES and (c != "reference" or node.tag == "sup"):
            return True
        if SKIP_CLASS_PARTS & set(re.split(r"[-_]", c)):
            return True
    return False


def collapse(text):
    return re.sub(r"\s+", " ", text.replace("​", "").replace("­", "")).strip()


def raw_text(node):
    parts = []

    def go(n):
        for c in n.children:
            if isinstance(c, str):
                parts.append(c)
            elif c.tag == "br":
                parts.append("\n")
            elif not skipped(c):
                go(c)
    go(node)
    return "".join(parts)


def page_title(doc):
    t = first(doc, "title")
    return collapse(raw_text(t)) if t else ""


def content_root(doc):
    """-> (the element with the page's own content, whether it's the whole body)"""
    main = next((n for n in walk(doc) if n.tag == "main" and not skipped(n)), None)
    if main is not None:
        articles = [n for n in walk(main) if n.tag == "article"]
        return (articles[0] if len(articles) == 1 else main), False
    articles = [n for n in walk(doc) if n.tag == "article"]
    if len(articles) == 1:
        return articles[0], False
    role = next((n for n in walk(doc) if n.attrs.get("role") == "main"), None)
    if role is not None:
        return role, False
    return first(doc, "body") or doc, True


# ---------------------------------------------------------------- tree -> text

class Renderer:
    def __init__(self, keep_code, whole_body=False):
        self.out, self.code_blocks = [], 0
        self.keep_code, self.whole_body = keep_code, whole_body

    def lines(self):
        while self.out and self.out[-1] == "":
            self.out.pop()
        return self.out

    def blank(self):
        if self.out and self.out[-1] != "":
            self.out.append("")

    def para(self, text):
        if text:
            self.blank()
            self.out.append(text)

    def inline(self, nodes):
        parts = []

        def go(n):
            if isinstance(n, str):
                parts.append(n)
            elif skipped(n):
                return
            elif n.tag == "br":
                parts.append(" ")
            elif n.tag == "img":
                alt = collapse(n.attrs.get("alt", ""))
                if alt:
                    parts.append(f" [image: {alt}] ")
            elif n.tag == "pre":
                self.code_blocks += 1
                parts.append(f" [code: {plural(code_lines(n), 'line')}] ")
            elif n.tag == "code":
                code = collapse(raw_text(n))
                if code:
                    parts.append(f"`{code}`")
            else:
                block = n.tag not in INLINE
                if block:
                    parts.append(" ")
                for c in n.children:
                    go(c)
                if block:
                    parts.append(" ")
        for n in nodes:
            go(n)
        return collapse("".join(parts))

    def children(self, node):
        run = []
        for c in node.children:
            if isinstance(c, str) or c.tag in INLINE:
                run.append(c)
            else:
                self.para(self.inline(run))
                run = []
                self.block(c)
        self.para(self.inline(run))

    def block(self, node):
        if skipped(node):
            return
        t = node.tag
        if t in ("header", "footer"):
            if t == "header" and not self.whole_body:  # an article's header: its title, not its menus
                for h in [n for n in walk(node) if n.tag in HEADINGS]:
                    self.block(h)
            return
        if t in HEADINGS:
            text = self.inline(node.children)
            if text:
                self.blank()
                self.out += ["#" * int(t[1]) + " " + text, ""]
        elif t == "p":
            self.para(self.inline(node.children))
        elif t in ("ul", "ol", "menu"):
            self.blank()
            self.list(node, 0)
            self.blank()
        elif t == "pre":
            self.code(node)
        elif t == "blockquote":
            sub = Renderer(self.keep_code)
            sub.children(node)
            self.code_blocks += sub.code_blocks
            quoted = [("> " + x) if x else ">" for x in sub.lines()]
            if quoted:
                self.blank()
                self.out += quoted
                self.blank()
        elif t == "table":
            self.table(node)
        elif t == "dl":
            self.blank()
            for c in node.children:
                if isinstance(c, Node) and c.tag in ("dt", "dd") and not skipped(c):
                    text = self.inline(c.children)
                    if text:
                        self.out.append(("- " if c.tag == "dt" else "  ") + text)
            self.blank()
        elif t == "hr":
            pass
        else:
            self.children(node)

    def list(self, node, depth):
        number = 0
        for li in node.children:
            if isinstance(li, str) or skipped(li):
                continue
            if li.tag in ("ul", "ol"):
                self.list(li, depth + 1)
                continue
            if li.tag != "li":
                continue
            number += 1
            run, nested, codes = [], [], []
            for c in li.children:
                if isinstance(c, Node) and c.tag in ("ul", "ol"):
                    nested.append(c)
                elif isinstance(c, Node) and c.tag == "pre" and self.keep_code:
                    codes.append(c)
                else:
                    run.append(c)
            text = self.inline(run)
            if text:
                bullet = f"{number}." if node.tag == "ol" else "-"
                self.out.append("  " * depth + bullet + " " + text)
            for c in codes:
                self.code(c, "  " * (depth + 1))
            for sub in nested:
                self.list(sub, depth + 1 if text else depth)

    def code(self, node, indent=""):
        self.code_blocks += 1
        if not self.keep_code:
            self.blank()
            self.out.append(f"{indent}[code: {plural(code_lines(node), 'line')}]")
            return
        text = raw_text(node).strip("\n")
        lang = ""
        for n in [node] + [c for c in node.children if isinstance(c, Node)]:
            m = next((c for c in classes(n) if c.startswith("language-")), None)
            if m:
                lang = m[len("language-"):]
                break
        self.blank()
        self.out += [indent + "```" + lang] + [indent + x.rstrip() for x in text.split("\n")] + [indent + "```"]
        self.blank()

    def table(self, node):
        caption = next((c for c in node.children if isinstance(c, Node) and c.tag == "caption"), None)
        rows = []
        for tr in walk(node):
            if tr.tag != "tr" or skipped(tr):
                continue
            cells = [self.inline(c.children) for c in tr.children
                     if isinstance(c, Node) and c.tag in ("td", "th") and not skipped(c)]
            if any(cells):
                rows.append("| " + " | ".join(x.replace("|", "\\|") for x in cells) + " |")
        if caption is not None:
            self.para(self.inline(caption.children))
        if rows:
            self.blank()
            self.out += rows
            self.blank()


def plural(n, word):
    return f"{n:,} {word}{'' if n == 1 else 's'}"


def code_lines(node):
    return len(raw_text(node).strip("\n").split("\n"))


def html_to_text(text, keep_code=False):
    """-> (title, text, code blocks found)"""
    doc = parse_html(text)
    root, whole = content_root(doc)
    r = Renderer(keep_code, whole)
    r.block(root)
    return page_title(doc), "\n".join(r.lines()), r.code_blocks


# ---------------------------------------------------------------- doc sites

def base_of(url):
    """The folder of a URL: what a site's pages must sit under."""
    p = urllib.parse.urlsplit(url)
    path = p.path if p.path.endswith("/") else p.path.rsplit("/", 1)[0] + "/"
    return urllib.parse.urlunsplit((p.scheme, p.netloc, path, "", ""))


def in_scope(href, at, base):
    """-> the page's URL without its fragment, if it's a page under `base`; else None."""
    if not href or href.startswith(("#", "mailto:", "javascript:", "tel:")):
        return None
    url = urllib.parse.urldefrag(urllib.parse.urljoin(at, href))[0]
    p, b = urllib.parse.urlsplit(url), urllib.parse.urlsplit(base)
    if p.scheme not in ("http", "https") or p.netloc.lower() != b.netloc.lower() or not p.path.startswith(b.path):
        return None
    if p.path.lower().endswith(NOT_PAGES):
        return None
    return urllib.parse.urlunsplit((p.scheme, p.netloc, p.path or "/", p.query, ""))


def menus(doc, exclude=frozenset()):
    """Elements that look like a site's menu, leaving out those in `exclude` (ids of nodes)."""
    out = []
    for n in walk(doc):
        if id(n) in exclude or n.tag in NOT_MENUS:
            continue
        words = classes(n) + n.attrs.get("id", "").lower().split()
        if n.tag in ("nav", "aside") or n.attrs.get("role") == "navigation" or \
                any(SKIP_CLASS_PARTS & set(re.split(r"[-_]", w)) for w in words):
            out.append(n)
    return out


def toc_entries(menu, at, base):
    """-> [(url, title, depth)] for the links in `menu`, in order, the first of each page."""
    out, seen = [], set()

    def go(n, depth):
        for c in n.children:
            if not isinstance(c, Node):
                continue
            if c.tag == "a":
                url = in_scope(c.attrs.get("href"), at, base)
                if url and url not in seen:
                    seen.add(url)
                    out.append((url, collapse(raw_text(c)), depth))
                continue
            go(c, depth + (c.tag in ("ul", "ol")))
    go(menu, 0)
    if out:
        low = min(d for _, _, d in out)
        out = [(u, t, d - low) for u, t, d in out]
    return out


def find_toc(doc, at, base, fetcher=None, content_too=False):
    """-> [(url, title, depth)]: the menu outside the page's own content with the most pages under
    `base`. A menu with no links but an <iframe> (mdBook's toc.html) is read through the iframe's
    page, when `fetcher` is given. With `content_too`, the content itself is the last resort (a
    contents page whose list of chapters is its text)."""
    root, whole = content_root(doc)
    inside = frozenset() if whole else frozenset([id(root)] + [id(n) for n in walk(root)])
    found = menus(doc, inside)
    best = []
    for m in found:
        entries = toc_entries(m, at, base)
        if len(entries) > len(best):
            best = entries
    if len(best) < MIN_TOC and content_too and not whole:
        best = max(best, toc_entries(root, at, base), key=len)
    if len(best) >= MIN_TOC or fetcher is None:
        return best
    for m in found:
        frame = first(m, "iframe")
        src = frame.attrs.get("src") if frame is not None else None
        url = urllib.parse.urljoin(at, src) if src else None
        if url and urllib.parse.urlsplit(url).netloc == urllib.parse.urlsplit(at).netloc:
            try:
                final, text, is_html = fetcher.page(url)
            except FetchError:
                continue
            if is_html:
                inner = parse_html(text)
                entries = find_toc(inner, final, base)
                body = first(inner, "body")
                whole = toc_entries(body, final, base) if body is not None else []
                entries = max(entries, whole, key=len)
                if len(entries) > len(best):
                    best = entries
    return best


def rel_path(url, base):
    """A page's path from the site's folder, as url= anchors hold it."""
    p, b = urllib.parse.urlsplit(url), urllib.parse.urlsplit(base)
    return (p.path[len(b.path):] + ("?" + p.query if p.query else "")) or "."


# ---------------------------------------------------------------- output

def text_hash(text, n):
    return hashlib.sha256(" ".join(text.split()).encode("utf-8")).hexdigest()[:n]


def tokens(chars):
    return max(1, round(chars / 4))


def default_name(url):
    p = urllib.parse.urlsplit(url)
    parts = [x for x in p.path.split("/") if x]
    while parts and re.fullmatch(r"index(\.\w+)?", parts[-1], re.I):
        parts.pop()
    name = os.path.splitext(urllib.parse.unquote(parts[-1]))[0] if parts else p.netloc
    name = re.sub(r"[^A-Za-z0-9._-]+", "-", name).strip(".-")
    return name[:60] or "page"


def write(path, text):
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text if text.endswith("\n") else text + "\n")


def record(out, name, url, text, pages=None):
    rec = {"url": url, "sha256": text_hash(text, 16), "size": len(text)}
    if pages is not None:
        rec["pages"] = pages
    write(os.path.join(out, name + ".json"), json.dumps(rec, ensure_ascii=False, indent=1))
    return rec


def fetch_page(fetcher, url, a):
    final, text, is_html = fetcher.page(url)
    if is_html:
        title, body, codes = html_to_text(text, a.code)
        hint = len(find_toc(parse_html(text), final, base_of(final), fetcher))
    else:
        title, body, codes, hint = "", text.strip(), 0, 0
    if not body:
        raise FetchError(f"{final} has no text that can be read without running its scripts. "
                         "Save the page from the browser (as PDF) and map the file.")
    name = a.name or default_name(final)
    stem = name + MARK + a.tag
    page = f"# {title}\n\n{body}" if title and not body.startswith("# ") else body
    rec = record(a.out, stem, final, page)
    if len(page) > a.max_chars:
        path = os.path.join(a.out, stem + ".md")
        write(path, page)
        print(f"The text is long ({len(page):,} characters, about {tokens(len(page)):,} tokens), so it's saved to:\n"
              f"{path}\nRead it in parts. build.py deletes it after the build.")
    else:
        print(page)
        print()
    print(f"Title: {title or '(none)'}")
    print(f"source: {final}")
    print(f"Outline: {os.path.join(a.out, name + '.outline.txt')}")
    print(f"About {tokens(len(page)):,} tokens.")
    if codes and not a.code:
        print(f"{codes} code block{'s' if codes != 1 else ''} left out; add --code to keep them.")
    if hint >= SITE_HINT:
        print(f"Its menu links to {hint} pages under the same address. If they make one document (a book or a "
              "manual) and the user wants all of it, --site fetches them all.")
    return rec


def fetch_site(fetcher, url, a):
    final, text, is_html = fetcher.page(url)
    if not is_html:
        raise FetchError(f"{final} isn't an HTML page, so it has no table of contents.")
    base = base_of(final)
    doc = parse_html(text)
    entries = find_toc(doc, final, base, fetcher, content_too=True)
    if len(entries) < MIN_TOC:
        raise FetchError(f"Found no table of contents on {final} (it may be drawn by a script). Map pages one "
                         "at a time, or give the address of the site's contents page.")
    here = urllib.parse.urldefrag(final)[0]
    extra = here not in {u for u, _, _ in entries}  # the start page, kept only if no listed page repeats it
    if extra:
        entries.insert(0, (here, page_title(doc), 0))
    listed = entries[1:] if extra else entries
    if len(listed) > a.max_pages:
        tops = [(u, t) for u, t, d in listed if d == 0]
        print(f"The site lists {len(listed)} pages, more than --max-pages {a.max_pages}. Map a part: run again "
              f"with the address of a section, or with --max-pages {len(entries)}. Its top sections:", file=sys.stderr)
        for u, t in tops[:60]:
            print(f"- {t} · {u}", file=sys.stderr)
        return None
    name = a.name or default_name(final)
    stem = name + MARK + a.tag
    got, failed, codes = [], [], 0
    for u, title, depth in entries:
        try:
            page_text, page_html = (text, True) if u == here else fetcher.page(u)[1:]
        except FetchError as e:
            failed.append(str(e))
            continue
        if page_html:
            t, body, c = html_to_text(page_text, a.code)
            codes += c
        else:
            t, body = "", page_text.strip()
        got.append((u, title or t or rel_path(u, base), depth, body))
    if extra and len(got) > 1 and got[0][0] == here and text_hash(got[0][3], 16) in {text_hash(g[3], 16) for g in got[1:]}:
        got.pop(0)
    pages, index, texts = {}, [], []
    for i, (u, head, depth, body) in enumerate(got, 1):
        path = rel_path(u, base)
        page = f"# {head}\nurl={path}\n\n{body}"
        write(os.path.join(a.out, f"{stem}-{i:03d}.md"), page)
        pages[path] = text_hash(page, 8)
        texts.append(page)
        index.append(f"{'  ' * depth}- {head} · url={path} · {i:03d} · {tokens(len(page)):,} tokens")
    if not texts:
        raise FetchError("None of the site's pages could be fetched:\n" + "\n".join(f"- {x}" for x in failed[:10]))
    whole = "\n\n".join(texts)
    rec = record(a.out, stem, final, whole, pages)
    total = sum(len(x) for x in texts)
    lines = [f"Site: {page_title(doc) or final}", f"source: {final}",
             f"{len(texts)} pages, about {tokens(total):,} tokens in all. Page NNN is in "
             f"{os.path.join(a.out, stem + '-NNN.md')}; anchor items with url=<path> and h=\"Heading\".",
             f"Outline: {os.path.join(a.out, name + '.outline.txt')}", ""] + index
    if codes and not a.code:
        lines.append(f"\n{codes} code blocks left out; add --code to keep them.")
    if failed:
        lines += ["", f"Couldn't fetch {len(failed)} page{'s' if len(failed) != 1 else ''}:"] + [f"- {x}" for x in failed]
    write(os.path.join(a.out, stem + ".md"), "\n".join(lines))
    print("\n".join(lines))
    print(f"\nThis index is also in {os.path.join(a.out, stem + '.md')}.")
    return rec


def refresh(fetcher, a):
    """--map: fetch each web source of a map again next to it, and say what changed."""
    try:
        data = dtm.extract_data(dtm.read_text(a.map))
    except (OSError, dtm.MapError) as e:
        raise FetchError(f"Can't read the map {a.map}: {getattr(e, 'strerror', None) or e}.")
    web = [s for s in (data.get("meta") or {}).get("sources") or [] if dtm.source_type(s.get("name")) == "web"]
    if not web:
        raise FetchError(f"{os.path.basename(a.map)} has no web sources.")
    base_name = a.name or re.sub(r"\.map\.html?$", "", os.path.basename(a.map), flags=re.I)
    status, same = 0, 0
    a.name = base_name
    for s in web:
        a.tag = f"-{s['id']}" if len(web) > 1 else ""
        print(f"== {s['name']}")
        try:
            rec = fetch_site(fetcher, s["name"], a) if s.get("pages") else fetch_page(fetcher, s["name"], a)
        except FetchError as e:
            print(e, file=sys.stderr)
            status = 1
            continue
        if rec is None:
            status = 2
            continue
        print()
        if not s.get("sha256"):
            print("The map has no hash for this source to compare: read it all.")
        elif rec["sha256"] == s["sha256"]:
            print("Unchanged since the build.")
            same += 1
        elif s.get("pages") and "pages" in rec:
            old, new = s["pages"], rec["pages"]
            number = {p: i for i, p in enumerate(new, 1)}
            for label, paths in (("Changed", [p for p in new if p in old and new[p] != old[p]]),
                                 ("New", [p for p in new if p not in old]),
                                 ("Gone", [p for p in old if p not in new])):
                if paths:
                    print(f"{label}: " + ", ".join(f"{p} ({number[p]:03d})" if p in number else p for p in paths))
            print("Read only the changed and new pages.")
        else:
            print("Changed since the build.")
    if same == len(web):
        removed = dtm.remove_extracts({"meta": {}}, base_name + ".outline.txt", a.out)
        print(f"\nNothing changed, so the fetched files are deleted ({len(removed)}).")
    return status


def main(argv=None):
    ap = argparse.ArgumentParser(description="Fetch a web page or a doc site as text for doc-to-map.")
    ap.add_argument("url", nargs="?", help="the page's address (http or https)")
    ap.add_argument("--site", action="store_true", help="fetch every page of the doc site in the page's menu")
    ap.add_argument("--map", help="fetch the web sources of this map again, and say what changed")
    ap.add_argument("--out", help="folder for the text files (default: the current folder; with --map, the map's)")
    ap.add_argument("--name", help="the name for the files and the outline (default: from the address)")
    ap.add_argument("--max-pages", type=int, default=300, help="--site: stop above this many pages (default 300)")
    ap.add_argument("--code", action="store_true", help="keep code blocks")
    ap.add_argument("--max-chars", type=int, default=20000, help="longer text goes to a file (default 20000)")
    ap.add_argument("--delay", type=float, default=0.5, help=argparse.SUPPRESS)
    a = ap.parse_args(argv)
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")
    if bool(a.url) == bool(a.map):
        ap.error("give a page's address, or --map <map.html>")
    if a.url and not dtm.WEB_RE.match(a.url):
        ap.error("the address must start with http:// or https://")
    a.out = os.path.abspath(a.out or (os.path.dirname(os.path.abspath(a.map)) if a.map else os.getcwd()))
    os.makedirs(a.out, exist_ok=True)
    a.tag = ""
    fetcher = Fetcher(a.delay)
    try:
        if a.map:
            return refresh(fetcher, a)
        rec = (fetch_site if a.site else fetch_page)(fetcher, a.url, a)
        return 2 if rec is None else 0
    except FetchError as e:
        print(e, file=sys.stderr)
        return 1
    except OSError as e:
        print(f"Can't write {e.filename or a.out}: {e.strerror or e}.", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
