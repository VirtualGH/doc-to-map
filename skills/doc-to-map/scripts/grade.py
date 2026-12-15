"""Grade the answers a user typed in a doc-to-map page's study mode.

Claude reads them with `read.py <map.html> --answers`, checks each against the source and writes a
grades file: one line per answer, '@<answer id> knew|partly|not :: <note>'. This script adds the
grades to the map. Claude's grade counts: where it differs from the user's own result, the item's
study progress (and in the study preset its status) follows Claude's. Only the last graded answer
of each card stays, with the answers still waiting. It keeps the old page as <map.html>.bak and
deletes the grades file. Answers without a line keep waiting.

Usage: grade.py <map.html> <grades.txt> [--dry-run] [--keep-grades]
"""
import argparse
import datetime
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dtm  # noqa: E402

WORDS = {"knew": "knew it", "partly": "partly", "not": "not yet"}


def report(before, data, grades, name, backup, dry_run):
    counts = {v: sum(1 for g in grades.values() if g[0] == v) for v in dtm.RESULTS}
    changed = [a for a in before if a["id"] in grades and grades[a["id"]][0] != a["said"]]
    left = sum(1 for a in data.get("answers") or [] if not a.get("grade"))
    by_id = {n["id"]: n for n in data["nodes"]}
    lines = [f"{'Would grade' if dry_run else 'Graded'} {len(grades)} of {len(before)} answers in {name}: "
             f"{counts['knew']} knew it, {counts['partly']} partly, {counts['not']} not yet."]
    for a in changed:
        lines.append(f"- @{a['id']} on “{by_id[a['node']]['label']}”: the user said {WORDS[a['said']]}, "
                     f"Claude {WORDS[grades[a['id']][0]]}")
    if left:
        lines.append(f"Still waiting: {left} answer{'' if left == 1 else 's'} without a grade.")
    if not dry_run:
        lines.append(f"The old page is kept as {backup}. Reload the page: it says what Claude graded, "
                     "and each item's panel shows the notes.")
    return "\n".join(lines) + "\n"


def main(argv=None):
    ap = argparse.ArgumentParser(description="Add Claude's grades to the answers typed in a doc-to-map page.")
    ap.add_argument("map", help="the .map.html with the typed answers")
    ap.add_argument("grades", help="the grades file: '@<answer id> knew|partly|not :: <note>' lines")
    ap.add_argument("--dry-run", action="store_true", help="print the report and write nothing")
    ap.add_argument("--keep-grades", action="store_true", help="don't delete the grades file")
    a = ap.parse_args(argv)
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")

    name = os.path.basename(a.map)
    try:
        page = dtm.read_text(a.map)
        data = dtm.validate_data(dtm.extract_data(page))
        grades = dtm.parse_grades(dtm.read_text(a.grades), data)
        before = [x for x in data.get("answers") or [] if not x.get("grade")]
        new = dtm.apply_grades(data, grades, datetime.date.today().isoformat())
    except dtm.MapError as e:
        print("The grades weren't added. Fix these and run again:", file=sys.stderr)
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
        if not a.keep_grades and os.path.abspath(a.grades) != os.path.abspath(a.map):
            os.remove(a.grades)
    sys.stdout.write(report(before, new, grades, name, os.path.basename(backup), a.dry_run))
    return 0


if __name__ == "__main__":
    sys.exit(main())
