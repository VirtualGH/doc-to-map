"""Build a doc-to-map page (<name>.map.html) or a Mermaid note (<name>.mermaid.md).

The input is an outline written by Claude (<name>.outline.txt), map data as JSON, or an
existing .map.html, which is rebuilt with the current page code and keeps its data.
An outline built over the same map (same id) keeps the page state the outline doesn't hold.
A long outline can come in parts: the first file holds the header and the root, the others the
branches, joined in the order given.

Usage: build.py <input> [<part> ...] [-o <output>] [--mermaid] [--force] [--keep-outline]
"""
import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dtm  # noqa: E402

SUFFIXES = (".outline.txt", ".outline.md", ".map.html", ".mermaid.md", ".html", ".htm", ".json", ".txt", ".md")


def default_output(path, mermaid):
    base = path
    for suffix in SUFFIXES:
        if path.lower().endswith(suffix):
            base = path[:-len(suffix)]
            break
    return base + (".mermaid.md" if mermaid else ".map.html")


def load(path, parts=()):
    """-> (data, is_outline). `parts`: more outline files, joined after `path` in order."""
    low = path.lower()
    if parts:
        if low.endswith((".html", ".htm", ".json")):
            raise dtm.MapError(["Parts go only with an outline: the first file must be <name>.outline.txt."])
        text, relabel = dtm.join_parts([path, *parts])
        try:
            return dtm.parse_outline(text), True
        except dtm.MapError as e:
            raise dtm.MapError(relabel(e.problems))
    text = dtm.read_text(path)
    if low.endswith((".html", ".htm")):
        data = dtm.validate_data(dtm.extract_data(text))
        data["preset"] = dtm.current_preset(data)
        return dtm.validate_data(data), False
    if low.endswith(".json"):
        try:
            data = json.loads(text)
        except ValueError as e:
            raise dtm.MapError([f"{os.path.basename(path)} isn't valid JSON: {e}."])
        return dtm.fill_defaults(dtm.validate_data(data)), False
    return dtm.parse_outline(text), True


def main(argv=None):
    ap = argparse.ArgumentParser(description="Build a doc-to-map page or Mermaid note.")
    ap.add_argument("input", help="outline (.outline.txt), map data (.json) or a map (.map.html)")
    ap.add_argument("parts", nargs="*", help="more outline files, joined after the input in this order")
    ap.add_argument("-o", "--output", help="default: next to the input, as <name>.map.html or <name>.mermaid.md")
    ap.add_argument("--mermaid", action="store_true", help="write a read-only Mermaid mind map note instead")
    ap.add_argument("--force", action="store_true", help="replace the output if it exists")
    ap.add_argument("--keep-outline", action="store_true", help="don't delete the outline after building")
    a = ap.parse_args(argv)
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")

    try:
        data, is_outline = load(a.input, a.parts)
    except dtm.MapError as e:
        print("The map wasn't built. Fix these and run again:", file=sys.stderr)
        for p in e.problems:
            print(f"- {p}", file=sys.stderr)
        return 1
    except OSError as e:
        print(f"Can't read {e.filename or a.input}: {e.strerror or e}.", file=sys.stderr)
        return 1

    out = a.output or default_output(a.input, a.mermaid)
    if is_outline:
        folders = (os.path.dirname(os.path.abspath(a.input)), os.path.dirname(os.path.abspath(out)))
        dtm.add_source_hashes(data, *folders)
        dtm.add_checkboxes(data, *folders)
    if os.path.exists(out) and not a.force:
        print(f"{out} already exists. Run again with --force to replace it.", file=sys.stderr)
        return 2
    kept = False
    if is_outline and not a.mermaid and os.path.exists(out):
        try:
            kept = dtm.carry_over(dtm.extract_data(dtm.read_text(out)), data)
        except (dtm.MapError, OSError, ValueError):
            pass  # not a map, or unreadable: nothing to keep
    try:
        dtm.write_text(out, dtm.to_mermaid(data) if a.mermaid else dtm.render_page(data))
    except dtm.MapError as e:
        print("\n".join(e.problems), file=sys.stderr)
        return 1
    except OSError as e:
        print(f"Can't write {out}: {e.strerror or e}.", file=sys.stderr)
        return 1
    if is_outline and not a.keep_outline and os.path.abspath(a.input) != os.path.abspath(out):
        for path in dict.fromkeys([a.input, *a.parts]):
            os.remove(path)
        dtm.remove_extracts(data, a.input, os.path.dirname(os.path.abspath(a.input)), os.path.dirname(os.path.abspath(out)))

    print(out)
    print(dtm.summary(data))
    if kept:
        print("Kept the page state (moved items, folds, removed items, old values) from the map it replaced.")
    for w in dtm.warnings(data):
        print(f"warning: {w}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
