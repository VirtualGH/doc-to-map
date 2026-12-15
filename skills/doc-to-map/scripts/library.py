"""Make a library page for a folder of doc-to-map maps: a card per map, one search across them
all (each result opens its map at the item), and the ideas they share (items with the same
name in two or more maps). One offline HTML file; no Claude tokens. Run it again to update it.

Usage: library.py <folder> [--recursive] [-o <file>] [--title <text>] [--force]
"""
import argparse
import datetime
import os
import re
import sys
import unicodedata
import urllib.parse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dtm  # noqa: E402

SNIPPET = 160  # characters of an item's text kept for the search
SHARED_MAX = 200
# Headings that many maps have without sharing an idea.
GENERIC = {
    "introduction", "intro", "overview", "summary", "conclusion", "conclusions", "notes", "note", "terms",
    "glossary", "examples", "example", "definitions", "references", "sources", "questions", "other", "misc",
    "background", "appendix", "key terms", "key points", "exam tip", "exam tips", "next steps", "open questions",
    "introduzione", "panoramica", "riassunto", "sommario", "conclusione", "conclusioni", "termini", "glossario",
    "esempi", "esempio", "definizioni", "riferimenti", "fonti", "domande", "altro", "varie", "prossimi passi",
}


def idea_key(label):
    """A label as the shared-ideas list compares it: no accents, case or punctuation."""
    s = unicodedata.normalize("NFKD", label)
    s = "".join(c for c in s if not unicodedata.combining(c)).casefold()
    s = re.sub(r"[^\w\s]|_", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def find_maps(folder, recursive):
    out = []
    for here, dirs, files in os.walk(folder):
        dirs[:] = sorted(d for d in dirs if not d.startswith(".")) if recursive else []
        out += [os.path.join(here, f) for f in sorted(files) if f.lower().endswith(".map.html")]
    return out


def entry(data, href):
    """One map's card and search index."""
    nodes = data["nodes"]
    by_id = {n["id"]: n for n in nodes}
    kids = {}
    for n in nodes:
        kids.setdefault(n.get("parent"), []).append(n)
    root = kids[None][0]
    statuses = (data.get("preset") or {}).get("statuses") or {}
    tasks = [n for n in nodes if n.get("status") in statuses]
    study = data.get("study") or {}

    def path(n):
        out, p = [], by_id.get(n.get("parent"))
        while p is not None and p.get("parent") is not None:
            out.append(p["label"])
            p = by_id.get(p.get("parent"))
        return " › ".join(reversed(out))

    def snippet(n):
        text = " ".join((n.get("text") or "").split())
        return text if len(text) <= SNIPPET else text[:SNIPPET - 1].rstrip() + "…"

    cards = sum(1 for n in nodes if n is not root and (n.get("quiz") or n.get("text") or n.get("code") or n.get("list")
                                                       or n.get("facts") or n["id"] in kids))
    meta = data["meta"]
    return {
        "href": href,
        "title": meta["title"],
        "subtitle": meta.get("subtitle", ""),
        "sources": [s["name"] for s in meta.get("sources", [])],
        "built": meta.get("built", ""),
        "lang": meta.get("lang", "en"),
        "preset": (data.get("preset") or {}).get("name", "") if (data.get("preset") or {}).get("id") != "generic" else "",
        "items": len(nodes) - 1,
        "branches": len(kids.get(root["id"], [])),
        "tasks": {"done": sum(1 for n in tasks if (statuses[n["status"]] or {}).get("tone") == "done"), "total": len(tasks)},
        "study": {"studied": len(study), "known": sum(1 for v in study.values() if v.get("ok")), "cards": cards},
        "asks": len(data.get("inbox") or []),
        "nodes": [[n["id"], n["label"], path(n), snippet(n)] for n in nodes],
    }


def shared_ideas(maps):
    """Item names found in two or more maps, each with where it is: [map index, item id, path]."""
    groups = {}
    for mi, m in enumerate(maps):
        for nid, label, path, _ in m["nodes"]:
            key = idea_key(label)
            if len(key) < 3 or key in GENERIC:
                continue
            g = groups.setdefault(key, {"names": {}, "at": []})
            g["names"][label] = g["names"].get(label, 0) + 1
            g["at"].append([mi, nid, path])
    out = []
    for key, g in groups.items():
        if len({mi for mi, _, _ in g["at"]}) < 2:
            continue
        name = max(g["names"].items(), key=lambda kv: (kv[1], -len(kv[0])))[0]
        out.append({"name": name, "at": g["at"], "_maps": len({mi for mi, _, _ in g["at"]})})
    out.sort(key=lambda x: (-x["_maps"], idea_key(x["name"])))
    for x in out:
        del x["_maps"]
    return out[:SHARED_MAX]


def library(folder, out_path, recursive=False, today=None, title=None):
    """-> (library data, skipped [(file, reason)])."""
    out_dir = os.path.dirname(os.path.abspath(out_path))
    maps, skipped = [], []
    for f in find_maps(folder, recursive):
        try:
            data = dtm.validate_data(dtm.extract_data(dtm.read_text(f)))
        except dtm.MapError as e:
            skipped.append((f, e.problems[0]))
            continue
        except (OSError, UnicodeDecodeError) as e:
            skipped.append((f, str(e)))
            continue
        rel = os.path.relpath(os.path.abspath(f), out_dir).replace(os.sep, "/")
        maps.append(entry(data, urllib.parse.quote(rel)))
    maps.sort(key=lambda m: (m["title"].casefold(), m["href"]))
    langs = [page_lang(m["lang"]) for m in maps]
    lang = max(set(langs), key=langs.count) if langs else "en"
    for m in maps:
        del m["lang"]
    title = title or os.path.basename(os.path.abspath(folder).rstrip(os.sep)) or folder
    return {"format": "doc-to-map-library", "title": title, "lang": lang,
            "built": (today or datetime.date.today()).isoformat(),
            "maps": maps, "shared": shared_ideas(maps)}, skipped


def page_lang(lang):
    """The library page's language for a map's, as I18N.pick does: Italian, else English."""
    return "it" if str(lang or "").strip().lower().split("-")[0].split("_")[0] == "it" else "en"


def main(argv=None):
    ap = argparse.ArgumentParser(description="Make a library page for a folder of doc-to-map maps.")
    ap.add_argument("folder", help="the folder with the .map.html files")
    ap.add_argument("--recursive", action="store_true", help="also the maps in its subfolders")
    ap.add_argument("-o", "--output", help="default: <folder>/library.html")
    ap.add_argument("--title", help="the page's title (default: the folder's name)")
    ap.add_argument("--force", action="store_true", help="replace the output even if library.py didn't make it")
    a = ap.parse_args(argv)
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")
    if not os.path.isdir(a.folder):
        print(f"{a.folder} isn't a folder.", file=sys.stderr)
        return 1
    out = a.output or os.path.join(a.folder, "library.html")
    if os.path.exists(out) and not a.force:
        try:
            mine = dtm.LIBRARY_MARK in dtm.read_text(out)[:20000]
        except (OSError, UnicodeDecodeError):
            mine = False
        if not mine:
            print(f"{out} exists and isn't a library made by doc-to-map. Use -o for another file, or --force.",
                  file=sys.stderr)
            return 1
    lib, skipped = library(a.folder, out, a.recursive, title=(a.title or "").strip() or None)
    for f, why in skipped:
        print(f"Skipped {f}: {why}", file=sys.stderr)
    if not lib["maps"]:
        print(f"No maps (*.map.html) in {a.folder}{'' if a.recursive else ' (add --recursive for subfolders)'}.",
              file=sys.stderr)
        return 1
    try:
        dtm.write_text(out, dtm.render_library(lib))
    except (OSError, dtm.MapError) as e:
        print(f"Can't write {out}: {e}.", file=sys.stderr)
        return 1
    items = sum(m["items"] for m in lib["maps"])
    print(f"Library of {len(lib['maps'])} map{'' if len(lib['maps']) == 1 else 's'} ({items} items, "
          f"{len(lib['shared'])} shared idea{'' if len(lib['shared']) == 1 else 's'}): {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
