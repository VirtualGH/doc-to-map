"""Join doc-to-map maps into a new one: a new root with the title, each map's root as a branch,
in the order given. Everything is kept: items, notes, kinds, statuses, tags, edits, questions,
links, study progress, typed answers, requests, folds and offsets. Ids get a prefix per map
(m1-, m2-...); the sources are listed in order (the same file once), their anchors renumbered,
with paths relative to the new map. The maps given stay as they are. No Claude tokens.

Usage: join.py <map.html> <map.html> [...] -o <out.map.html> [--title <text>] [--preset <name>] [--force]
"""
import argparse
import copy
import datetime
import os
import sys
import uuid

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dtm  # noqa: E402

ROOT_ID = "root"


def _fit(nid, used):
    """An id that fits ID_RE and isn't in `used`."""
    nid = nid[:64]
    k = 2
    while nid in used:
        tail = f"-{k}"
        nid = nid[:64 - len(tail)] + tail
        k += 1
    used.add(nid)
    return nid


def source_name(name, map_folder, out_folder):
    """A source's name for the joined map: its path from the new map's folder, so a refresh finds it.
    A web address stays as it is."""
    if dtm.WEB_RE.match(name):
        return name
    try:
        rel = os.path.relpath(os.path.join(map_folder, name), out_folder)
    except ValueError:  # another drive
        return name
    return rel.replace(os.sep, "/")


def preset_problem(maps):
    """Why the maps can't be joined without --preset, or None."""
    ids = {d["preset"]["id"] for _, d in maps}
    if len(ids) < 2:
        return None
    lines = [f"- {os.path.basename(p)}: {d['preset'].get('name', d['preset']['id'])} ({d['preset']['id']})" for p, d in maps]
    return ("The maps use different presets:\n" + "\n".join(lines) +
            "\nPick one with --preset <name>; the kinds and statuses it doesn't have are cleared.")


def join(maps, out_path, title, preset=None, today=None):
    """maps: [(path, data)] -> (joined data, report). preset: a preset name, or None for the maps' own."""
    out_dir = os.path.dirname(os.path.abspath(out_path))
    first = maps[0][1]
    lang = first["meta"].get("lang", "en")
    chosen = dtm.load_preset(preset, lang) if preset else copy.deepcopy(first["preset"])
    kinds, statuses = chosen.get("kinds", {}), chosen.get("statuses", {})

    sources, source_of, same = [], {}, {}
    for k, (path, d) in enumerate(maps, 1):
        folder = os.path.dirname(os.path.abspath(path))
        for s in d["meta"].get("sources") or []:
            name = source_name(s["name"], folder, out_dir)
            key = (name, s.get("sha256"))
            if key not in same:
                new = dict(s, id=f"s{len(sources) + 1}", name=name)
                sources.append(new)
                same[key] = new["id"]
            source_of[(k, s["id"])] = same[key]
    topic = not sources

    nodes = [{"id": ROOT_ID, "parent": None, "label": title}]
    if topic:
        nodes[0]["origin"] = "claude"
    used = {ROOT_ID}
    links, study, inbox, answers, removed, removed_links = [], {}, [], [], [], []
    view = {}
    cleared = {"kinds": {}, "statuses": {}}
    report = {"maps": [], "cleared": cleared, "sources": sources}

    for k, (path, d) in enumerate(maps, 1):
        pre = f"m{k}-"
        ids = {n["id"]: _fit(pre + n["id"], used) for n in d["nodes"]}
        moved = lambda old: ids.get(old) or _fit(pre + old, set())  # noqa: E731 (ids of removed items)
        old_root = next(n["id"] for n in d["nodes"] if n.get("parent") is None)
        map_topic = d["meta"].get("topic", not d["meta"].get("sources"))
        for n in d["nodes"]:
            m = copy.deepcopy(n)
            m["id"] = ids[n["id"]]
            m["parent"] = ROOT_ID if n.get("parent") is None else ids[n["parent"]]
            if n.get("parent") == old_root:
                m.pop("side", None)  # a branch of the old map is now an item inside one
            if isinstance(m.get("src"), dict):
                m["src"]["s"] = source_of[(k, m["src"].get("s", "s1"))]
            if map_topic and not topic:
                m.setdefault("origin", "claude")
            for key, table, gone in (("kind", kinds, cleared["kinds"]), ("status", statuses, cleared["statuses"])):
                if key in m and m[key] not in table:
                    gone[m[key]] = gone.get(m[key], 0) + 1
                    del m[key]
            nodes.append(m)
        for ln in d.get("links") or []:
            new = dict(ln, **{"from": ids[ln["from"]], "to": ids[ln["to"]]})
            if "id" in ln:
                new["id"] = f"{pre}{ln['id']}"[:64]
            links.append(new)
        study.update({ids[nid]: v for nid, v in (d.get("study") or {}).items() if nid in ids})
        for x in d.get("inbox") or []:
            inbox.append(dict(x, id=f"a{len(inbox) + 1}", node=ids[x["node"]]))
        for x in d.get("answers") or []:
            answers.append(dict(x, id=f"t{len(answers) + 1}", node=ids[x["node"]]))
        for r in d.get("removed") or []:
            removed.append(dict(r, **{key: moved(r[key]) for key in ("id", "parent", "into") if r.get(key)}))
        for r in d.get("removedLinks") or []:
            removed_links.append(dict(r, **{"from": moved(r["from"]), "to": moved(r["to"])}))
        old_view = d.get("view") or {}
        for holder, into in [(old_view, view)] + [(old_view.get(mode) or {}, view.setdefault(mode, {})) for mode in dtm.OWN_VIEW]:
            for nid, xy in (holder.get("positions") or {}).items():
                if nid in ids:
                    into.setdefault("positions", {})[ids[nid]] = xy
        report["maps"].append({"file": os.path.basename(path), "title": d["meta"]["title"],
                               "items": len(d["nodes"]) - 1, "prefix": pre})

    for mode in dtm.OWN_VIEW:
        if not view.get(mode):
            view.pop(mode, None)
    layouts = {(d.get("view") or {}).get("layout", "sides") for _, d in maps}
    if len(layouts) == 1 and layouts != {"sides"}:
        view["layout"] = layouts.pop()

    meta = {
        "id": uuid.uuid4().hex[:16],
        "title": title,
        "lang": lang,
        "sources": sources,
        "topic": topic,
        "built": (today or datetime.date.today()).isoformat(),
        "credit": all(d["meta"].get("credit", True) for _, d in maps),
        "generator": f"doc-to-map {dtm.VERSION}",
    }
    data = {"format": dtm.FORMAT, "version": dtm.SCHEMA, "meta": meta, "preset": chosen,
            "nodes": nodes, "links": links, "inbox": inbox, "study": study, "view": view}
    if answers:
        data["answers"] = answers[-dtm.ANSWERS_MAX:]
    if removed:
        data["removed"] = removed
    if removed_links:
        data["removedLinks"] = removed_links
    dtm.fill_defaults(data)
    dtm.validate_data(data)
    return data, report


