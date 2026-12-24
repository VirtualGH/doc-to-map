"""Shared code for doc-to-map: the outline format, the map data and the page.

Standard library only, Python 3.8 or later.
"""
import base64
import datetime
import hashlib
import html
import json
import os
import re
import shlex
import unicodedata
import uuid

VERSION = "0.1.0.dev0"
REPO = "https://github.com/VirtualGH/doc-to-map"
SKILL_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PAGE_DIR = os.path.join(SKILL_DIR, "page")
PRESET_DIR = os.path.join(SKILL_DIR, "presets")

FORMAT = "doc-to-map"
SCHEMA = 1
LAYOUTS = ("sides", "around", "tree", "org", "timeline", "fishbone")  # view.layout; LAYOUTS in core.js and edit.js
OWN_VIEW = LAYOUTS[1:]  # layouts that keep their drag offsets in view[layout].positions
LINK_TYPES = ("relates", "depends-on", "blocks", "contradicts", "example-of", "supports")
UNDIRECTED = ("relates", "contradicts")  # no arrow: B -> A is the same link as A -> B
LINK_FLAGS = ("user", "suggested")  # outline words after a link's type: origin user, or Claude's suggestion
LONG_LINK_LABEL = 80
ORIGINS = ("source", "user", "claude")
TONES = ("done", "partial", "todo", "open", "parked", "closed", "risk", "blocked")
HEADER_KEYS = ("title", "subtitle", "source", "lang", "focus", "layout", "preset", "imported", "built", "credit", "id")
IMPORTED = ("opml", "md")  # imported: maps made by convert.py from another tool's file
NODE_KEYS = ("id", "parent", "label", "text", "code", "list", "facts", "quiz", "notes", "kind", "status", "tags",
             "origin", "asked", "edited", "src", "side", "color", "closed", "stale")
CONTENT = ("label", "text", "code", "kind", "status", "tags", "list", "facts", "quiz")  # what a refresh reports as updated
# Code blocks: a fenced block in the outline (```rust ... ```) is one {lang, text} of an item's code.
FENCE_RE = re.compile(r"(`{3,})\s*([^`]*)\Z")
CODE_LANG_RE = re.compile(r"[A-Za-z0-9_+#.-]{0,30}\Z")
CODE_MAX, CODE_LINES = 10, 40  # code blocks on an item; lines a block reads best within (a warning)
QUIZ_MAX, QUESTION_MAX, ANSWER_MAX = 5, 300, 1000  # Claude's questions on an item ('? Question :: Answer')
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
ASK_MAX, INBOX_ITEM_MAX, INBOX_MAX = 500, 20, 200  # requests to Claude left in the page (the inbox)
ASK_RE = re.compile(r"^@([A-Za-z0-9][A-Za-z0-9_-]{0,63})\s*$")  # a block of answers.txt: '@a1'
# Answers typed in the page's study mode, kept for Claude to grade (/doc-to-map study); study.js has the same.
RESULTS = ("knew", "partly", "not")
TYPED_MAX, FRONT_MAX, NOTE_MAX, ANSWERS_MAX = 1000, 300, 400, 200
ANSWER_ID_RE = re.compile(r"^t[1-9][0-9]{0,5}$")
CARD_RE = re.compile(r"^(q[0-9]|t|k)$")  # Claude's question n, the text card, the "What's inside" card
GRADE_RE = re.compile(r"^@(t[1-9][0-9]{0,5})\s+(knew|partly|not)\s*::\s*(.*)$")  # a line of grades.txt
TRACKED = ("label", "text", "kind", "status", "tags")  # fields the page marks as edited (TRACKED in edit.js)
REFRESH_LISTS = ("added", "stale", "undone", "rehomed")
REFRESH_MAPS = ("updated", "moved", "conflicts")
ANCHORS = {"p": "page", "page": "page", "line": "line", "h": "heading", "heading": "heading",
           "cell": "cell", "region": "region", "url": "url"}
ANCHOR_ORDER = (("page", "p"), ("line", "line"), ("url", "url"), ("heading", "h"), ("cell", "cell"),
                ("region", "region"))
WEB_RE = re.compile(r"https?://", re.I)  # a source named like this is a web page or site (fetch.py)
URL_ANCHOR_RE = re.compile(r"(?![A-Za-z][A-Za-z0-9+.-]*:)[^\s\"'<>\\]{1,500}")  # a page's path in a site
ID_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}\Z")
LANG_RE = re.compile(r"[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*\Z")
TEXT_SEP = re.compile(r"\s::(?:\s|\Z)")
BAD_LABEL = re.compile(r"(?:^|\s)::(?:\s|$)")
DATA_BLOCK = re.compile(r'(<script type="application/json" id="dtm-data">)(.*?)(</script>)', re.S)
LONG_LABEL_WORDS = 8
CROWDED = 12


class MapError(Exception):
    """Every problem found in a map, one message each."""

    def __init__(self, problems):
        super().__init__("\n".join(problems))
        self.problems = list(problems)


# ---------------------------------------------------------------- presets

def preset_names():
    return sorted(f[:-5] for f in os.listdir(PRESET_DIR) if f.endswith(".json"))


def _lang_code(lang):
    return re.split(r"[-_]", str(lang or "en").strip().lower())[0]


def load_preset(name, lang="en"):
    """The preset as embedded in a map: id, name, kinds and statuses, with the labels and badges
    in the map's language when the preset has them (an entry keyed by language: "it": {...}),
    else in English."""
    path = os.path.join(PRESET_DIR, f"{name}.json")
    if not re.fullmatch(r"[a-z0-9-]+", name or "") or not os.path.isfile(path):
        raise MapError([f"Unknown preset '{name}'. Use one of: {', '.join(preset_names())}."])
    with open(path, encoding="utf-8") as f:
        p = json.load(f)
    code = _lang_code(lang)

    def entries(table):
        out = {}
        for key, entry in table.items():
            words = entry.get(code) if isinstance(entry.get(code), dict) else {}
            out[key] = {k: words.get(k, v) for k, v in entry.items() if not isinstance(v, dict)}
        return out
    words = p.get(code) if isinstance(p.get(code), dict) else {}
    return {"id": p["id"], "name": words.get("name", p["name"]),
            "kinds": entries(p.get("kinds", {})), "statuses": entries(p.get("statuses", {}))}


def preset_guide(name):
    """The preset's guide for Claude: which branches to use and what its kinds and statuses mean."""
    with open(os.path.join(PRESET_DIR, f"{name}.json"), encoding="utf-8") as f:
        return json.load(f).get("guide", "")


def preset_catalogue(lang="en"):
    """Every preset as a map embeds it, in the map's language: the page's Preset menu switches
    between them offline. Generic first, then by name."""
    names = sorted(preset_names(), key=lambda n: (n != "generic", n))
    return {n: load_preset(n, lang) for n in names}


def current_preset(data):
    """The map's preset loaded again from presets/ in the map's language, or the embedded one if
    that preset file is gone (a rebuild and a refresh keep the page's words up to date)."""
    try:
        return load_preset(data["preset"]["id"], data["meta"].get("lang"))
    except (MapError, KeyError, TypeError):
        return data["preset"]


# ---------------------------------------------------------------- outline -> data

def parse_outline(text, today=None, reserved=()):
    """Outline text -> map data. Raises MapError listing every problem, with line numbers.
    Ids made up for nodes without '#id' avoid `reserved` (a refresh passes the map's old ids)."""
    problems = []
    lines = text.lstrip("﻿").splitlines()
    header, start = _parse_header(lines, problems)
    nodes, links = _parse_body(lines, start, problems)

    preset = None
    try:
        preset = load_preset(header.get("preset") or "generic", header.get("lang"))
    except MapError as e:
        problems.extend(e.problems)

    sources = [{"id": f"s{i + 1}", "name": name, "type": source_type(name)} for i, name in enumerate(header["sources"])]
    topic = not sources
    title = header.get("title", "").strip()
    if not title:
        problems.append("The header needs a 'title:' line.")
    lang = header.get("lang") or "en"
    if not LANG_RE.match(lang):
        problems.append(f"lang '{lang}' isn't a language code such as en, it or pt-BR.")
    built = header.get("built") or (today or datetime.date.today()).isoformat()
    layout = header.get("layout", "").lower()
    if layout and layout not in LAYOUTS:
        problems.append(f"layout '{header['layout']}' isn't one of: {', '.join(LAYOUTS)}.")
    imported = header.get("imported", "").lower()
    if imported and imported not in IMPORTED:
        problems.append(f"imported '{header['imported']}' isn't one of: {', '.join(IMPORTED)}.")
    meta = {
        "id": header.get("id") or uuid.uuid4().hex[:16],
        "title": title,
        "lang": lang,
        "sources": sources,
        "topic": topic,
        "built": built,
        "credit": (header.get("credit") or "yes").lower() not in ("no", "false", "off", "0"),
        "generator": f"doc-to-map {VERSION}",
    }
    for key in ("subtitle", "focus"):
        if header.get(key):
            meta[key] = header[key]
    if imported in IMPORTED:
        meta["imported"] = imported

    _assign_ids(nodes, problems, reserved)
    source_ids = {s["id"]: s["type"] for s in sources}
    for nd in nodes:
        _check_node(nd, preset, topic, source_ids, problems)
    out_links = _resolve_links(links, {nd["id"] for nd in nodes}, problems)

    if problems:
        raise MapError(problems)
    out_nodes = []
    for nd in nodes:
        o = {"id": nd["id"], "parent": nd["_parent"]["id"] if nd.get("_parent") else None, "label": nd["label"]}
        for key in NODE_KEYS[3:]:
            if key in nd:
                o[key] = nd[key]
        if topic and "origin" not in o:
            o["origin"] = "claude"
        out_nodes.append(o)
    data = {"format": FORMAT, "version": SCHEMA, "meta": meta, "preset": preset,
            "nodes": out_nodes, "links": out_links, "inbox": [], "study": {},
            "view": {"layout": layout} if layout else {}}
    fill_defaults(data)
    return data


def _ext(name):
    base = os.path.basename(name)
    return base.rsplit(".", 1)[-1].lower() if "." in base else ""


def source_type(name):
    return "web" if WEB_RE.match(name or "") else _ext(name)


def _parse_header(lines, problems):
    header = {"sources": []}
    for i, raw in enumerate(lines):
        s = raw.strip()
        if s == "---":
            return header, i + 1
        if not s or s.startswith("//"):
            continue
        if s.startswith("- "):
            problems.append(f"line {i + 1}: the header must end with a '---' line before the first node.")
            return header, i
        key, sep, value = s.partition(":")
        key, value = key.strip().lower(), value.strip()
        if not sep or key not in HEADER_KEYS:
            problems.append(f"line {i + 1}: unknown header line. Write 'key: value' with one of: {', '.join(HEADER_KEYS)}.")
        elif key == "source":
            if value:
                header["sources"].append(value)
        else:
            header[key] = value
    problems.append("The outline has no '---' line after the header.")
    return header, len(lines)


