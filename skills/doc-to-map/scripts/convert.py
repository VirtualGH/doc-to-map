#!/usr/bin/env python3
"""Turns a mind map or outline from another tool into a doc-to-map outline, with no Claude tokens:
OPML (most outliners and mind-map apps export it) or a Markdown outline (headings and bullets, as
in Markmap or Obsidian). The file stays the map's source, so a refresh works.

  convert.py <file> [--out <folder>] [--preset <name>] [--lang <code>]
      writes <out>/<name>.outline.txt; then run build.py on it.
  convert.py <file> --map <map.html>
      a refresh: the fresh outline, with the ids of the map's items where they match (same label
      under the matched parent, or the only item with that label anywhere); then run merge.py.

Exit codes: 0 done, 1 can't read the file or the map, 2 the outline exists (use --force)."""
import argparse
import datetime
import html
import os
import re
import sys
import uuid
import xml.etree.ElementTree as ET

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dtm  # noqa: E402

MAX_LABEL = 200
FORMATS = {".opml": "opml", ".xml": "opml", ".md": "md", ".markdown": "md", ".txt": "md"}


class Item:
    def __init__(self, label, line=None):
        self.label, self.text, self.facts, self.kids, self.code = label, [], [], [], []
        self.line, self.box = line, None  # box: ' ' or 'x' for a checkbox bullet
        self.id = None

    def walk(self):
        yield self
        for k in self.kids:
            yield from k.walk()


# ---------------------------------------------------------------- cleaning

def plain(s):
    """Inline Markdown or HTML -> plain text: links and wiki links keep their text; `code` stays
    as it is, in its backticks (the page shows it as code)."""
    spans = []

    def keep(piece):
        spans.append(piece)
        return f"\ue000{len(spans) - 1}\ue001"
    s = _plain("".join(keep(piece) if code else piece for code, piece in _code_spans(s)))
    return " ".join(re.sub("\ue000(\\d+)\ue001", lambda m: spans[int(m.group(1))], s).split())


def _plain(s):
    s = re.sub(r"<[^>]+>", "", s)
    s = html.unescape(s)
    s = re.sub(r"!?\[\[([^\]|]+)\|([^\]]+)\]\]", r"\2", s)
    s = re.sub(r"!?\[\[([^\]]+)\]\]", r"\1", s)
    s = re.sub(r"!?\[([^\]]*)\]\([^)]*\)", r"\1", s)
    s = re.sub(r"(\*\*|__)(.+?)\1", r"\2", s)
    return re.sub(r"(?<![\w*])([*_])(?!\s)(.+?)(?<!\s)\1(?![\w*])", r"\2", s)


def _code_spans(s):
    """s as [(is_code, piece)]: the `code` spans as written (the rules of dtm.split_math), and the rest."""
    out, i, start = [], 0, 0
    while i < len(s):
        if s[i] != "`":
            i += 1
            continue
        n = len(s[i:]) - len(s[i:].lstrip("`"))
        end = dtm._close_code(s, i + n, n)
        if end < 0:
            i += n
            continue
        out += [(False, s[start:i]), (True, s[i:end + n])]
        i = start = end + n
    return out + [(False, s[start:])]


def label_of(text):
    """A label the outline accepts: one line, no ' :: ', not ending in '}', at most 200
    characters (cut at a word, the rest goes in front of the text)."""
    s = re.sub(r"(?<!\S)::(?!\S)", ":", plain(text))
    if s.endswith("}"):
        s = s.replace("{", "(").replace("}", ")")
    rest = ""
    if len(s) > MAX_LABEL:
        cut = s.rfind(" ", 0, MAX_LABEL - 1)
        cut = cut if cut > MAX_LABEL // 2 else MAX_LABEL - 1
        s, rest = s[:cut].rstrip() + "…", s[cut:].strip()
    return (s or "·"), rest


# ---------------------------------------------------------------- OPML

