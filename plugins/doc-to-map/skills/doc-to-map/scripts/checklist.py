#!/usr/bin/env python3
"""Writes the map's task statuses back to a Markdown source: sets '- [x]' or '- [ ]' on the
checklist lines the map's items came from (src.box, stored by build.py and merge.py).

  checklist.py <map.html> [--dry-run]

A status of tone done gives [x]; tone todo gives [ ]; other statuses (In progress, Blocked) aren't
written. The line is the item's anchor line if its text still matches, else the only checklist
line in the file with that text; none or several -> skipped and listed. Only those lines change:
line endings, the encoding and a BOM stay; the old file is kept as <file>.bak. The map isn't
touched: the next refresh sees the source changed and the statuses catch up.

Exit codes: 0 done (or nothing to change), 1 can't read the map or a source, 3 a source changed
while this ran (nothing was written to it)."""
import argparse
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dtm  # noqa: E402

BOM = b"\xef\xbb\xbf"


def plan(statuses, nodes, lines):
    """One source's checklist items and lines (with their endings) -> (changes, skipped, other):
    changes [(index, node, new mark)], skipped [(node, why)], other: items with another status."""
    by_hash = {}
    for i, line in enumerate(lines):
        found = dtm.checkbox(line)
        if found:
            by_hash.setdefault(dtm.box_hash(found[1]), []).append(i)
    changes, skipped, other = [], [], 0
    for n in nodes:
        box = n["src"]["box"]
        tone = statuses.get(n.get("status"), {}).get("tone")
        if tone not in ("done", "todo"):
            other += 1
            continue
        want = "x" if tone == "done" else " "
        line = str(n["src"].get("line") or "")
        at = int(line) - 1 if line.isdigit() else -1
        if not (0 <= at < len(lines) and at in by_hash.get(box, [])):
            places = by_hash.get(box, [])
            if len(places) != 1:
                skipped.append((n, "not found" if not places else f"found {len(places)} times"))
                continue
            at = places[0]
        if dtm.checkbox(lines[at])[0].lower() != want:
            changes.append((at, n, want))
    return changes, skipped, other


def set_mark(line, want):
    m = dtm.CHECKBOX.match(line.rstrip("\r\n"))
    end = line[len(line.rstrip("\r\n")):]
    return line[:m.start(2)] + want + line[m.end(2):len(line) - len(end)] + end


def main(argv=None):
    ap = argparse.ArgumentParser(description="Write a map's task statuses back to its Markdown checklist.")
    ap.add_argument("map")
    ap.add_argument("--dry-run", action="store_true", help="say what would change, write nothing")
    a = ap.parse_args(argv)
    try:
        data = dtm.extract_data(dtm.read_text(a.map))
        dtm.validate_data(data)
    except (dtm.MapError, OSError, ValueError) as e:
        print(getattr(e, "problems", None) and "\n".join(e.problems) or f"Can't read {a.map}: {e}.", file=sys.stderr)
        return 1
    folder = os.path.dirname(os.path.abspath(a.map))
    sources = data["meta"].get("sources") or []
    first = sources[0]["id"] if sources else None
    marked = [n for n in data["nodes"] if (n.get("src") or {}).get("box")]
    if not marked:
        print("This map has no checklist items: nothing to write. (Items come from '- [ ]' lines of a "
              "Markdown source, with line= anchors, when the map is built next to the source.)")
        return 0

    verb = "Would set" if a.dry_run else "Set"
    total, code = 0, 0
    for s in sources:
        mine = [n for n in marked if (n["src"].get("s") or first) == s["id"]]
        if not mine:
            continue
        path = os.path.join(folder, s["name"])
        try:
            with open(path, "rb") as f:
                raw = f.read()
            text = raw[len(BOM):].decode("utf-8") if raw.startswith(BOM) else raw.decode("utf-8")
        except (OSError, UnicodeDecodeError) as e:
            print(f"Can't read the source {s['name']} next to the map: {e}.", file=sys.stderr)
            code = 1
            continue
        lines = text.splitlines(keepends=True)
        changes, skipped, other = plan(data["preset"].get("statuses", {}), mine, lines)
        print(f"{s['name']}: {len(changes)} to change, {len(mine) - len(changes) - len(skipped) - other} already right"
              + (f", {other} with another status (not written)" if other else "")
              + (f", {len(skipped)} skipped" if skipped else "") + ".")
        for at, n, want in changes:
            print(f"- {verb} [{want}] on line {at + 1}: {n['label']}")
        for n, why in skipped:
            print(f"- Skipped {n['label']!r} (#{n['id']}): its line was {why}.")
        if not changes or a.dry_run:
            total += len(changes)
            continue
        new = list(lines)
        for at, _, want in changes:
            new[at] = set_mark(new[at], want)
        out = (BOM if raw.startswith(BOM) else b"") + "".join(new).encode("utf-8")
        with open(path, "rb") as f:
            if f.read() != raw:
                print(f"{s['name']} changed while this ran: nothing was written to it. Run again.", file=sys.stderr)
                code = 3
                continue
        with open(path + ".bak", "wb") as f:
            f.write(raw)
        tmp = path + ".tmp"
        with open(tmp, "wb") as f:
            f.write(out)
        os.replace(tmp, path)
        with open(path, "rb") as f:
            if f.read() != out:
                print(f"{s['name']}: the file reads back different from what was written. The old one is {s['name']}.bak.", file=sys.stderr)
                return 1
        total += len(changes)
        print(f"Wrote {s['name']} (the old one is {s['name']}.bak). A refresh of the map will catch up with it.")
    if a.dry_run:
        print(f"Dry run, nothing was written: {total} lines would change.")
    return code


if __name__ == "__main__":
    sys.exit(main())
