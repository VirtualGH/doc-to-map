"""Print the data of a doc-to-map page: as an outline with ids (default), as a tree of
ids and labels (--ids), or as JSON (--json). -o writes it to a file instead.

Usage: read.py <map.html> [--ids | --json] [-o <file>]
"""
import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dtm  # noqa: E402


def main(argv=None):
    ap = argparse.ArgumentParser(description="Print the data of a doc-to-map page.")
    ap.add_argument("map", help="a .map.html made by doc-to-map")
    mode = ap.add_mutually_exclusive_group()
    mode.add_argument("--ids", action="store_true", help="only the tree of ids and labels")
    mode.add_argument("--json", action="store_true", help="the raw JSON data")
    ap.add_argument("-o", "--output", help="write to this file (UTF-8) instead of printing")
    a = ap.parse_args(argv)
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")
    try:
        data = dtm.validate_data(dtm.extract_data(dtm.read_text(a.map)))
    except dtm.MapError as e:
        print("\n".join(e.problems), file=sys.stderr)
        return 1
    except OSError as e:
        print(f"Can't read {a.map}: {e.strerror or e}.", file=sys.stderr)
        return 1
    if a.json:
        text = json.dumps(data, ensure_ascii=False, indent=1) + "\n"
    elif a.ids:
        text = dtm.to_id_tree(data)
    else:
        text = dtm.to_outline(data)
    if a.output:
        dtm.write_text(a.output, text)
        print(a.output)
    else:
        sys.stdout.write(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
