"""Print the data of a doc-to-map page: as an outline with ids (default), as a tree of
ids and labels (--ids), as JSON (--json), only what the user changed in the page
(--changes, the same text as the page's Copy for Claude button), or the map as Claude last
built it from the source, without the user's work (--base, the start of a refresh), or the
requests the user left for Claude, each with its item (--inbox, the start of an ask), or the
answers the user typed in study mode that wait for Claude's grade (--answers, the start of a
study). -o writes it to a file instead.

Usage: read.py <map.html> [--ids | --json | --changes | --base | --inbox | --answers] [-o <file>]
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
    mode.add_argument("--changes", action="store_true", help="only what the user added, changed, moved or removed")
    mode.add_argument("--base", action="store_true",
                      help="the outline as Claude last built it, without the user's work, and whether each source changed")
    mode.add_argument("--inbox", action="store_true", help="the requests to Claude, each with its item")
    mode.add_argument("--answers", action="store_true", help="the typed answers waiting for Claude's grade")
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
    elif a.changes:
        text = dtm.changes_text(data, file=os.path.basename(a.map))
    elif a.inbox:
        text = dtm.inbox_text(data)
    elif a.answers:
        text = dtm.answers_text(data)
    elif a.base:
        text = dtm.base_outline(data, dtm.source_states(data, os.path.dirname(os.path.abspath(a.map))))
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