def read_opml(path, stem):
    try:
        tree = ET.parse(path)
    except (ET.ParseError, OSError) as e:
        raise dtm.MapError([f"Can't read {os.path.basename(path)} as OPML: {e}."])
    root_el = tree.getroot()
    body = root_el.find("body")
    if root_el.tag != "opml" or body is None:
        raise dtm.MapError([f"{os.path.basename(path)} isn't OPML: it has no <opml> with a <body>."])
    title = plain(root_el.findtext("head/title") or "") or stem

    def item(el):
        label, rest = label_of(el.get("text") or el.get("title") or "")
        it = Item(label)
        note = (el.get("_note") or "").replace("\r\n", "\n")
        it.text = [p for p in [rest] + [plain(x) for x in re.split(r"\n\s*\n|\n", note)] if p]
        it.kids = [item(c) for c in el.findall("outline")]
        return it

    tops = [item(c) for c in body.findall("outline")]
    if len(tops) == 1:
        return tops[0], title
    root = Item(label_of(title)[0])
    root.kids = tops
    return root, title


# ---------------------------------------------------------------- Markdown

HEADING = re.compile(r"^(#{1,6})\s+(.*?)\s*#*\s*$")
BULLET = re.compile(r"^(\s*)(?:[-*+]|\d+[.)])\s+(.*)$")
BOX = re.compile(r"^\[([ xX])\]\s+(.*)$")
FACT = re.compile(r"^\*\*([^*]+?)(?::\*\*|\*\*:)\s*(.+)$")
FENCE = re.compile(r"^(\s*)(`{3,}|~{3,})\s*([^`]*)$")


def read_md(path, stem):
    text = dtm.read_text(path)
    lines = text.splitlines()
    i = 0
    if lines and lines[0].strip() == "---":  # front matter
        for j in range(1, len(lines)):
            if lines[j].strip() in ("---", "..."):
                i = j + 1
                break
    top = Item(None)
    heads = [(0, top)]          # (level, item): the open headings
    bullets = []                # (indent, item): the open bullets under the last heading
    current = top               # where a paragraph goes
    para = []                   # the paragraph being read
    fence = None                # the open code block: (marker, indent, lang, lines)
    after_blank = False         # a blank line came before this one

    def flush():
        if para:
            line = " ".join(para)
            m = FACT.match(line)
            if m:
                current.facts.append((plain(m.group(1)).replace(":", " -").strip(), plain(m.group(2))))
            else:
                p = plain(line)
                if p:
                    current.text.append(p)
            para.clear()

    for n in range(i, len(lines)):
        raw = lines[n].expandtabs(4)
        lineno = n + 1
        f = FENCE.match(raw)
        if fence:
            marker, indent, lang, body = fence
            if f and f.group(2)[0] == marker[0] and len(f.group(2)) >= len(marker) and not f.group(3).strip():
                code = "\n".join(body).strip("\n")
                if code.strip() and len(current.code) < dtm.CODE_MAX:
                    current.code.append({"lang": lang, "text": code})
                fence = None
            else:
                body.append(dtm._dedent(lines[n].rstrip(), indent))
            continue
        if f:
            # A fenced block is the code of the item the text goes to: as for text, after a blank
            # line and not indented under a bullet, the heading's.
            flush()
            if after_blank:
                while bullets and len(f.group(1)) <= bullets[-1][0]:
                    bullets.pop()
                current = bullets[-1][1] if bullets else heads[-1][1]
            after_blank = False
            lang = re.split(r"[\s,{]", f.group(3).strip(), maxsplit=1)[0].lower()
            fence = (f.group(2), len(f.group(1)), lang if dtm.CODE_LANG_RE.match(lang) else "", [])
            continue
        if not raw.strip():
            flush()
            after_blank = True
            continue
        h = HEADING.match(raw)
        if h:
            flush()
            level = len(h.group(1))
            while heads[-1][0] >= level:
                heads.pop()
            label, rest = label_of(h.group(2))
            it = Item(label, lineno)
            if rest:
                it.text.append(rest)
            heads[-1][1].kids.append(it)
            heads.append((level, it))
            bullets = []
            current = it
            after_blank = False
            continue
        b = BULLET.match(raw)
        if b:
            flush()
            indent, body = len(b.group(1)), b.group(2)
            box = BOX.match(body)
            if box:
                body = box.group(2)
            while bullets and bullets[-1][0] >= indent:
                bullets.pop()
            parent = bullets[-1][1] if bullets else heads[-1][1]
            label, rest = label_of(body)
            it = Item(label, lineno)
            if rest:
                it.text.append(rest)
            if box:
                it.box = box.group(1).lower()
            parent.kids.append(it)
            bullets.append((indent, it))
            current = it
            after_blank = False
            continue
        # Text: a line right after a bullet, or indented under it, belongs to it; after a blank
        # line and not indented, to the heading. One '**Name:** value' line is one fact.
        indent = len(raw) - len(raw.lstrip(" "))
        if not para and after_blank:
            while bullets and indent <= bullets[-1][0]:
                bullets.pop()
            current = bullets[-1][1] if bullets else heads[-1][1]
        after_blank = False
        if FACT.match(raw.strip()):
            flush()
            para.append(raw.strip())
            flush()
            continue
        para.append(raw.strip())
    flush()

    if top.kids and len(top.kids) == 1 and not top.text and not top.facts:
        root = top.kids[0]
    else:
        root = top
        root.label = label_of(stem)[0]
    return root, root.label


