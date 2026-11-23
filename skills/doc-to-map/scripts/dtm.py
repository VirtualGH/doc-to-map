"""Shared code for doc-to-map: the outline format, the map data and the page.

Standard library only, Python 3.8 or later.
"""
import datetime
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
LINK_TYPES = ("relates", "depends-on", "blocks", "contradicts", "example-of", "supports")
ORIGINS = ("source", "user", "claude")
TONES = ("done", "partial", "todo", "open", "parked", "closed", "risk", "blocked")
HEADER_KEYS = ("title", "subtitle", "source", "lang", "focus", "preset", "built", "credit", "id")
NODE_KEYS = ("id", "parent", "label", "text", "list", "facts", "kind", "status", "tags",
             "origin", "edited", "src", "side", "color", "closed")
ANCHORS = {"p": "page", "page": "page", "line": "line", "h": "heading", "heading": "heading",
           "cell": "cell", "region": "region"}
ANCHOR_ORDER = (("page", "p"), ("line", "line"), ("heading", "h"), ("cell", "cell"), ("region", "region"))
ID_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}\Z")
LANG_RE = re.compile(r"[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*\Z")
TEXT_SEP = re.compile(r"\s::(?:\s|\Z)")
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


def load_preset(name):
    """The preset as embedded in a map: id, name, kinds and statuses."""
    path = os.path.join(PRESET_DIR, f"{name}.json")
    if not re.fullmatch(r"[a-z0-9-]+", name or "") or not os.path.isfile(path):
        raise MapError([f"Unknown preset '{name}'. Use one of: {', '.join(preset_names())}."])
    with open(path, encoding="utf-8") as f:
        p = json.load(f)
    return {"id": p["id"], "name": p["name"], "kinds": p.get("kinds", {}), "statuses": p.get("statuses", {})}


# ---------------------------------------------------------------- outline -> data

def parse_outline(text, today=None):
    """Outline text -> map data. Raises MapError listing every problem, with line numbers."""
    problems = []
    lines = text.lstrip("﻿").splitlines()
    header, start = _parse_header(lines, problems)
    nodes, links = _parse_body(lines, start, problems)

    preset = None
    try:
        preset = load_preset(header.get("preset") or "generic")
    except MapError as e:
        problems.extend(e.problems)

    sources = [{"id": f"s{i + 1}", "name": name, "type": _ext(name)} for i, name in enumerate(header["sources"])]
    topic = not sources
    title = header.get("title", "").strip()
    if not title:
        problems.append("The header needs a 'title:' line.")
    lang = header.get("lang") or "en"
    if not LANG_RE.match(lang):
        problems.append(f"lang '{lang}' isn't a language code such as en, it or pt-BR.")
    built = header.get("built") or (today or datetime.date.today()).isoformat()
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

    _assign_ids(nodes, problems)
    source_ids = {s["id"] for s in sources}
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
            "nodes": out_nodes, "links": out_links, "inbox": [], "study": {}, "view": {}}
    fill_defaults(data)
    return data


def _ext(name):
    base = os.path.basename(name)
    return base.rsplit(".", 1)[-1].lower() if "." in base else ""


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


def _parse_body(lines, start, problems):
    nodes, links, stack, roots = [], [], [], []
    for i in range(start, len(lines)):
        lineno = i + 1
        expanded = lines[i].rstrip().expandtabs(4)
        s = expanded.strip()
        if not s or s.startswith("//"):
            continue
        indent = len(expanded) - len(expanded.lstrip(" "))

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
        elif s == ">" or s.startswith("> "):
            more = s[2:].strip()
            target["text"] = target["text"] + "\n" + more if target.get("text") else more
        else:
            problems.append(f"line {lineno}: unknown line. Nodes start with '- '; details with '+ ', '= ', '> ' or '-> '.")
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
        elif tok == "closed":
            node["closed"] = True
        elif not eq:
            problems.append(f"line {lineno}: unknown attribute '{tok}'.")
        elif key in ("kind", "status", "origin"):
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
    if not toks or len(toks) > 2:
        problems.append(f"line {lineno}: write a link as '-> #id type :: label' (type and label are optional).")
        return
    link = {"_from": source, "to": toks[0].lstrip("#"), "type": toks[1] if len(toks) > 1 else "relates",
            "_line": lineno}
    if label.strip():
        link["label"] = label.strip()
    links.append(link)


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