def main(argv=None):
    ap = argparse.ArgumentParser(description="Join doc-to-map maps into a new map.")
    ap.add_argument("maps", nargs="+", help="the maps (.map.html), in the order of the branches")
    ap.add_argument("-o", "--output", required=True, help="the new map (.map.html)")
    ap.add_argument("--title", help="the new map's title (default: the maps' titles)")
    ap.add_argument("--preset", help="the preset when the maps use different ones")
    ap.add_argument("--force", action="store_true", help="replace the output if it exists")
    a = ap.parse_args(argv)
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")

    def fail(*lines):
        print("\n".join(lines), file=sys.stderr)
        return 1

    if len(a.maps) < 2:
        return fail("Give at least two maps to join.")
    out = os.path.abspath(a.output)
    if out in {os.path.abspath(p) for p in a.maps}:
        return fail(f"{a.output} is one of the maps to join; write the joined map to a new file.")
    if os.path.exists(out) and not a.force:
        return fail(f"{a.output} already exists. Run again with --force to replace it.")
    maps = []
    for p in a.maps:
        try:
            maps.append((p, dtm.validate_data(dtm.extract_data(dtm.read_text(p)))))
        except dtm.MapError as e:
            return fail(f"Can't join {p}:", *(f"- {x}" for x in e.problems))
        except (OSError, UnicodeDecodeError) as e:
            return fail(f"Can't read {p}: {getattr(e, 'strerror', None) or e}.")
    if not a.preset:
        problem = preset_problem(maps)
        if problem:
            return fail(problem)
    title = (a.title or "").strip() or " · ".join(d["meta"]["title"] for _, d in maps)
    try:
        data, report = join(maps, out, title, a.preset)
        dtm.write_text(out, dtm.render_page(data))
    except dtm.MapError as e:
        return fail("The maps weren't joined:", *(f"- {x}" for x in e.problems))
    except OSError as e:
        return fail(f"Can't write {a.output}: {e.strerror or e}.")

    print(f"Joined {len(maps)} maps into {a.output}: “{title}”, {dtm.summary(data)}.")
    for m in report["maps"]:
        print(f"- {m['prefix']}  {m['title']} ({m['file']}, {m['items']} items)")
    if report["sources"]:
        print("Sources: " + ", ".join(f"{s['id']} {s['name']}" for s in report["sources"]))
    for key, word in (("kinds", "kinds"), ("statuses", "statuses")):
        if report["cleared"][key]:
            gone = ", ".join(f"{name} ({count})" for name, count in sorted(report["cleared"][key].items()))
            print(f"Cleared {word} the {data['preset'].get('name', data['preset']['id'])} preset doesn't have: {gone}")
    print("The maps given are unchanged.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