# ---------------------------------------------------------------- outline

def checkbox_fields(preset):
    """(kind, status for [ ], status for [x]) in this preset; None where it has none."""
    kinds, statuses = preset["kinds"], preset["statuses"]
    kind = "task" if "task" in kinds else "action" if "action" in kinds else None
    tone = lambda t: next((k for k, v in statuses.items() if v.get("tone") == t), None)  # noqa: E731
    return kind, tone("todo"), tone("done")


def to_data(root, title, source, fmt, preset, lang, map_id=None, built=None):
    kind, todo, done = checkbox_fields(preset)
    nodes = []
    count = 0

    def add(it, parent):
        nonlocal count
        count += 1
        if it.id is None:
            it.id = f"x{count}"
        n = {"id": it.id, "parent": parent, "label": it.label}
        if it.text:
            n["text"] = "\n".join(it.text)
        if it.facts:
            n["facts"] = [[k or "·", v or "·"] for k, v in it.facts]
        if it.code:
            n["code"] = it.code
        if it.box is not None:
            if kind:
                n["kind"] = kind
            status = done if it.box == "x" else todo
            if status:
                n["status"] = status
        if it.line:
            n["src"] = {"s": "s1", "line": str(it.line)}
        nodes.append(n)
        for k in it.kids:
            add(k, it.id)

    add(root, None)
    meta = {"id": map_id or uuid.uuid4().hex[:16], "title": title, "lang": lang,
            "sources": [{"id": "s1", "name": source, "type": dtm._ext(source)}],
            "built": built or datetime.date.today().isoformat(), "imported": fmt}
    return {"format": dtm.FORMAT, "version": dtm.SCHEMA, "meta": meta, "preset": preset, "nodes": nodes, "links": []}


def match_ids(root, old):
    """Gives the fresh items the ids of the map's items, as Claude would in a refresh: the root
    takes the root's; an item takes the id of a not yet matched base item with the same label
    under its matched parent (in order), else of the only one with that label anywhere (a move).
    Items the user deleted count too, so they stay out. -> the set of ids given."""
    base = dtm.base_data(old)
    key = lambda s: " ".join(str(s).casefold().split())  # noqa: E731
    kids, by_label = {}, {}
    entries = [(n["id"], n.get("parent"), n["label"]) for n in base["nodes"]]
    entries += [(r["id"], r.get("parent"), r.get("label") or "") for r in old.get("removed") or []]
    for nid, parent, label in entries:
        kids.setdefault(parent, []).append((nid, key(label)))
        by_label.setdefault(key(label), []).append(nid)
    used = set()
    root_id = next(n["id"] for n in base["nodes"] if n.get("parent") is None)
    root.id = root_id
    used.add(root_id)
    unmatched = []

    def walk(it):
        for k in it.kids:
            if it.id in used or it.id == root_id:
                hit = next((nid for nid, lab in kids.get(it.id, []) if lab == key(k.label) and nid not in used), None)
                if hit:
                    k.id = hit
                    used.add(hit)
                else:
                    unmatched.append(k)
            else:
                unmatched.append(k)
            walk(k)

    walk(root)
    for k in unmatched:
        free = [nid for nid in by_label.get(key(k.label), []) if nid not in used]
        if len(free) == 1 and len(by_label[key(k.label)]) == 1:
            k.id = free[0]
            used.add(free[0])
    return used


