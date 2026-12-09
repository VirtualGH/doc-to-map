"""Answer the requests a user left for Claude in a doc-to-map page (the page's Ask Claude).

Claude reads them with `read.py <map.html> --inbox` and writes an answers file: one block per
request, '@<request id>', then outline lines (items, details, anchors, links) that go under the
item the request is on. This script adds them as Claude's items (dashed in the page, kept by a
refresh), takes the answered requests out of the inbox, keeps the old page as <map.html>.bak and
deletes the answers file. Requests without a block stay in the inbox.

Usage: ask.py <map.html> <answers.txt> [--dry-run] [--keep-answers]
"""
import argparse
import datetime
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dtm  # noqa: E402


def report(before, data, answers, name, backup, dry_run):
    added = sum(len(items) for items in answers.values())
    left = len(data.get("inbox") or [])
    lines = [f"{'Would answer' if dry_run else 'Answered'} {len(answers)} of {len(before)} requests in {name}: "
             f"{added} new item{'' if added == 1 else 's'} by Claude."]
    by_id = {n["id"]: n for n in data["nodes"]}
    for x in before:
        if x["id"] in answers:
            labels = ", ".join(f"“{n['label']}”" for n in answers[x["id"]] if n["parent"] == x["node"])
            lines.append(f"- @{x['id']} on “{by_id[x['node']]['label']}”: {labels}")
    if left:
        lines.append(f"Still in the inbox: {left} request{'' if left == 1 else 's'} without an answer.")
    if not dry_run:
        lines.append(f"The old page is kept as {backup}. Reload the page: it opens on Claude's answers.")
    return "\n".join(lines) + "\n"


def main(argv=None):
    ap = argparse.ArgumentParser(description="Add Claude's answers to the requests left in a doc-to-map page.")
    ap.add_argument("map", help="the .map.html with the requests")
    ap.add_argument("answers", help="the answers file: '@<request id>' blocks of outline lines")
    ap.add_argument("--dry-run", action="store_true", help="print the report and write nothing")
    ap.add_argument("--keep-answers", action="store_true", help="don't delete the answers file")
    a = ap.parse_args(argv)
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")

    name = os.path.basename(a.map)
    try:
        page = dtm.read_text(a.map)
        data = dtm.validate_data(dtm.extract_data(page))
        answers, links = dtm.parse_answers(dtm.read_text(a.answers), data)
        before = list(data.get("inbox") or [])
        new = dtm.apply_answers(data, answers, links, datetime.date.today().isoformat())
    except dtm.MapError as e:
        print("The answers weren't added. Fix these and run again:", file=sys.stderr)
        for p in e.problems:
            print(f"- {p}", file=sys.stderr)
        return 1
    except OSError as e:
        print(f"Can't read {e.filename or a.map}: {e.strerror or e}.", file=sys.stderr)
        return 1

    backup = a.map + ".bak"
    if not a.dry_run:
        try:
            if dtm.read_text(a.map) != page:
                print(f"{name} changed meanwhile (was it saved from the browser?), so nothing was written. "
                      "Run again.", file=sys.stderr)
                return 1
            dtm.write_text(backup, page)
            dtm.write_text(a.map, dtm.render_page(new))
        except dtm.MapError as e:
            print("\n".join(e.problems), file=sys.stderr)
            return 1
        except OSError as e:
            print(f"Can't write {e.filename or a.map}: {e.strerror or e}.", file=sys.stderr)
            return 1
        if not a.keep_answers and os.path.abspath(a.answers) != os.path.abspath(a.map):
            os.remove(a.answers)
    sys.stdout.write(report(before, new, answers, name, os.path.basename(backup), a.dry_run))
    return 0


if __name__ == "__main__":
    sys.exit(main())