def _assign_ids(nodes, problems):
    used = set()
    for nd in nodes:
        if "id" in nd:
            if not ID_RE.match(nd["id"]):
                problems.append(f"line {nd['_line']}: id '#{nd['id']}' may use only letters, digits, '-' and '_'.")
            elif nd["id"] in used:
                problems.append(f"line {nd['_line']}: id '#{nd['id']}' is used twice.")
            used.add(nd["id"])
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
    if ("side" in nd or "color" in nd) and _depth(nd) != 1:
        problems.append(f"{at}: left, right and c1..c9 go only on branches (the root's children).")
    src = nd.get("src")
    if src:
        if not source_ids:
            problems.append(f"{at}: a source anchor needs a 'source:' line in the header.")
        else:
            src.setdefault("s", "s1")
            if src["s"] not in source_ids:
                problems.append(f"{at}: src={src['s']} doesn't match a source; they are {', '.join(sorted(source_ids))}.")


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
        if not isinstance(label, str) or not label.strip() or "\n" in label or " :: " in label:
            problems.append(f"{at}: the label must be one line of text, without ' :: '.")
        if n.get("parent") is None:
            roots.append(n)
        if "text" in n and not isinstance(n["text"], str):
            problems.append(f"{at}: text must be a string.")
        for key in ("list", "tags", "edited"):
            if key in n and not (isinstance(n[key], list) and all(isinstance(x, str) for x in n[key])):
                problems.append(f"{at}: {key} must be a list of strings.")
        if "facts" in n and not (isinstance(n["facts"], list) and all(
                isinstance(f, list) and len(f) == 2 and all(isinstance(x, str) for x in f) for f in n["facts"])):
            problems.append(f"{at}: facts must be a list of [name, value] pairs.")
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
        if "src" in n and not isinstance(n["src"], dict):
            problems.append(f"{at}: src must be an object.")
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
    for i, ln in enumerate(data.get("links") or []):
        if not isinstance(ln, dict) or ln.get("from") not in ids or ln.get("to") not in ids:
            problems.append(f"links[{i}]: 'from' and 'to' must be node ids.")
        elif ln.get("type", "relates") not in LINK_TYPES:
            problems.append(f"links[{i}]: unknown type '{ln.get('type')}'.")
    if problems:
        raise MapError(problems)
    return data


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
    return out


def summary(data):
    kids = _children(data["nodes"])

    def depth(nid, d=0):
        return max([d] + [depth(c["id"], d + 1) for c in kids.get(nid, [])])

    root = kids[None][0]
    return (f"{len(data['nodes'])} nodes, {len(kids.get(root['id'], []))} branches, "
            f"{depth(root['id'])} levels, {len(data.get('links') or [])} links")


# ---------------------------------------------------------------- data -> outline

def _quote(value):
    value = str(value)
    if re.fullmatch(r"[^\s\"'{}\\]+", value):
        return value
    return '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"'


def to_outline(data, ids=True):
    """Map data -> outline text, which parse_outline reads back to the same data."""
    meta = data["meta"]
    out = [f"title: {meta['title']}"]
    if meta.get("subtitle"):
        out.append(f"subtitle: {meta['subtitle']}")
    out += [f"source: {s['name']}" for s in meta.get("sources", [])]
    out.append(f"lang: {meta.get('lang', 'en')}")
    if meta.get("focus"):
        out.append(f"focus: {meta['focus']}")
    out.append(f"preset: {data['preset']['id']}")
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
        attrs = [f"#{n['id']}"] if ids else []
        if depth == 1:
            if n.get("side"):
                attrs.append(n["side"])
            if n.get("color"):
                attrs.append(f"c{n['color']}")
        if n.get("closed"):
            attrs.append("closed")
        for key in ("kind", "status"):
            if n.get(key):
                attrs.append(f"{key}={_quote(n[key])}")
        for key in ("tags", "edited"):
            if n.get(key):
                attrs.append(f"{key}={_quote(','.join(n[key]))}")
        origin = n.get("origin")
        if origin and not (topic and origin == "claude"):
            attrs.append(f"origin={origin}")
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
        out.extend(f"{inner}+ {_one_line(item)}" for item in n.get("list", []))
        out.extend(f"{inner}= {_one_line(k)}: {_one_line(v)}" for k, v in n.get("facts", []))
        for ln in links_from.get(n["id"], []):
            link = f"{inner}-> #{ln['to']}"
            if ln.get("type", "relates") != "relates" or ln.get("label"):
                link += f" {ln.get('type', 'relates')}"
            if ln.get("label"):
                link += f" :: {ln['label']}"
            out.append(link)
        for c in kids.get(n["id"], []):
            walk(c, depth + 1)

    walk(kids[None][0], 0)
    return "\n".join(out) + "\n"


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
    text = json.dumps(data, ensure_ascii=False, indent=1)
    return text.replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026")


def render_page(data):
    """Map data -> the whole HTML page. The page code comes from page/ and is never written by Claude."""
    script = _read_page("core.js") + "\n" + _read_page("app.js")
    style = _read_page("style.css")
    if "</script" in script.lower() or "</style" in style.lower():
        raise MapError(["The page code contains a closing </script> or </style> tag."])
    parts = {
        "{{lang}}": html.escape(data["meta"].get("lang") or "en", quote=True),
        "{{title}}": html.escape(data["meta"]["title"]),
        "{{version}}": VERSION,
        "{{repo}}": REPO,
        "/*@style@*/": style,
        "/*@script@*/": script,
        "/*@data@*/": json_block(data),
    }
    template = _read_page("template.html")
    missing = [k for k in parts if k not in template]
    if missing:
        raise MapError([f"page/template.html is missing {', '.join(missing)}."])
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


def write_text(path, text):
    """Writes through a temporary file, so a failed write never leaves half a map."""
    folder = os.path.dirname(os.path.abspath(path))
    os.makedirs(folder, exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)
    os.replace(tmp, path)