def map_stem(path):
    return re.sub(r"(\.map)?\.html?$", "", os.path.basename(path), flags=re.I)


def main(argv=None):
    ap = argparse.ArgumentParser(description="Turn an OPML file or a Markdown outline into a doc-to-map outline.")
    ap.add_argument("file")
    ap.add_argument("--out", help="folder for the outline (default: the file's folder)")
    ap.add_argument("--preset", default=None, help="preset name (default: generic, or the map's)")
    ap.add_argument("--lang", default=None, help="the language code of the file, such as en or it")
    ap.add_argument("--map", help="a map made from this file: write a refresh outline with its ids")
    ap.add_argument("-o", "--output", help="the outline's path (default: <out>/<name>.outline.txt)")
    ap.add_argument("--force", action="store_true", help="replace an existing outline")
    a = ap.parse_args(argv)

    path = a.file
    stem, ext = os.path.splitext(os.path.basename(path))
    fmt = FORMATS.get(ext.lower())
    if not fmt:
        print(f"{os.path.basename(path)}: only OPML (.opml) and Markdown (.md, .markdown, .txt) files can be imported.", file=sys.stderr)
        return 1
    if not os.path.isfile(path):
        print(f"{path}: no such file.", file=sys.stderr)
        return 1
    try:
        old = None
        if a.map:
            old = dtm.extract_data(dtm.read_text(a.map))
            dtm.validate_data(old)
        preset = dtm.load_preset(a.preset or (old["preset"]["id"] if old else "generic"),
                                 a.lang or (old["meta"].get("lang") if old else "en"))
        root, title = read_opml(path, stem) if fmt == "opml" else read_md(path, stem)
        ids = match_ids(root, old) if old else False
        lang = a.lang or (old["meta"].get("lang") if old else "en")
        data = to_data(root, title, os.path.basename(path), fmt, preset, lang,
                       map_id=old["meta"]["id"] if old else None)
        if old and old["meta"].get("subtitle"):
            data["meta"]["subtitle"] = old["meta"]["subtitle"]
        text = dtm.to_outline(data, ids=ids)
        dtm.parse_outline(text, reserved={n["id"] for n in old["nodes"]} if old else ())  # it must build
    except dtm.MapError as e:
        print("\n".join(e.problems), file=sys.stderr)
        return 1

    out_dir = a.out or os.path.dirname(os.path.abspath(a.map or path))
    out = a.output or os.path.join(out_dir, (map_stem(a.map) if a.map else stem) + ".outline.txt")
    if os.path.exists(out) and not a.force:
        print(f"{out} exists. Run again with --force to replace it.", file=sys.stderr)
        return 2
    dtm.write_text(out, text)

    items = list(root.walk())
    depth = 0

    def deepest(it, d):
        nonlocal depth
        depth = max(depth, d)
        for k in it.kids:
            deepest(k, d + 1)
    deepest(root, 0)
    boxes = sum(1 for it in items if it.box is not None)
    cut = sum(1 for it in items if it.label.endswith("…"))
    print(f"Wrote {out}: {len(items)} items, {depth + 1} levels, from {os.path.basename(path)} ({'OPML' if fmt == 'opml' else 'Markdown'}).")
    print(f"Root: {root.label!r}; branches: " + ", ".join(repr(k.label) for k in root.kids[:12]) +
          (f" and {len(root.kids) - 12} more" if len(root.kids) > 12 else "") + ".")
    if boxes:
        print(f"Checkboxes: {boxes} items with a status.")
    if cut:
        print(f"Labels cut at {MAX_LABEL} characters: {cut} (the rest is in their text).")
    if old:
        matched = len(ids) if ids else 0
        print(f"Ids kept for {matched} of {len(items)} items; the rest are new. Next: merge.py \"{a.map}\" \"{out}\".")
    else:
        print(f"Next: build.py \"{out}\".")
    return 0


if __name__ == "__main__":
    sys.exit(main())