def _dedent(line, cols):
    """The line without its first `cols` columns of indentation (a tab goes to the next multiple of 4)."""
    i = col = 0
    while i < len(line) and col < cols and line[i] in " \t":
        col = col + 1 if line[i] == " " else (col // 4 + 1) * 4
        i += 1
    return " " * max(0, col - cols) + line[i:]


def _read_fence(lines, i, indent, opener):
    """The code block whose ``` line is lines[i] -> (lang, text, index of its closing line), or None
    when no line closes it. The text loses the fence's indentation, trailing spaces and the blank
    lines around it; a closing line has only backticks, at least as many as the opening one."""
    m = FENCE_RE.match(opener)
    lang = re.split(r"[\s,{]", m.group(2).strip(), maxsplit=1)[0]
    body = []
    for j in range(i + 1, len(lines)):
        raw = lines[j].rstrip()
        s = raw.strip()
        if s and set(s) == {"`"} and len(s) >= len(m.group(1)):
            while body and not body[-1].strip():
                body.pop()
            while body and not body[0].strip():
                body.pop(0)
            return lang, "\n".join(body), j
        body.append(_dedent(raw, indent))
    return None


def _parse_body(lines, start, problems):
    nodes, links, stack, roots = [], [], [], []
    i = start - 1
    while i + 1 < len(lines):
        i += 1
        lineno = i + 1
        expanded = lines[i].rstrip().expandtabs(4)
        s = expanded.strip()
        if not s or s.startswith("//"):
            continue
        indent = len(expanded) - len(expanded.lstrip(" "))

        if FENCE_RE.match(s):
            fence = _read_fence(lines, i, indent, s)
            target = next((nd for ind, nd in reversed(stack) if ind < indent), None)
            if fence is None:
                problems.append(f"line {lineno}: the code block that starts here has no closing ``` line.")
                break
            lang, code, end = fence
            i = end
            if target is None:
                problems.append(f"line {lineno}: this code block must be indented under a node.")
            elif not CODE_LANG_RE.match(lang):
                problems.append(f"line {lineno}: '{lang}' isn't a language name such as rust, python or js.")
            elif not code.strip():
                problems.append(f"line {lineno}: the code block is empty.")
            else:
                target.setdefault("code", []).append({"lang": lang.lower(), "text": code})
                if len(target["code"]) > CODE_MAX:
                    problems.append(f"line {lineno}: an item takes up to {CODE_MAX} code blocks.")
            continue

        if s == "-" or s.startswith("- "):
            node = _parse_node(s[2:].strip(), lineno, problems)
            while stack and stack[-1][0] >= indent:
                stack.pop()
            if stack:
                node["_parent"] = stack[-1][1]
            elif roots:
                problems.append(f"line {lineno}: only one top-level node (the root) is allowed. Indent this one under it.")
                node["_parent"] = roots[0]
            else:
                roots.append(node)
            nodes.append(node)
            stack.append((indent, node))
            continue

        target = next((nd for ind, nd in reversed(stack) if ind < indent), None)
        if target is None:
            problems.append(f"line {lineno}: this line must be indented under a node.")
        elif s.startswith("->"):
            _parse_link(s[2:].strip(), target, lineno, links, problems)
        elif s.startswith("+ "):
            target.setdefault("list", []).append(s[2:].strip())
        elif s.startswith("= "):
            name, sep, value = s[2:].partition(":")
            if not sep or not name.strip():
                problems.append(f"line {lineno}: write a fact as '= Name: value'.")
            else:
                target.setdefault("facts", []).append([name.strip(), value.strip()])
        elif s.startswith("? "):
            question, sep, answer = s[2:].partition(" :: ")
            if not sep or not question.strip() or not answer.strip():
                problems.append(f"line {lineno}: write a question as '? Question :: Answer'.")
            else:
                target.setdefault("quiz", []).append([question.strip(), answer.strip()])
        elif s == ">" or s.startswith("> "):
            more = s[2:].strip()
            target["text"] = target["text"] + "\n" + more if target.get("text") else more
        elif s == "~" or s.startswith("~ "):
            more = s[2:].strip()
            target["notes"] = target["notes"] + "\n" + more if "notes" in target else more
        else:
            problems.append(f"line {lineno}: unknown line. Nodes start with '- '; details with '+ ', '= ', '> ', '~ ', "
                            "'-> ' or a ``` code block.")
    if not roots:
        problems.append("The outline has no nodes. Add the root as '- Label :: text' after the '---' line.")
    return nodes, links


def _parse_node(body, lineno, problems):
    m = TEXT_SEP.search(body)
    head, text = (body[:m.start()], body[m.end():].strip()) if m else (body, "")
    label, attrs = _split_attrs(head)
    node = {"label": label, "_line": lineno}
    if not label or body.startswith("::"):
        problems.append(f"line {lineno}: the node has no label.")
    if text:
        node["text"] = text
    if attrs is not None:
        _parse_attrs(attrs, lineno, node, problems)
    return node


def _split_attrs(head):
    """'Label {a b=c}' -> ('Label', 'a b=c'); no attribute block -> (head, None)."""
    head = head.rstrip()
    if not head.endswith("}"):
        return head, None
    quoted = False
    for i in range(len(head) - 2, -1, -1):
        ch = head[i]
        if ch == '"' and (i == 0 or head[i - 1] != "\\"):
            quoted = not quoted
        elif ch == "{" and not quoted:
            return head[:i].rstrip(), head[i + 1:-1]
    return head, None


def _parse_attrs(spec, lineno, node, problems):
    try:
        tokens = shlex.split(spec)
    except ValueError:
        problems.append(f"line {lineno}: unbalanced quotes in {{{spec}}}.")
        return
    src = {}
    for tok in tokens:
        key, eq, value = tok.partition("=")
        if tok.startswith("#"):
            node["id"] = tok[1:]
        elif tok in ("left", "right"):
            node["side"] = tok
        elif re.fullmatch(r"c[1-9]", tok):
            node["color"] = int(tok[1])
        elif tok in ("closed", "stale"):
            node[tok] = True
        elif not eq:
            problems.append(f"line {lineno}: unknown attribute '{tok}'.")
        elif key in ("kind", "status", "origin", "asked"):
            node[key] = value
        elif key in ("tags", "edited"):
            node[key] = [t.strip() for t in value.split(",") if t.strip()]
        elif key == "src":
            src["s"] = value
        elif key in ANCHORS:
            name = ANCHORS[key]
            if name == "page":
                if value.isdigit() and int(value) >= 1:
                    src["page"] = int(value)
                else:
                    problems.append(f"line {lineno}: p= needs a page number, such as p=12.")
            elif value:
                src[name] = value
        else:
            problems.append(f"line {lineno}: unknown attribute '{key}'.")
    if src:
        node["src"] = src


def _parse_link(rest, source, lineno, links, problems):
    spec, _, label = rest.partition("::")
    toks = spec.split()
    flags = [t for t in toks[1:] if t in LINK_FLAGS]
    words = [t for t in toks[1:] if t not in LINK_FLAGS]
    if not toks or len(words) > 1 or len(flags) > 1:
        problems.append(f"line {lineno}: write a link as '-> #id type :: label', or '-> #id type suggested :: label' "
                        "for your own suggestion (type and label are optional).")
        return
    link = {"_from": source, "to": toks[0].lstrip("#"), "type": words[0] if words else "relates", "_line": lineno}
    if flags:
        link["_flag"] = flags[0]
    if label.strip():
        link["label"] = label.strip()
    links.append(link)


def same_link(a, b):
    """Two links that say the same thing: the same ends and type, either way round for the types
    without a direction. sameLink in edit.js."""
    ta, tb = a.get("type", "relates"), b.get("type", "relates")
    if ta != tb:
        return False
    if a.get("from") == b.get("from") and a.get("to") == b.get("to"):
        return True
    return ta in UNDIRECTED and a.get("from") == b.get("to") and a.get("to") == b.get("from")


def _slug(label):
    s = unicodedata.normalize("NFKD", label).encode("ascii", "ignore").decode()
    s = re.sub(r"[^A-Za-z0-9]+", "-", s).strip("-").lower()
    if len(s) > 32:
        s = s[:32].rsplit("-", 1)[0] or s[:32]
    return s or "n"


def _unique(base, used):
    cand, k = base, 2
    while cand in used:
        cand, k = f"{base}-{k}", k + 1
    used.add(cand)
    return cand


def _assign_ids(nodes, problems, reserved=()):
    used = set()
    for nd in nodes:
        if "id" in nd:
            if not ID_RE.match(nd["id"]):
                problems.append(f"line {nd['_line']}: id '#{nd['id']}' may use only letters, digits, '-' and '_'.")
            elif nd["id"] in used:
                problems.append(f"line {nd['_line']}: id '#{nd['id']}' is used twice.")
            used.add(nd["id"])
    used |= set(reserved)
    for nd in nodes:
        if "id" not in nd:
            nd["id"] = _unique(_slug(nd["label"]), used)


def _depth(nd):
    d, p = 0, nd.get("_parent")
    while p is not None:
        d, p = d + 1, p.get("_parent")
    return d


def _check_node(nd, preset, topic, source_ids, problems):
    at = f"line {nd['_line']}"
    if " :: " in nd["label"]:
        problems.append(f"{at}: a label can't contain ' :: '.")
    if preset:
        for key, table in (("kind", preset["kinds"]), ("status", preset["statuses"])):
            if key in nd and nd[key] not in table:
                problems.append(f"{at}: unknown {key} '{nd[key]}'. The {preset['id']} preset has: {', '.join(table) or 'none'}.")
    if "origin" in nd:
        if nd["origin"] not in ORIGINS:
            problems.append(f"{at}: origin must be one of: {', '.join(ORIGINS)}.")
        elif topic and nd["origin"] == "source":
            problems.append(f"{at}: this map has no source, so nothing in it can be origin=source.")
    if "asked" in nd:
        if not nd["asked"].strip() or len(nd["asked"]) > ASK_MAX:
            problems.append(f"{at}: asked= needs the request, up to {ASK_MAX} characters.")
        elif nd.get("origin", "claude" if topic else "source") != "claude":
            problems.append(f"{at}: asked= goes only on Claude's answers (origin=claude).")
    if "side" in nd and _depth(nd) != 1:
        problems.append(f"{at}: left and right go only on branches (the root's children).")
    if "color" in nd and _depth(nd) == 0:
        problems.append(f"{at}: the root has no colour; c1..c9 go on branches and items.")
    src = nd.get("src")
    if src:
        if not source_ids:
            problems.append(f"{at}: a source anchor needs a 'source:' line in the header.")
        else:
            src.setdefault("s", "s1")
            if src["s"] not in source_ids:
                problems.append(f"{at}: src={src['s']} doesn't match a source; they are {', '.join(sorted(source_ids))}.")
            elif "url" in src and source_ids[src["s"]] != "web":
                problems.append(f"{at}: url= goes only with a web source (a 'source:' line with an http(s) address).")
            elif "url" in src and not URL_ANCHOR_RE.fullmatch(src["url"]):
                problems.append(f"{at}: url= takes the page's path as fetch.py gives it, such as url=ch04-01.html.")


def _resolve_links(links, ids, problems):
    out = []
    for k, ln in enumerate(links, 1):
        at = f"line {ln['_line']}"
        frm = ln["_from"]["id"]
        if ln["to"] not in ids:
            problems.append(f"{at}: the link points to '#{ln['to']}', which no node has. Give the target {{#{ln['to']}}}.")
        elif ln["to"] == frm:
            problems.append(f"{at}: a node can't link to itself.")
        if ln["type"] not in LINK_TYPES:
            problems.append(f"{at}: unknown link type '{ln['type']}'. Use one of: {', '.join(LINK_TYPES)}.")
        link = {"id": f"l{k}", "from": frm, "to": ln["to"], "type": ln["type"]}
        if ln.get("label"):
            link["label"] = ln["label"]
        if ln.get("_flag") == "user":
            link["origin"] = "user"
        elif ln.get("_flag") == "suggested":
            link["suggested"] = True
        twin = next((j for j, o in enumerate(out) if same_link(o, link)), None)
        if twin is not None:
            problems.append(f"{at}: the same link is already on line {links[twin]['_line']}.")
        out.append(link)
    return out


# ---------------------------------------------------------------- data

def _children(nodes):
    kids = {}
    for n in nodes:
        kids.setdefault(n.get("parent"), []).append(n)
    return kids


def fill_defaults(data):
    """Gives each branch a side and a colour when it has none. Sides split the branches
    in document order into two runs of about the same number of nodes: right, then left."""
    nodes = data["nodes"]
    kids = _children(nodes)
    root = kids[None][0]
    branches = kids.get(root["id"], [])

    def size(n):
        return 1 + sum(size(c) for c in kids.get(n["id"], []))

    weights = [size(b) for b in branches]
    if not any("side" in b for b in branches):
        total, acc, best, cut = sum(weights), 0, None, 0
        for k in range(len(branches) + 1):
            diff = abs(total - 2 * acc)
            if best is None or diff <= best:
                best, cut = diff, k
            if k < len(branches):
                acc += weights[k]
        for i, b in enumerate(branches):
            b["side"] = "right" if i < cut else "left"
    else:
        load = {"left": 0, "right": 0}
        for b, w in zip(branches, weights):
            if b.get("side") in load:
                load[b["side"]] += w
        for b, w in zip(branches, weights):
            if b.get("side") not in load:
                b["side"] = "right" if load["right"] <= load["left"] else "left"
                load[b["side"]] += w
    taken = {b["color"] for b in branches if "color" in b}
    free = [c for c in range(1, 10) if c not in taken] or list(range(1, 10))
    k = 0
    for b in branches:
        if "color" not in b:
            b["color"] = free[k % len(free)]
            k += 1
    links = [ln for ln in data.get("links") or [] if isinstance(ln, dict)]
    used, k = {ln.get("id") for ln in links}, 1
    for ln in links:
        if "id" not in ln:
            while f"l{k}" in used:
                k += 1
            ln["id"] = f"l{k}"
            used.add(ln["id"])
    return data


def validate_data(data):
    """Checks map data read from JSON or from a page. Raises MapError."""
    if not isinstance(data, dict) or data.get("format") != FORMAT:
        raise MapError(["This isn't doc-to-map data: 'format' must be 'doc-to-map'."])
    problems = []
    if data.get("version") != SCHEMA:
        problems.append(f"This map has data version {data.get('version')}; this doc-to-map reads version {SCHEMA}.")
    meta = data.get("meta")
    if not isinstance(meta, dict) or not str(meta.get("title", "")).strip():
        problems.append("meta.title is missing.")
    preset = data.get("preset") if isinstance(data.get("preset"), dict) else {}
    kinds, statuses = preset.get("kinds", {}), preset.get("statuses", {})
    if isinstance(meta, dict) and "imported" in meta and meta["imported"] not in IMPORTED:
        problems.append(f"meta.imported must be one of: {', '.join(IMPORTED)}.")
    if isinstance(meta, dict) and "presetWas" in meta and not (isinstance(meta["presetWas"], str) and ID_RE.match(meta["presetWas"])):
        problems.append("meta.presetWas must be a preset id.")
    nodes = data.get("nodes")
    if not isinstance(nodes, list) or not nodes:
        raise MapError(problems + ["The map has no nodes."])
    ids, roots = set(), []
    for i, n in enumerate(nodes):
        if not isinstance(n, dict):
            problems.append(f"nodes[{i}] isn't an object.")
            continue
        nid = n.get("id")
        at = f"node '{nid}'" if isinstance(nid, str) else f"nodes[{i}]"
        if not isinstance(nid, str) or not ID_RE.match(nid):
            problems.append(f"{at}: the id may use only letters, digits, '-' and '_'.")
        elif nid in ids:
            problems.append(f"{at}: the id is used twice.")
        ids.add(nid)
        label = n.get("label")
        if not isinstance(label, str) or not label.strip() or "\n" in label or BAD_LABEL.search(label):
            problems.append(f"{at}: the label must be one line of text, without ' :: '.")
        if n.get("parent") is None:
            roots.append(n)
        for key in ("text", "notes"):
            if key in n and not isinstance(n[key], str):
                problems.append(f"{at}: {key} must be a string.")
        if "orig" in n and not isinstance(n["orig"], dict):
            problems.append(f"{at}: orig must be an object.")
        for key in ("list", "tags", "edited"):
            if key in n and not (isinstance(n[key], list) and all(isinstance(x, str) for x in n[key])):
                problems.append(f"{at}: {key} must be a list of strings.")
        if "facts" in n and not (isinstance(n["facts"], list) and all(
                isinstance(f, list) and len(f) == 2 and all(isinstance(x, str) for x in f) for f in n["facts"])):
            problems.append(f"{at}: facts must be a list of [name, value] pairs.")
        if "code" in n and not _code_ok(n["code"]):
            problems.append(f"{at}: code must be a list of up to {CODE_MAX} {{lang, text}} blocks, each with some text "
                            "and a language name (or none).")
        if "quiz" in n and not _quiz_ok(n["quiz"]):
            problems.append(f"{at}: quiz must be a list of up to {QUIZ_MAX} [question, answer] pairs, each one line "
                            f"(a question up to {QUESTION_MAX} characters without ' :: ', an answer up to {ANSWER_MAX}).")
        if "kind" in n and n["kind"] not in kinds:
            problems.append(f"{at}: unknown kind '{n['kind']}'.")
        if "status" in n and n["status"] not in statuses:
            problems.append(f"{at}: unknown status '{n['status']}'.")
        if "origin" in n and n["origin"] not in ORIGINS:
            problems.append(f"{at}: unknown origin '{n['origin']}'.")
        if "side" in n and n["side"] not in ("left", "right"):
            problems.append(f"{at}: side must be left or right.")
        if "color" in n and not (isinstance(n["color"], int) and 1 <= n["color"] <= 9):
            problems.append(f"{at}: color must be 1 to 9.")
        elif "color" in n and n.get("parent") is None:
            problems.append(f"{at}: the root has no colour.")
        if "src" in n and not isinstance(n["src"], dict):
            problems.append(f"{at}: src must be an object.")
        elif "box" in n.get("src", {}) and not re.fullmatch(r"[0-9a-f]{8}", str(n["src"]["box"])):
            problems.append(f"{at}: src.box must be 8 hex characters.")
        if "stale" in n and not isinstance(n["stale"], bool):
            problems.append(f"{at}: stale must be true or false.")
        if "asked" in n and not (isinstance(n["asked"], str) and n["asked"].strip() and "\n" not in n["asked"]
                                 and len(n["asked"]) <= ASK_MAX and n.get("origin") == "claude"):
            problems.append(f"{at}: asked must be one line of up to {ASK_MAX} characters, on an item with origin claude.")
    if len(roots) != 1:
        problems.append(f"The map must have exactly one root (a node without a parent); it has {len(roots)}.")
    for n in nodes:
        if isinstance(n, dict) and n.get("parent") is not None and n["parent"] not in ids:
            problems.append(f"node '{n.get('id')}': its parent '{n['parent']}' doesn't exist.")
    if not problems:
        kids = _children(nodes)
        seen, todo = set(), [roots[0]["id"]]
        while todo:
            nid = todo.pop()
            if nid not in seen:
                seen.add(nid)
                todo.extend(c["id"] for c in kids.get(nid, []))
        if len(seen) != len(nodes):
            problems.append("Some nodes can't be reached from the root: their parents form a loop.")
    link_ids = set()
    for i, ln in enumerate(data.get("links") or []):
        if not isinstance(ln, dict) or ln.get("from") not in ids or ln.get("to") not in ids:
            problems.append(f"links[{i}]: 'from' and 'to' must be node ids.")
            continue
        if ln["from"] == ln["to"]:
            problems.append(f"links[{i}]: a link can't point back to its own node.")
        if ln.get("type", "relates") not in LINK_TYPES:
            problems.append(f"links[{i}]: unknown type '{ln.get('type')}'.")
        if "id" in ln:
            if not isinstance(ln["id"], str) or not ID_RE.match(ln["id"]) or ln["id"] in link_ids:
                problems.append(f"links[{i}]: the id must be unique, with only letters, digits, '-' and '_'.")
            link_ids.add(ln["id"])
        if "label" in ln and not (isinstance(ln["label"], str) and "\n" not in ln["label"]):
            problems.append(f"links[{i}]: the label must be one line of text.")
        if ln.get("origin", "user") != "user":
            problems.append(f"links[{i}]: origin can only be 'user' (Claude's links have none).")
        if "suggested" in ln and ln["suggested"] is not True:
            problems.append(f"links[{i}]: suggested can only be true.")
    removed_links = data.get("removedLinks", [])
    if not (isinstance(removed_links, list) and all(
            isinstance(r, dict) and isinstance(r.get("from"), str) and isinstance(r.get("to"), str)
            and r.get("type", "relates") in LINK_TYPES for r in removed_links)):
        problems.append("removedLinks must be a list of {from, to, type} objects.")
    removed = data.get("removed", [])
    if not (isinstance(removed, list) and all(isinstance(r, dict) and isinstance(r.get("id"), str) and all(
            r.get(k) is None or isinstance(r[k], str) for k in ("parent", "into")) for r in removed)):
        problems.append("removed must be a list of {id, label} objects.")
    study = data.get("study", {})
    if not (isinstance(study, dict) and all(k in ids and _study_ok(v) for k, v in study.items())):
        problems.append("study must map node ids to {seen, knew, partly, last, ok, half}.")
    problems += _inbox_problems(data.get("inbox", []), ids)
    problems += _answers_problems(data.get("answers", []), ids)
    graded = data.get("graded")
    answer_ids = {a.get("id") for a in data.get("answers") or [] if isinstance(a, dict)}
    if graded is not None and not (isinstance(graded, dict) and set(graded) <= {"at", "ids"}
                                   and isinstance(graded.get("at"), str) and DATE_RE.match(graded["at"])
                                   and isinstance(graded.get("ids"), list)
                                   and all(x in answer_ids for x in graded["ids"])):
        problems.append("graded must be {at: YYYY-MM-DD, ids: [answer ids]}.")
    answered = data.get("answered")
    if answered is not None and not (isinstance(answered, dict) and set(answered) <= {"at", "items"}
                                     and isinstance(answered.get("at"), str) and DATE_RE.match(answered["at"])
                                     and isinstance(answered.get("items"), list)
                                     and all(x in ids for x in answered["items"])):
        problems.append("answered must be {at: YYYY-MM-DD, items: [node ids]}.")
    refresh = data.get("refresh")
    if refresh is not None and not (isinstance(refresh, dict)
                                    and all(isinstance(refresh.get(k, []), list) for k in REFRESH_LISTS + ("removed",))
                                    and all(isinstance(refresh.get(k, {}), dict) for k in REFRESH_MAPS)):
        problems.append("refresh must be an object with lists (added, removed, stale, undone, rehomed) "
                        "and objects (updated, moved, conflicts).")
    view = data.get("view", {})
    if not isinstance(view, dict):
        problems.append("view must be an object.")
    else:
        if "positions" in view and not _offsets_ok(view["positions"]):
            problems.append("view.positions must map node ids to [x, y].")
        if view.get("layout", "sides") not in LAYOUTS:
            problems.append(f"view.layout must be one of: {', '.join(LAYOUTS)}.")
        for mode in OWN_VIEW:
            own = view.get(mode, {})
            if not isinstance(own, dict):
                problems.append(f"view.{mode} must be an object.")
                continue
            if "positions" in own and not _offsets_ok(own["positions"]):
                problems.append(f"view.{mode}.positions must map node ids to [x, y].")
            if mode == "around" and "angles" in own and not (isinstance(own["angles"], dict)
                                                             and all(_is_number(a) for a in own["angles"].values())):
                problems.append("view.around.angles must map branch ids to degrees.")
    if problems:
        raise MapError(problems)
    return data


def _is_number(x):
    return isinstance(x, (int, float)) and not isinstance(x, bool)


def _code_ok(code):
    return isinstance(code, list) and len(code) <= CODE_MAX and all(
        isinstance(b, dict) and set(b) <= {"lang", "text"} and isinstance(b.get("text"), str) and b["text"].strip()
        and isinstance(b.get("lang", ""), str) and CODE_LANG_RE.match(b.get("lang", "")) for b in code)


def _offsets_ok(pos):
    return isinstance(pos, dict) and all(
        isinstance(p, list) and len(p) == 2 and all(_is_number(c) for c in p) for p in pos.values())


def trim_view(view, ids, keep_offset, branches):
    """The page's view for a new set of nodes: folds for nodes in `ids`, drag offsets (in every
    layout) for nodes in `ids` where keep_offset(id) holds, and All around angles only for
    `branches` (the root's children)."""
    view = dict(view) if isinstance(view, dict) else {}

    def offsets(holder):
        if isinstance(holder.get("positions"), dict):
            holder["positions"] = {k: v for k, v in holder["positions"].items() if k in ids and keep_offset(k)}
            if not holder["positions"]:
                del holder["positions"]

    offsets(view)
    for mode in OWN_VIEW:
        if not isinstance(view.get(mode), dict):
            continue
        own = dict(view[mode])
        offsets(own)
        if isinstance(own.get("angles"), dict):
            own["angles"] = {k: v for k, v in own["angles"].items() if k in branches}
            if not own["angles"]:
                del own["angles"]
        if own:
            view[mode] = own
        else:
            del view[mode]
    if isinstance(view.get("collapsed"), list):
        view["collapsed"] = [k for k in view["collapsed"] if k in ids]
    return view


def keep_layout(view, outline_view):
    """A rebuilt or refreshed map's view: the page's `view`, with the layout of the outline's
    `layout:` line (parsed into `outline_view`) if it has one. Without one, the layout stays."""
    layout = (outline_view or {}).get("layout")
    return dict(view, layout=layout) if layout else view


def trim_removed_links(entries, ids):
    """The links the user deleted (or suggestions they rejected) whose two ends are still in the map."""
    return [r for r in entries or [] if isinstance(r, dict) and r.get("from") in ids and r.get("to") in ids]


def carry_over(old, new):
    """When a map is rebuilt from its outline over the same map (same meta.id), keeps what the
    outline doesn't hold: the page's view and positions, the inbox, study data, the removed list,
    and the old values (orig) of fields that are still marked edited. Returns True if it did."""
    if not isinstance(old, dict) or (old.get("meta") or {}).get("id") != new["meta"].get("id"):
        return False
    ids = {n["id"] for n in new["nodes"]}
    root = next((n["id"] for n in new["nodes"] if n.get("parent") is None), None)
    branches = {n["id"] for n in new["nodes"] if root is not None and n.get("parent") == root}
    new["view"] = keep_layout(trim_view(old.get("view"), ids, lambda k: True, branches), new.get("view"))
    new["inbox"] = [x for x in old.get("inbox") or [] if isinstance(x, dict) and x.get("node") in ids]
    answered = trim_answered(old.get("answered"), ids)
    if answered:
        new["answered"] = answered
    study = old["study"] if isinstance(old.get("study"), dict) else {}
    new["study"] = {k: v for k, v in study.items() if k in ids}
    keep_answers(old, new, ids)
    removed = [r for r in old.get("removed") or [] if isinstance(r, dict) and r.get("id") not in ids]
    if removed:
        new["removed"] = removed
    removed_links = trim_removed_links(old.get("removedLinks"), ids)
    if removed_links:
        new["removedLinks"] = removed_links
    old_nodes = {n.get("id"): n for n in old.get("nodes") or [] if isinstance(n, dict)}
    for n in new["nodes"]:
        orig = (old_nodes.get(n["id"]) or {}).get("orig")
        if isinstance(orig, dict) and n.get("edited"):
            kept = {k: v for k, v in orig.items() if k in n["edited"]}
            if kept:
                n["orig"] = kept
    refresh = filter_refresh(old.get("refresh"), ids)
    if refresh:
        new["refresh"] = refresh
    keep_web_hashes(new, old)
    return True


def trim_answered(answered, ids):
    """The answered record with only the items still in the map; None if none is left."""
    if not isinstance(answered, dict):
        return None
    items = [x for x in answered.get("items") or [] if x in ids]
    return {"at": answered.get("at", ""), "items": items} if items else None


def filter_refresh(refresh, ids):
    """The refresh record with only the entries of nodes in `ids`; None if nothing is left."""
    if not isinstance(refresh, dict):
        return None
    out = {k: refresh[k] for k in ("at", "since") if k in refresh}
    body = {}
    for key in REFRESH_LISTS:
        body[key] = [x for x in refresh.get(key) or [] if x in ids]
    for key in REFRESH_MAPS:
        body[key] = {k: v for k, v in (refresh.get(key) or {}).items() if k in ids}
    body["removed"] = list(refresh.get("removed") or [])
    if refresh.get("dropped"):
        body["dropped"] = refresh["dropped"]
    body = {k: v for k, v in body.items() if v}
    return dict(out, **body) if body else None


def changes_text(data, file=None, unsaved=False):
    """What the user changed in the page, as short text for Claude. The page's Copy for Claude
    button (changesText in edit.js) gives the same text; tests/fixtures/changes.* checks both."""
    def q(s):
        return json.dumps("" if s is None else str(s), ensure_ascii=False)

    def plain(v):
        if v is None or v == "":
            return "none"
        if isinstance(v, list):
            return ", ".join(str(x) for x in v) if v else "none"
        return str(v)

    by_id = {n["id"]: n for n in data["nodes"]}
    kids = _children(data["nodes"])

    def ref(n):
        return f"#{n['id']} {q(n['label'])}"

    def ref_id(nid):
        return ref(by_id[nid]) if nid in by_id else f"#{nid}"

    order = []

    def walk(n):
        order.append(n)
        for c in kids.get(n["id"], []):
            walk(c)

    walk(kids[None][0])
    added, changed, moved, reordered, notes = [], [], [], [], []
    for n in order:
        if n.get("origin") == "user":
            line = f"- {ref(n)} under {ref_id(n.get('parent'))}"
            if n.get("kind"):
                line += f" · kind: {n['kind']}"
            if n.get("status"):
                line += f" · status: {n['status']}"
            if n.get("tags"):
                line += f" · tags: {', '.join(n['tags'])}"
            added.append(line)
            if n.get("text"):
                added.append(f"  text: {q(n['text'])}")
            if n.get("notes"):
                added.append(f"  notes: {q(n['notes'])}")
            continue
        orig = n.get("orig") or {}
        edited = n.get("edited") or []
        parts = []
        for f in edited:
            if f in ("parent", "order"):
                continue
            was = f in orig
            if f == "label":
                parts.append("label" + (f" (was {q(orig['label'])})" if was else ""))
            elif f == "text":
                parts.append(f"text: {q(n.get('text'))}" + (f" (was {q(orig['text'])})" if was else ""))
            else:
                parts.append(f"{f}: {plain(n.get(f))}" + (f" (was {plain(orig[f])})" if was else ""))
        if parts:
            changed.append(f"- {ref(n)}: {'; '.join(parts)}")
        if "parent" in edited:
            line = f"- {ref(n)}: now under {ref_id(n.get('parent'))}"
            if orig.get("parent") is not None:
                line += f" (was under {ref_id(orig['parent'])})"
            moved.append(line)
        if "order" in edited:
            reordered.append(f"- {ref(n)}: changed the order of what's inside")
        if n.get("notes"):
            notes.append(f"- {ref(n)}: {q(n['notes'])}")
    removed = []
    for r in data.get("removed") or []:
        line = f"- #{r.get('id')} {q(r.get('label'))}"
        if r.get("into"):
            line += f" (what was inside is now under {ref_id(r['into'])})"
        removed.append(line)

    def link_line(ln):
        line = f"- {ref_id(ln.get('from'))} -> {ref_id(ln.get('to'))} · {ln.get('type', 'relates')}"
        return line + (f" · {q(ln['label'])}" if ln.get("label") else "")

    asks = [f"- @{x.get('id')} on {ref_id(x.get('node'))}: {q(x.get('ask'))}" for x in data.get("inbox") or []]
    waiting = [a for a in data.get("answers") or [] if not a.get("grade")]
    to_grade = [f"- {len(waiting)} typed answer{'' if len(waiting) == 1 else 's'} on "
                f"{len({a.get('node') for a in waiting})} item{'' if len({a.get('node') for a in waiting}) == 1 else 's'}"] if waiting else []
    links_added = [link_line(ln) for ln in data.get("links") or [] if ln.get("origin") == "user"]
    links_removed = [link_line(r) + (" (Claude's suggestion)" if r.get("suggested") else "")
                     for r in data.get("removedLinks") or []]

    meta = data["meta"]
    out = [f"Changes in the doc-to-map map {q(meta.get('title'))}"]
    if file:
        out.append(f"File: {file}")
    out.append(f"Map id: {meta.get('id', '')}")
    if unsaved:
        out.append("Not saved yet: these changes are only in the browser, not in the file.")
    preset = []
    if meta.get("presetWas") and data.get("preset", {}).get("id") != meta["presetWas"]:
        preset.append(f"- from {meta['presetWas']} to {data['preset']['id']}: kinds and statuses the new preset lacks were cleared")
    sections = (("Preset changed by the user", preset),
                ("Added by the user", added), ("Changed by the user", changed), ("Moved by the user", moved),
                ("Reordered by the user", reordered), ("Removed by the user", removed), ("Notes by the user", notes),
                ("Links added by the user", links_added), ("Links removed by the user", links_removed),
                ("Requests to Claude (answer them with /doc-to-map ask)", asks),
                ("Answers to grade (grade them with /doc-to-map study)", to_grade))
    if any(lines for _, lines in sections):
        for title, lines in sections:
            if lines:
                out += ["", f"{title}:"] + lines
    else:
        out += ["", "No changes: the map is as Claude built it."]
    return "\n".join(out) + "\n"


# ---------------------------------------------------------------- the base

def _empty(v):
    return v is None or v == "" or v == [] or v == {}


def same(a, b):
    """Equal as map values: a missing value, null, "" and [] are all 'no value'."""
    return (None if _empty(a) else a) == (None if _empty(b) else b)


class Base:
    """The map as Claude last built it from the source, without the user's work: the nodes that
    aren't the user's and aren't stale, with their old values (orig) and their old places.
    `read.py --base` prints it and `merge.py` compares the fresh outline with it, so both use this.

    A node's base parent is its old parent (orig.parent) if the user moved it, else its parent.
    A parent that isn't in the base is followed: a deleted node to the node that took over its
    children (into) or to its own parent, and a user or stale node up the tree."""

    def __init__(self, data):
        nodes = data["nodes"]
        self.by_id = {n["id"]: n for n in nodes}
        self.removed = {r["id"]: r for r in data.get("removed") or [] if isinstance(r, dict) and r.get("id")}
        self.root = next(n["id"] for n in nodes if n.get("parent") is None)
        self.ids = {n["id"] for n in nodes if not kept_item(n) and not n.get("stale")} | {self.root}
        self.parent = {self.root: None}
        for n in nodes:
            nid = n["id"]
            if nid in self.ids and nid != self.root:
                p = self._resolve(self.claimed(n), {nid})
                if p is None or p == nid:
                    p = self.nearest(n)
                self.parent[nid] = p
        self._break_loops(nodes)

    @staticmethod
    def claimed(n):
        """Where the source put the node: its old parent if the user moved it."""
        orig = n.get("orig") or {}
        return orig["parent"] if "parent" in (n.get("edited") or []) and "parent" in orig else n.get("parent")

    def value(self, n, field):
        orig = n.get("orig") or {}
        return orig[field] if field in (n.get("edited") or []) and field in orig else n.get(field)

    def resolve(self, pid):
        """The base node that stands for `pid`, or None."""
        return self._resolve(pid, set())

    def nearest(self, n):
        """The nearest base node above n in the map as it is now."""
        return self._resolve(n.get("parent"), {n["id"]}) or self.root

    def _resolve(self, pid, seen):
        if pid is None or pid in self.ids:
            return pid
        if pid in seen:
            return None
        seen = seen | {pid}
        if pid in self.by_id:
            return self._resolve(self.by_id[pid].get("parent"), seen)
        r = self.removed.get(pid) or {}
        for nxt in (r.get("into"), r.get("parent")):
            got = self._resolve(nxt, seen) if nxt else None
            if got is not None:
                return got
        return None

    def _break_loops(self, nodes):
        # Old places and places taken over can, rarely, form a loop. Its nodes go back to their
        # place in the map as it is now, which has no loops; each round fixes one for good.
        while True:
            cycle = None
            for n in nodes:
                path, x = [], n["id"]
                while x is not None and x in self.parent and x not in path:
                    path.append(x)
                    x = self.parent[x]
                if x is not None and x in path:
                    cycle = path[path.index(x):]
                    break
            if not cycle:
                return
            for m in cycle:
                self.parent[m] = self.nearest(self.by_id[m])


def kept_item(n):
    """An item a refresh keeps as it is, where it is: the user's, or Claude's answer to a request."""
    return n.get("origin") == "user" or bool(n.get("asked"))


def base_data(data):
    """The base as map data (see Base), ready for to_outline."""
    b = Base(data)
    kids = {}
    for n in data["nodes"]:
        nid = n["id"]
        if nid not in b.ids:
            continue
        m = {"id": nid, "parent": b.parent[nid], "label": b.value(n, "label")}
        for key in NODE_KEYS[3:]:
            # An item's own colour is the user's work; a branch's colour is part of what was built.
            if key in ("notes", "edited", "stale") or (key in ("side", "color") and m["parent"] != b.root):
                continue
            v = b.value(n, key) if key in TRACKED else n.get(key)
            if not _empty(v):
                m[key] = v
        kids.setdefault(m["parent"], []).append(m)
    order = []

    def walk(m):
        order.append(m)
        for c in kids.get(m["id"], []):
            walk(c)

    walk(kids[None][0])
    links = [ln for ln in data.get("links") or []
             if ln.get("from") in b.ids and ln.get("to") in b.ids and ln.get("origin") != "user"]
    return fill_defaults({"format": FORMAT, "version": SCHEMA, "meta": data["meta"], "preset": data["preset"],
                          "nodes": order, "links": links})


def base_outline(data, source_states=()):
    """The outline of the base, with every id. After the header, one comment per source on whether
    it changed; after the tree, one comment per node the user deleted or kept out of the source,
    so a refresh can give the same item the same id, and one per link the user deleted or
    suggestion they rejected, so Claude doesn't add it again."""
    head, _, body = to_outline(base_data(data)).partition("\n---\n")
    head_lines = [head] + [f"// source {name}: {state}" for name, state in source_states]
    tail = []
    for r in data.get("removed") or []:
        line = f"// deleted by the user: #{r['id']} {json.dumps(r.get('label') or '', ensure_ascii=False)}"
        if r.get("parent"):
            line += f" (was under #{r['parent']})"
        tail.append(line)
    b = Base(data)
    for n in data["nodes"]:
        if n.get("stale"):
            tail.append(f"// kept for the user, not in the source: #{n['id']} "
                        f"{json.dumps(b.value(n, 'label'), ensure_ascii=False)}")
    for r in data.get("removedLinks") or []:
        what = "suggestion rejected by the user" if r.get("suggested") else "link deleted by the user"
        tail.append(f"// {what}: #{r.get('from')} -> #{r.get('to')} {r.get('type', 'relates')}")
    return "\n".join(head_lines) + "\n---\n" + body + "".join(t + "\n" for t in tail)


# ---------------------------------------------------------------- sources

def file_hash(path):
    """-> (first 16 hex characters of the file's SHA-256, size in bytes)"""
    digest = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()[:16], os.path.getsize(path)


def _source_path(s, folders):
    for folder in folders:
        path = os.path.join(folder, s.get("name") or "")
        if s.get("name") and os.path.isfile(path):
            return path
    return None


EXTRACT_MARK = ".dtm-extract"  # extract.py names its long text and image copies <stem>.dtm-extract*


def remove_extracts(data, outline_path, *folders):
    """Deletes the files extract.py wrote (<stem>.dtm-extract*) for the outline's name and for
    each source, in `folders`. -> the paths removed."""
    base = os.path.basename(outline_path)
    stems = {base[:-len(".outline.txt")] if base.lower().endswith(".outline.txt") else os.path.splitext(base)[0]}
    stems |= {os.path.splitext(s["name"])[0] for s in data["meta"].get("sources") or [] if s.get("name")}
    prefixes = tuple((stem + EXTRACT_MARK).lower() for stem in stems if stem)
    removed = []
    for folder in dict.fromkeys(os.path.abspath(f) for f in folders):
        try:
            names = os.listdir(folder)
        except OSError:
            continue
        for name in names:
            path = os.path.join(folder, name)
            if name.lower().startswith(prefixes) and os.path.isfile(path):
                try:
                    os.remove(path)
                    removed.append(path)
                except OSError:
                    pass  # in use or read-only: leave it
    return removed


def add_source_hashes(data, *folders):
    """Stores the hash and size of each source found in `folders`, so a refresh can tell whether
    it changed. Only the file name is kept, never its folder. A web source takes them (and a hash
    per page of a site) from the record fetch.py wrote; without one it keeps what it has."""
    records = None
    for s in data["meta"].get("sources") or []:
        if source_type(s.get("name")) == "web":
            if records is None:
                records = fetch_records(*folders)
            rec = records.get(s.get("name"))
            if rec:
                s.pop("pages", None)
                s.update(rec)
            continue
        s.pop("sha256", None)
        s.pop("size", None)
        path = _source_path(s, folders)
        if path:
            s["sha256"], s["size"] = file_hash(path)
    return data




def fetch_records(*folders):
    """-> {url: {sha256, size[, pages]}} from the records fetch.py left in `folders`
    (<name>.dtm-extract[-<source id>].json)."""
    out = {}
    for folder in dict.fromkeys(os.path.abspath(f) for f in folders):
        try:
            names = sorted(os.listdir(folder))
        except OSError:
            continue
        for name in names:
            low = name.lower()
            if EXTRACT_MARK not in low or not low.endswith(".json"):
                continue
            try:
                rec = json.loads(read_text(os.path.join(folder, name)))
            except (OSError, ValueError):
                continue
            if not (isinstance(rec, dict) and isinstance(rec.get("url"), str) and isinstance(rec.get("sha256"), str)):
                continue
            entry = {"sha256": rec["sha256"], "size": rec.get("size", 0)}
            if isinstance(rec.get("pages"), dict):
                entry["pages"] = rec["pages"]
            out[rec["url"]] = entry
    return out


def keep_web_hashes(new, old):
    """A web source that wasn't fetched again keeps the hashes the old map had for it."""
    before = {s.get("name"): s for s in (old.get("meta") or {}).get("sources") or [] if isinstance(s, dict)}
    for s in new["meta"].get("sources") or []:
        was = before.get(s.get("name"))
        if source_type(s.get("name")) == "web" and not s.get("sha256") and was and was.get("sha256"):
            for key in ("sha256", "size", "pages"):
                if key in was:
                    s[key] = was[key]


CHECKBOX = re.compile(r"^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\]\s+)(.*?)\s*$")
TEXT_SOURCES = ("md", "markdown", "txt")


def checkbox(line):
    """A checklist bullet ('- [ ] text', '* [x] text', '1. [ ] text') -> (mark, text), else None."""
    m = CHECKBOX.match(line.rstrip("\r\n"))
    return (m.group(2), m.group(4)) if m else None


def box_hash(text):
    """8 hex characters that find a checklist line again, whatever its place or its spaces."""
    return hashlib.sha256(" ".join(text.split()).encode("utf-8")).hexdigest()[:8]


def add_checkboxes(data, *folders):
    """For each node anchored to one line (line=N) of a Markdown or text source found in
    `folders`, whose line is a checklist bullet, stores src.box: the hash of the line's text, so
    checklist.py can set the box later. Other nodes lose any old src.box."""
    sources = data["meta"].get("sources") or []
    lines_of = {}
    for s in sources:
        path = _source_path(s, folders) if _ext(s.get("name") or "") in TEXT_SOURCES else None
        if path:
            try:
                lines_of[s["id"]] = read_text(path).splitlines()
            except (OSError, UnicodeDecodeError):
                pass
    first = sources[0]["id"] if sources else None
    for n in data["nodes"]:
        src = n.get("src")
        if not isinstance(src, dict):
            continue
        src.pop("box", None)
        lines = lines_of.get(src.get("s") or first)
        line = str(src.get("line") or "")
        if lines and line.isdigit() and 1 <= int(line) <= len(lines):
            found = checkbox(lines[int(line) - 1])
            if found:
                src["box"] = box_hash(found[1])
    return data


def source_states(data, *folders):
    """-> [(name, 'unchanged since the build' | 'changed since the build' | ...)]"""
    out = []
    for s in data["meta"].get("sources") or []:
        path = None if source_type(s.get("name")) == "web" else _source_path(s, folders)
        if source_type(s.get("name")) == "web":
            state = ("a web page: fetch it again with fetch.py --map to see what changed" if s.get("sha256")
                     else "a web page, and the map has no hash to compare")
        elif not path:
            state = "not found next to the map"
        elif not s.get("sha256"):
            state = "found, but the map has no hash to compare"
        else:
            state = "unchanged since the build" if file_hash(path)[0] == s["sha256"] else "changed since the build"
        out.append((s.get("name") or "", state))
    return out


def warnings(data):
    """Things that make a map harder to read. They don't stop the build."""
    out = []
    kids = _children(data["nodes"])
    for n in data["nodes"]:
        words = len(n["label"].split())
        if words > LONG_LABEL_WORDS:
            out.append(f"'{n['label']}' has {words} words; labels read best with 6 or fewer.")
        count = len(kids.get(n["id"], []))
        if count > CROWDED:
            out.append(f"'{n['label']}' has {count} children; consider splitting it into groups.")
        for block in n.get("code") or []:
            lines = block["text"].count("\n") + 1
            if lines > CODE_LINES:
                out.append(f"'{n['label']}' has a code block of {lines} lines; examples read best within {CODE_LINES}: "
                           "keep the part that shows the point.")
    for ln in data.get("links") or []:
        if len(ln.get("label") or "") > LONG_LINK_LABEL:
            out.append(f"The link label '{ln['label']}' is long; link labels read best in a few words.")
    return out


def summary(data):
    kids = _children(data["nodes"])

    def depth(nid, d=0):
        return max([d] + [depth(c["id"], d + 1) for c in kids.get(nid, [])])

    root = kids[None][0]
    links = data.get("links") or []
    suggested = sum(1 for ln in links if ln.get("suggested"))
    return (f"{len(data['nodes'])} nodes, {len(kids.get(root['id'], []))} branches, "
            f"{depth(root['id'])} levels, {len(links)} links" + (f" ({suggested} suggested)" if suggested else ""))


# ---------------------------------------------------------------- data -> outline

def code_fence(block, pad=""):
    """A code block as the lines of a fenced block, indented by `pad`: the fence is longer than any
    run of backticks in the code, so the code can't close it."""
    runs = [len(r) for r in re.findall(r"`+", block["text"])]
    fence = "`" * max(3, max(runs, default=0) + 1)
    lines = [f"{pad}{t.rstrip()}" if t.strip() else "" for t in block["text"].split("\n")]
    return [f"{pad}{fence}{block.get('lang', '')}"] + lines + [f"{pad}{fence}"]


def _quote(value):
    value = str(value)
    if re.fullmatch(r"[^\s\"'{}\\]+", value):
        return value
    return '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"'


def to_outline(data, ids=True):
    """Map data -> outline text, which parse_outline reads back to the same data. ids: True writes
    every node's id, False none, a set only those ids (convert.py: the items a refresh matched)."""
    meta = data["meta"]
    out = [f"title: {meta['title']}"]
    if meta.get("subtitle"):
        out.append(f"subtitle: {meta['subtitle']}")
    out += [f"source: {s['name']}" for s in meta.get("sources", [])]
    out.append(f"lang: {meta.get('lang', 'en')}")
    if meta.get("focus"):
        out.append(f"focus: {meta['focus']}")
    if (data.get("view") or {}).get("layout"):
        out.append(f"layout: {data['view']['layout']}")
    out.append(f"preset: {data['preset']['id']}")
    if meta.get("imported"):
        out.append(f"imported: {meta['imported']}")
    out.append(f"built: {meta.get('built', '')}")
    if meta.get("credit") is False:
        out.append("credit: no")
    out.append(f"id: {meta['id']}")
    out.append("---")
    source_pos = {s["id"]: f"s{i + 1}" for i, s in enumerate(meta.get("sources", []))}
    topic = meta.get("topic")
    kids = _children(data["nodes"])
    links_from = {}
    for ln in data.get("links") or []:
        links_from.setdefault(ln["from"], []).append(ln)

    def walk(n, depth):
        pad = "  " * depth
        attrs = [f"#{n['id']}"] if (ids is True or (ids and not isinstance(ids, bool) and n["id"] in ids)) else []
        if depth == 1 and n.get("side"):
            attrs.append(n["side"])
        if depth >= 1 and n.get("color"):
            attrs.append(f"c{n['color']}")
        for flag in ("closed", "stale"):
            if n.get(flag):
                attrs.append(flag)
        for key in ("kind", "status"):
            if n.get(key):
                attrs.append(f"{key}={_quote(n[key])}")
        for key in ("tags", "edited"):
            if n.get(key):
                attrs.append(f"{key}={_quote(','.join(n[key]))}")
        origin = n.get("origin")
        if origin and not (topic and origin == "claude"):
            attrs.append(f"origin={origin}")
        if n.get("asked"):
            attrs.append(f"asked={_quote(n['asked'])}")
        src = n.get("src") or {}
        if src.get("s") and source_pos.get(src["s"], "s1") != "s1":
            attrs.append(f"src={source_pos[src['s']]}")
        for key, short in ANCHOR_ORDER:
            if src.get(key) is not None:
                attrs.append(f"{short}={_quote(src[key])}")
        line = f"{pad}- {n['label']}"
        if attrs:
            line += " {" + " ".join(attrs) + "}"
        text_lines = (n.get("text") or "").split("\n")
        if text_lines[0]:
            line += f" :: {text_lines[0]}"
        out.append(line)
        inner = pad + "  "
        out.extend(f"{inner}> {t}".rstrip() for t in text_lines[1:])
        for block in n.get("code", []):
            out.extend(code_fence(block, inner))
        out.extend(f"{inner}+ {_one_line(item)}" for item in n.get("list", []))
        out.extend(f"{inner}= {_one_line(k)}: {_one_line(v)}" for k, v in n.get("facts", []))
        out.extend(f"{inner}? {_one_line(q)} :: {_one_line(a)}" for q, a in n.get("quiz", []))
        if n.get("notes"):
            out.extend(f"{inner}~ {t}".rstrip() for t in n["notes"].split("\n"))
        for ln in links_from.get(n["id"], []):
            link = f"{inner}-> #{ln['to']}"
            flag = "user" if ln.get("origin") == "user" else "suggested" if ln.get("suggested") else ""
            if ln.get("type", "relates") != "relates" or ln.get("label") or flag:
                link += f" {ln.get('type', 'relates')}"
            if flag:
                link += f" {flag}"
            if ln.get("label"):
                link += f" :: {ln['label']}"
            out.append(link)
        for c in kids.get(n["id"], []):
            walk(c, depth + 1)

    walk(kids[None][0], 0)
    return "\n".join(out) + "\n"


def _inbox_problems(inbox, ids):
    if not isinstance(inbox, list):
        return ["inbox must be a list of requests."]
    problems, seen, per_item = [], set(), {}
    for i, x in enumerate(inbox):
        if not (isinstance(x, dict) and set(x) <= {"id", "node", "ask", "at"}):
            problems.append(f"inbox[{i}] must be {{id, node, ask, at}}.")
            continue
        if not (isinstance(x.get("id"), str) and ID_RE.match(x["id"])) or x.get("id") in seen:
            problems.append(f"inbox[{i}]: the id must be unique, with only letters, digits, '-' and '_'.")
        seen.add(x.get("id"))
        if x.get("node") not in ids:
            problems.append(f"inbox[{i}]: node must be an item of the map.")
        ask = x.get("ask")
        if not (isinstance(ask, str) and ask.strip() and len(ask) <= ASK_MAX):
            problems.append(f"inbox[{i}]: ask must be text of up to {ASK_MAX} characters.")
        if not (isinstance(x.get("at"), str) and DATE_RE.match(x["at"])):
            problems.append(f"inbox[{i}]: at must be a date, YYYY-MM-DD.")
        per_item[x.get("node")] = per_item.get(x.get("node"), 0) + 1
    if len(inbox) > INBOX_MAX:
        problems.append(f"The inbox has {len(inbox)} requests; the most is {INBOX_MAX}.")
    if any(k > INBOX_ITEM_MAX for k in per_item.values()):
        problems.append(f"An item has more than {INBOX_ITEM_MAX} requests.")
    return problems


def inbox_text(data):
    """The requests to Claude, each with what Claude needs to answer it: the item's place, its
    outline lines (text, details, anchor) and the names of what's inside it."""
    meta = data["meta"]
    by_id = {n["id"]: n for n in data["nodes"]}
    kids = _children(data["nodes"])
    names = [s["name"] for s in meta.get("sources", [])]
    out = [f"Requests to Claude in the doc-to-map map {json.dumps(meta['title'], ensure_ascii=False)}",
           f"Map id: {meta.get('id', '')}",
           "Sources: " + (", ".join(f"s{i + 1} {n}" for i, n in enumerate(names)) if names
                          else "none (a topic map: answer from your own knowledge)"),
           f"Language: {meta.get('lang', 'en')} · preset: {data['preset']['id']}"]
    inbox = data.get("inbox") or []
    if not inbox:
        return "\n".join(out + ["", "No requests: the inbox is empty."]) + "\n"
    for x in inbox:
        n = by_id[x["node"]]
        path, p = [], n
        while p is not None:
            path.append(p["label"])
            p = by_id.get(p.get("parent"))
        one = {"format": FORMAT, "version": SCHEMA, "meta": dict(meta, title="-"), "preset": data["preset"],
               "nodes": [dict(n, parent=None)], "links": []}
        body = to_outline(one).partition("\n---\n")[2].rstrip("\n").split("\n")
        out += ["", f"@{x['id']} · {x['at']} · {json.dumps(x['ask'], ensure_ascii=False)}",
                "  on: " + " › ".join(reversed(path))]
        out += ["  " + line for line in body]
        inside = [c["label"] for c in kids.get(n["id"], [])]
        if inside:
            out.append("  inside: " + "; ".join(inside))
    return "\n".join(out) + "\n"


def parse_answers(text, data):
    """answers.txt -> {request id: [nodes]} and the links, checked against the map. Each block
    starts with '@<request id>'; its outline lines (indent 0 and deeper) become items under the
    item the request is on: origin claude, asked = the request. Raises MapError."""
    problems = []
    lines = text.lstrip("\ufeff").splitlines()
    inbox = {x["id"]: x for x in data.get("inbox") or []}
    by_id = {n["id"]: n for n in data["nodes"]}
    blocks, current = [], None
    for i, raw in enumerate(lines):
        s = raw.strip()
        m = ASK_RE.match(s)
        if m:
            current = (m.group(1), i)
            blocks.append(current)
        elif s and not s.startswith("//") and current is None:
            problems.append(f"line {i + 1}: answers start with a '@<request id>' line, such as @a1.")
    if not blocks:
        problems.append("No answers: write '@<request id>', then the items that answer it.")
    preset = data["preset"]
    source_ids = {s["id"] for s in data["meta"].get("sources", [])}
    topic = not source_ids
    used, done, answers, all_links = {n["id"] for n in data["nodes"]}, set(), {}, []
    for k, (rid, start) in enumerate(blocks):
        end = blocks[k + 1][1] if k + 1 < len(blocks) else len(lines)
        at = f"line {start + 1}"
        if rid not in inbox:
            problems.append(f"{at}: @{rid} isn't a request in the inbox.")
            continue
        if rid in done:
            problems.append(f"{at}: @{rid} is answered twice. Put all its items in one block.")
            continue
        done.add(rid)
        # The block as an outline: a stand-in root on the '@' line, the block's lines under it.
        fake = [""] * len(lines)
        fake[start] = "- answers"
        for j in range(start + 1, end):
            fake[j] = "  " + lines[j] if lines[j].strip() else ""
        block_problems = []
        nodes, links = _parse_body(fake, 0, block_problems)
        stand_in = nodes[0] if nodes else None
        items = nodes[1:]
        if not items:
            block_problems.append(f"{at}: @{rid} has no items. Answer it with at least one '- ' line.")
        for nd in items:
            bad = [key for key in ("origin", "asked", "edited", "side", "color", "stale")
                   if key in nd and (key != "origin" or nd[key] != "claude")]
            if bad:
                block_problems.append(f"line {nd['_line']}: {', '.join(sorted(set(bad)))} can't go on an answer.")
            if "notes" in nd:
                block_problems.append(f"line {nd['_line']}: '~' notes are the user's; put the answer in the text.")
        for j in range(start + 1, end):
            st = lines[j].strip()
            if st and not st.startswith("//") and not (st == "-" or st.startswith("- ")) and \
                    len(lines[j]) - len(lines[j].lstrip()) == 0:
                block_problems.append(f"line {j + 1}: details go under an item; indent them two spaces.")
        _assign_ids(items, block_problems, used)
        for nd in items:
            used.add(nd["id"])
            if nd["id"] in by_id:
                block_problems.append(f"line {nd['_line']}: #{nd['id']} is already an item of the map.")
            nd.pop("origin", None)
            _check_node(nd, preset, topic, source_ids, block_problems)
        ids = {nd["id"] for nd in items} | set(by_id)
        good_links = [ln for ln in links if ln["_from"] is not stand_in]  # unindented: reported above
        out_links = _resolve_links(good_links, ids, block_problems)
        problems += block_problems
        if block_problems:
            continue
        ask = inbox[rid]["ask"].replace("\n", " ").strip()[:ASK_MAX]
        out = []
        for nd in items:
            o = {"id": nd["id"], "parent": inbox[rid]["node"] if nd["_parent"] is stand_in else nd["_parent"]["id"],
                 "label": nd["label"]}
            for key in NODE_KEYS[3:]:
                if key in nd:
                    o[key] = nd[key]
            o["origin"], o["asked"] = "claude", ask
            if o.get("src"):
                o["src"].setdefault("s", "s1")
            out.append(o)
        answers[rid] = out
        all_links += out_links
    if problems:
        raise MapError(problems)
    return answers, all_links


def apply_answers(data, answers, links, today):
    """Adds the answers to the map (after what's inside each asked item), takes the answered
    requests out of the inbox and records the new items for the page's What changed view."""
    data = json.loads(json.dumps(data))
    order = {n["id"]: i for i, n in enumerate(data["nodes"])}
    new_nodes, top = [], []
    for rid, items in answers.items():
        new_nodes += items
        top += [n["id"] for n in items if n["parent"] in order]
    data["nodes"] += new_nodes
    used = {ln.get("id") for ln in data.get("links") or []}
    k = 1
    for ln in links:
        while f"l{k}" in used:
            k += 1
        ln["id"] = f"l{k}"
        used.add(ln["id"])
        data.setdefault("links", []).append(ln)
    data["inbox"] = [x for x in data.get("inbox") or [] if x["id"] not in answers]
    old = (data.get("answered") or {}).get("items") or []
    data["answered"] = {"at": today, "items": old + [x for x in top if x not in old]}
    fill_defaults(data)
    return validate_data(data)


def keep_answers(old, new, ids):
    """A rebuild or refresh keeps the typed answers on items that remain, and what Claude graded last."""
    answers = [a for a in old.get("answers") or [] if isinstance(a, dict) and a.get("node") in ids]
    if answers:
        new["answers"] = answers
    else:
        new.pop("answers", None)
    graded = old.get("graded")
    kept = {a.get("id") for a in answers}
    if isinstance(graded, dict) and isinstance(graded.get("ids"), list) and any(x in kept for x in graded["ids"]):
        new["graded"] = dict(graded, ids=[x for x in graded["ids"] if x in kept])
    else:
        new.pop("graded", None)


def _answers_problems(answers, ids):
    if not isinstance(answers, list):
        return ["answers must be a list of typed answers."]
    problems, seen = [], set()
    for i, a in enumerate(answers):
        at = f"answers[{i}]"
        if not isinstance(a, dict) or set(a) - {"id", "node", "card", "front", "typed", "at", "said", "check", "grade"}:
            problems.append(f"{at} must be {{id, node, card, front, typed, at, said, check, grade}}.")
            continue
        if not (isinstance(a.get("id"), str) and ANSWER_ID_RE.match(a["id"])) or a["id"] in seen:
            problems.append(f"{at}: the id must be unique, t and a number.")
        seen.add(a.get("id"))
        if a.get("node") not in ids:
            problems.append(f"{at}: node must be an item of the map.")
        if not (isinstance(a.get("card"), str) and CARD_RE.match(a["card"])):
            problems.append(f"{at}: card must be q0 to q9, t or k.")
        if not (isinstance(a.get("front"), str) and len(a["front"]) <= FRONT_MAX):
            problems.append(f"{at}: front must be text of up to {FRONT_MAX} characters.")
        if not (isinstance(a.get("typed"), str) and a["typed"].strip() and len(a["typed"]) <= TYPED_MAX):
            problems.append(f"{at}: typed must be text of up to {TYPED_MAX} characters.")
        if not (isinstance(a.get("at"), str) and DATE_RE.match(a["at"])):
            problems.append(f"{at}: at must be a date, YYYY-MM-DD.")
        if a.get("said") not in RESULTS:
            problems.append(f"{at}: said must be knew, partly or not.")
        c = a.get("check")
        if c is not None and not (isinstance(c, list) and len(c) == 2 and all(isinstance(x, int) and not isinstance(x, bool) for x in c)
                                  and 0 <= c[0] <= c[1]):
            problems.append(f"{at}: check must be [found, of].")
        g = a.get("grade")
        if g is not None and not (isinstance(g, dict) and set(g) <= {"verdict", "note", "at"} and g.get("verdict") in RESULTS
                                  and isinstance(g.get("note"), str) and len(g["note"]) <= NOTE_MAX
                                  and isinstance(g.get("at"), str) and DATE_RE.match(g["at"])):
            problems.append(f"{at}: grade must be {{verdict, note, at}}.")
    if len(answers) > ANSWERS_MAX:
        problems.append(f"The map keeps {len(answers)} typed answers; the most is {ANSWERS_MAX}.")
    return problems


def _card_back(data, node, card):
    """The answer side of one of an item's study cards, as plain lines (study.js cards())."""
    if card.startswith("q"):
        quiz = node.get("quiz") or []
        k = int(card[1:])
        return [quiz[k][1]] if k < len(quiz) else []
    if card == "t":
        return ([node["text"]] if node.get("text") else []) + \
            [line for b in node.get("code") or [] for line in code_fence(b)] + \
            [f"- {x}" for x in node.get("list") or []] + [f"{f[0]}: {f[1]}" for f in node.get("facts") or []]
    return [f"- {c['label']}" for c in data["nodes"] if c.get("parent") == node["id"]]


def answers_text(data):
    """The typed answers waiting for Claude's grade, each with what grading needs: the item's place
    and anchor, the card's question, what the map says, the typed answer and the user's result."""
    meta = data["meta"]
    by_id = {n["id"]: n for n in data["nodes"]}
    names = [s["name"] for s in meta.get("sources", [])]
    out = [f"Answers to grade in the doc-to-map map {json.dumps(meta['title'], ensure_ascii=False)}",
           f"Map id: {meta.get('id', '')}",
           "Sources: " + (", ".join(f"s{i + 1} {n}" for i, n in enumerate(names)) if names
                          else "none (a topic map: grade from your own knowledge)"),
           f"Language: {meta.get('lang', 'en')} · preset: {data['preset']['id']}"]
    waiting = [a for a in data.get("answers") or [] if not a.get("grade")]
    if not waiting:
        return "\n".join(out + ["", "No answers to grade."]) + "\n"
    for a in waiting:
        n = by_id[a["node"]]
        path, p = [], n
        while p is not None:
            path.append(p["label"])
            p = by_id.get(p.get("parent"))
        one = {"format": FORMAT, "version": SCHEMA, "meta": dict(meta, title="-"), "preset": data["preset"],
               "nodes": [{k: v for k, v in n.items() if k in ("id", "label", "src")} | {"parent": None}], "links": []}
        item = to_outline(one).partition("\n---\n")[2].strip().split("\n")[0]
        out += ["", f"@{a['id']} · {a['at']} · on: " + " › ".join(reversed(path)), f"  item: {item}",
                f"  question: {a['front']}"]
        back = _card_back(data, n, a["card"])
        out += ["  the map says: " + (back[0] if back else "(nothing now: the item changed)")] + [f"    {x}" for x in back[1:]]
        out += [f"  typed: {json.dumps(a['typed'], ensure_ascii=False)}",
                f"  the user said: {a['said']}" + (f" (the page found {a['check'][0]} of {a['check'][1]} key terms)" if a.get("check") else "")]
    return "\n".join(out) + "\n"


def parse_grades(text, data):
    """grades.txt -> {answer id: (verdict, note)}, checked against the map: one line per answer,
    '@t1 partly :: note'. Raises MapError."""
    problems, grades = [], {}
    waiting = {a["id"] for a in data.get("answers") or [] if not a.get("grade")}
    graded = {a["id"] for a in data.get("answers") or [] if a.get("grade")}
    for i, raw in enumerate(text.lstrip("\ufeff").splitlines()):
        s = raw.strip()
        if not s or s.startswith("//"):
            continue
        at = f"line {i + 1}"
        m = GRADE_RE.match(s)
        if not m:
            problems.append(f"{at}: write '@<answer id> knew|partly|not :: <note>', such as @t1 partly :: ….")
            continue
        aid, verdict, note = m.group(1), m.group(2), " ".join(m.group(3).split())
        if aid in graded:
            problems.append(f"{at}: @{aid} is graded already.")
        elif aid not in waiting:
            problems.append(f"{at}: @{aid} isn't an answer waiting for a grade.")
        elif aid in grades:
            problems.append(f"{at}: @{aid} is graded twice.")
        elif not note:
            problems.append(f"{at}: @{aid} needs a note: what was right, and what was missing or wrong.")
        elif len(note) > NOTE_MAX:
            problems.append(f"{at}: the note on @{aid} is {len(note)} characters; the most is {NOTE_MAX}.")
        else:
            grades[aid] = (verdict, note)
    if not grades and not problems:
        problems.append("No grades: write one '@<answer id> knew|partly|not :: <note>' line per answer.")
    if problems:
        raise MapError(problems)
    return grades


def _track(n, field, before):
    """Marks a field as the user's edit, keeping its old value (track in edit.js)."""
    orig, edited = n.get("orig") or {}, n.get("edited") or []
    if field not in orig and field not in edited:
        orig[field] = before
        edited.append(field)
    elif field in orig and orig[field] == n.get(field):
        del orig[field]
        edited = [k for k in edited if k != field]
    if edited:
        n["edited"] = edited
    else:
        n.pop("edited", None)
    if orig:
        n["orig"] = orig
    else:
        n.pop("orig", None)


def apply_grades(data, grades, today):
    """Adds Claude's grades to the answers. Claude's grade counts: where it differs from the user's
    result, the item's study record is fixed (the counts; ok and half, and in the study preset the
    status, only when the answer is the item's latest result). Then only the last graded answer of
    each card stays, with every answer still waiting, and `graded` lists what was graded now."""
    data = json.loads(json.dumps(data))
    answers = data.get("answers") or []
    study = data.setdefault("study", {})
    by_id = {n["id"]: n for n in data["nodes"]}
    preset = data["preset"]
    tones = {"knew": "done", "partly": "partial", "not": "todo"}
    latest = {}
    for i, a in enumerate(answers):
        latest[a["node"]] = i
    for i, a in enumerate(answers):
        if a["id"] not in grades:
            continue
        verdict, note = grades[a["id"]]
        a["grade"] = {"verdict": verdict, "note": note, "at": today}
        rec = study.get(a["node"])
        if verdict == a["said"] or not rec:
            continue
        for result, change in ((a["said"], -1), (verdict, 1)):
            if result in ("knew", "partly"):
                rec[result] = max(0, rec.get(result, 0) + change)
        if not rec.get("partly"):
            rec.pop("partly", None)
        current = "knew" if rec.get("ok") else "partly" if rec.get("half") else "not"
        if latest[a["node"]] == i and rec.get("last") == a["at"] and current == a["said"]:
            rec["ok"] = verdict == "knew"
            if verdict == "partly":
                rec["half"] = True
            else:
                rec.pop("half", None)
            want = next((k for k, v in (preset.get("statuses") or {}).items() if v.get("tone") == tones[verdict]), None)
            n = by_id[a["node"]]
            if preset.get("id") == "study" and want and n.get("status") != want:
                before = n.get("status")
                n["status"] = want
                if n.get("origin") != "user":
                    _track(n, "status", before)
    last = {}
    for i, a in enumerate(answers):
        if a.get("grade"):
            last[(a["node"], a["card"])] = i
    data["answers"] = [a for i, a in enumerate(answers) if not a.get("grade") or last[(a["node"], a["card"])] == i]
    data["graded"] = {"at": today, "ids": [a["id"] for a in data["answers"] if a["id"] in grades]}
    return validate_data(data)


def _quiz_ok(quiz):
    return isinstance(quiz, list) and 0 < len(quiz) <= QUIZ_MAX and all(
        isinstance(p, list) and len(p) == 2 and all(isinstance(x, str) and x.strip() and "\n" not in x for x in p)
        and len(p[0]) <= QUESTION_MAX and not BAD_LABEL.search(p[0]) and len(p[1]) <= ANSWER_MAX for p in quiz)


def _study_ok(entry):
    """One item's study record: {seen, knew, partly, last: 'YYYY-MM-DD', ok, half}, written by the
    page's study mode (partly and half only when there are any)."""
    if not isinstance(entry, dict) or set(entry) - {"seen", "knew", "partly", "last", "ok", "half"}:
        return False
    count = lambda x: isinstance(x, int) and not isinstance(x, bool) and x >= 0  # noqa: E731
    seen, knew, partly = entry.get("seen"), entry.get("knew"), entry.get("partly", 0)
    return (count(seen) and count(knew) and count(partly) and knew + partly <= seen and isinstance(entry.get("ok"), bool)
            and isinstance(entry.get("half", False), bool) and not (entry.get("ok") and entry.get("half"))
            and isinstance(entry.get("last"), str) and bool(DATE_RE.match(entry["last"])))


def _one_line(s):
    return " ".join(str(s).split())


def to_id_tree(data):
    kids = _children(data["nodes"])
    out = []

    def walk(n, depth):
        out.append(f"{'  ' * depth}{n['id']}  {n['label']}")
        for c in kids.get(n["id"], []):
            walk(c, depth + 1)

    walk(kids[None][0], 0)
    return "\n".join(out) + "\n"


# ---------------------------------------------------------------- Mermaid

TONE_MARK = {"done": "✅", "partial": "🟡", "todo": "⬜", "open": "❓", "parked": "⏸️",
             "closed": "☑️", "risk": "⚠️", "blocked": "⛔"}


def _mermaid_label(s):
    s = re.sub(r"[()\[\]{}]", " ", s)
    s = re.sub(r":{2,}", ":", s)
    s = re.sub(r"\s+", " ", s).strip().lstrip("-").strip()
    return s or "·"


def to_mermaid(data):
    """A read-only Mermaid mind map note (Obsidian renders it). Labels and status only."""
    meta = data["meta"]
    statuses = data["preset"].get("statuses", {})
    names = ", ".join(s["name"] for s in meta.get("sources", [])) or "Claude's own knowledge, no source document"
    out = [f"Source: {names} · {meta.get('built', '')}"]
    if meta.get("focus"):
        out.append(meta["focus"])
    out += ["", "```mermaid", "mindmap"]
    kids = _children(data["nodes"])

    def walk(n, depth):
        label = _mermaid_label(n["label"])
        if depth == 0:
            out.append(f"  root(({label}))")
        else:
            tone = statuses.get(n.get("status"), {}).get("tone")
            mark = TONE_MARK.get(tone, "") + " " if n.get("status") else ""
            out.append(f"{'  ' * (depth + 1)}{mark}{label}")
        for c in kids.get(n["id"], []):
            walk(c, depth + 1)

    walk(kids[None][0], 0)
    out.append("```")
    return "\n".join(out) + "\n"


# ---------------------------------------------------------------- page

def _read_page(name):
    with open(os.path.join(PAGE_DIR, name), encoding="utf-8") as f:
        return f.read()


def json_block(data):
    """The data as JSON that is safe inside a <script> element."""
    return _safe_json(data, indent=1)


def _safe_json(value, indent=None):
    text = json.dumps(value, ensure_ascii=False, indent=indent, separators=None if indent else (",", ":"))
    return text.replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026")


LATIN = ("U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,"
         "U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD")
LATIN_EXT = ("U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,"
             "U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF")
# The embedded fonts: variable woff2 (weights 200-800), Latin and Latin Extended subsets, under
# the OFL (page/fonts/OFL.txt). Characters outside them fall back to the system font.
FONTS = (
    ("Atkinson Hyperlegible Next", "atkinson-next-latin.woff2", LATIN),
    ("Atkinson Hyperlegible Next", "atkinson-next-latin-ext.woff2", LATIN_EXT),
    ("Atkinson Hyperlegible Mono", "atkinson-mono-latin.woff2", LATIN),
    ("Atkinson Hyperlegible Mono", "atkinson-mono-latin-ext.woff2", LATIN_EXT),
)
PAGE_SCRIPTS = ("i18n.js", "core.js", "edit.js", "study.js", "quiz.js", "export.js", "app.js")


def font_css():
    """The @font-face rules, with each font inlined as a data URL, so the map works offline."""
    rules = []
    for family, name, unicode_range in FONTS:
        with open(os.path.join(PAGE_DIR, "fonts", name), "rb") as f:
            b64 = base64.b64encode(f.read()).decode("ascii")
        rules.append(f'@font-face {{ font-family: "{family}"; font-style: normal; font-weight: 200 800; '
                     f'font-display: swap; src: url(data:font/woff2;base64,{b64}) format("woff2"); '
                     f'unicode-range: {unicode_range}; }}')
    return "\n".join(rules) + "\n"


# Formulas ($...$, $$...$$): a map with one carries KaTeX (page/katex: its code, its style and its
# woff2 fonts, under the MIT License in page/katex/LICENSE). Maps without formulas stay as they were.
KATEX_VERSION = "0.19.1"
_DIGITS = "0123456789"
_KATEX_FONT = re.compile(r'src:url\(fonts/(KaTeX_[\w-]+)\.woff2\) format\("woff2"\)'
                         r'(?:,url\(fonts/\1\.woff\) format\("woff"\))?(?:,url\(fonts/\1\.ttf\) format\("truetype"\))?')


def split_math(s):
    """Text -> its parts, {"text": ...}, {"code", "src"} (`code`, never math) or {"tex", "display",
    "src"}: splitMath in page/core.js, same rules."""
    s = "" if s is None else str(s)
    out, text, i = [], [], 0

    def flush():
        if text:
            out.append({"text": "".join(text)})
            text.clear()

    while i < len(s):
        ch = s[i]
        if ch == "\\" and s[i + 1:i + 2] == "$":
            text.append("$")
            i += 2
        elif ch == "`":
            n = len(s[i:]) - len(s[i:].lstrip("`"))
            end = _close_code(s, i + n, n)
            if end >= 0:
                flush()
                out.append({"code": _code_span(s[i + n:end]), "src": s[i:end + n]})
                i = end + n
            else:
                text.append("`" * n)
                i += n
        elif ch != "$":
            text.append(ch)
            i += 1
        elif s[i + 1:i + 2] == "$":
            end = _close_display(s, i + 2)
            if end >= 0 and s[i + 2:end].strip():
                flush()
                out.append({"tex": s[i + 2:end].strip(), "display": True, "src": s[i:end + 2]})
                i = end + 2
            else:
                text.append("$$")
                i += 2
        else:
            end = _close_inline(s, i + 1) if i + 1 < len(s) and not s[i + 1].isspace() else -1
            if end >= 0:
                flush()
                out.append({"tex": s[i + 1:end], "display": False, "src": s[i:end + 1]})
                i = end + 1
            else:
                text.append("$")
                i += 1
    flush()
    return out


def _close_code(s, start, n):
    """Where the run of exactly n backticks that closes a code span starts, on the same line, or -1."""
    j = start
    while j < len(s):
        if s[j] == "\n":
            return -1
        if s[j] == "`":
            k = j
            while k < len(s) and s[k] == "`":
                k += 1
            if k - j == n:
                return j
            j = k
        else:
            j += 1
    return -1


def _code_span(c):
    """A code span's text: \\$ is a dollar sign, as everywhere in the text; one space inside each
    end goes, as in Markdown, so `` `x` `` shows `x`."""
    c = c.replace("\\$", "$")
    return c[1:-1] if len(c) > 2 and c[0] == " " and c[-1] == " " and c.strip() else c


def _close_display(s, start):
    j = start
    while j < len(s) - 1:
        if s[j] == "\\":
            j += 1
        elif s[j] == "$" and s[j + 1] == "$":
            return j
        j += 1
    return -1


def _close_inline(s, start):
    j = start
    while j < len(s):
        c = s[j]
        if c == "\\":
            j += 1
        elif c == "\n":
            return -1
        elif c == "$" and not (j + 1 < len(s) and s[j + 1] in _DIGITS):
            return -1 if s[j - 1].isspace() else j
        j += 1
    return -1


def has_math(s):
    return any("tex" in p for p in split_math(s))


def map_has_math(data):
    """True when the map's title or any item's text has a formula: such a map carries KaTeX."""
    meta = data.get("meta") or {}
    texts = [meta.get("title"), meta.get("subtitle")]
    for n in data.get("nodes") or []:
        texts += [n.get("label"), n.get("text"), n.get("notes")]
        texts += n.get("list") or []
        for pair in (n.get("facts") or []) + (n.get("quiz") or []):
            texts += list(pair)
    return any(isinstance(t, str) and "$" in t and has_math(t) for t in texts)


def katex_parts():
    """KaTeX's (style, script): the style with each woff2 font inlined as a data URL, the script
    with KaTeX's licence in a comment."""
    def inline(m):
        with open(os.path.join(PAGE_DIR, "katex", "fonts", m.group(1) + ".woff2"), "rb") as f:
            b64 = base64.b64encode(f.read()).decode("ascii")
        return f'src:url(data:font/woff2;base64,{b64}) format("woff2")'
    style = _KATEX_FONT.sub(inline, _read_page(os.path.join("katex", "katex.min.css")))
    if "url(fonts/" in style:
        raise MapError(["page/katex/katex.min.css names a font that isn't inlined."])
    licence = _read_page(os.path.join("katex", "LICENSE")).strip()
    if "*/" in licence:
        raise MapError(["page/katex/LICENSE can't go in a script comment."])
    script = (f"/*! KaTeX {KATEX_VERSION} (https://katex.org), here because this map has formulas.\n"
              f"{licence}\n*/\n" + _read_page(os.path.join("katex", "katex.min.js")))
    return style + "\n", script


def render_page(data):
    """Map data -> the whole HTML page. The page code comes from page/ and is never written by Claude."""
    script = "\n".join(_read_page(name) for name in PAGE_SCRIPTS)
    style = font_css() + _read_page("style.css")
    if map_has_math(data):
        katex_style, katex_script = katex_parts()
        style = font_css() + katex_style + _read_page("style.css")
        script = katex_script + "\n" + script
    licence = _read_page(os.path.join("fonts", "OFL.txt")).strip()
    if "</script" in script.lower() or "</style" in style.lower():
        raise MapError(["The page code contains a closing </script> or </style> tag."])
    if "-->" in licence or "<!--" in licence:
        raise MapError(["page/fonts/OFL.txt can't go in an HTML comment."])
    parts = {
        "{{lang}}": html.escape(data["meta"].get("lang") or "en", quote=True),
        "{{title}}": html.escape(data["meta"]["title"]),
        "{{version}}": VERSION,
        "{{repo}}": REPO,
        "{{fontlicence}}": licence,
        "/*@style@*/": style,
        "/*@script@*/": script,
        "/*@presets@*/": _safe_json(preset_catalogue(data["meta"].get("lang"))),
        "/*@data@*/": json_block(data),
    }
    template = _read_page("template.html")
    missing = [k for k in parts if k not in template]
    if missing:
        raise MapError([f"page/template.html is missing {', '.join(missing)}."])
    return re.sub(r"\{\{\w+\}\}|/\*@\w+@\*/", lambda m: parts.get(m.group(0), m.group(0)), template)


LIBRARY_MARK = '<meta name="generator" content="doc-to-map library'


def render_library(lib):
    """Library data (library.py) -> the whole library page, built like a map's page."""
    script = "\n".join(_read_page(name) for name in ("i18n.js", "library.js"))
    style = font_css() + _read_page("style.css") + _read_page("library.css")
    licence = _read_page(os.path.join("fonts", "OFL.txt")).strip()
    if "</script" in script.lower() or "</style" in style.lower():
        raise MapError(["The page code contains a closing </script> or </style> tag."])
    parts = {
        "{{lang}}": html.escape(lib.get("lang") or "en", quote=True),
        "{{title}}": html.escape(lib["title"]),
        "{{version}}": VERSION,
        "{{repo}}": REPO,
        "{{fontlicence}}": licence,
        "/*@style@*/": style,
        "/*@script@*/": script,
        "/*@data@*/": _safe_json(lib),
    }
    template = _read_page("library.html")
    return re.sub(r"\{\{\w+\}\}|/\*@\w+@\*/", lambda m: parts.get(m.group(0), m.group(0)), template)


def extract_data(page):
    """The map data embedded in a doc-to-map page."""
    m = DATA_BLOCK.search(page)
    if not m:
        raise MapError(["This page has no doc-to-map data block. Is it a map made with doc-to-map?"])
    try:
        return json.loads(m.group(2))
    except ValueError as e:
        raise MapError([f"The map's data block isn't valid JSON: {e}."])


def read_text(path):
    with open(path, encoding="utf-8-sig") as f:
        return f.read()


def join_parts(paths):
    """An outline written in parts (the first file holds the header and the root, the others the
    branches, in order) -> (the whole text, relabel). relabel(problems) turns 'line N' in the
    parser's messages into '<file> line M', the file's own line."""
    lines, starts = [], []
    for path in paths:
        starts.append((len(lines), os.path.basename(path)))
        lines += read_text(path).splitlines()

    def where(match):
        n = int(match.group(1))
        for offset, name in reversed(starts):
            if n > offset:
                return f"{name} line {n - offset}"
        return match.group(0)

    def relabel(problems):
        return [re.sub(r"\bline (\d+)", where, p) for p in problems]

    return "\n".join(lines) + "\n", relabel


def write_text(path, text):
    """Writes through a temporary file, so a failed write never leaves half a map."""
    folder = os.path.dirname(os.path.abspath(path))
    os.makedirs(folder, exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)
    os.replace(tmp, path)
