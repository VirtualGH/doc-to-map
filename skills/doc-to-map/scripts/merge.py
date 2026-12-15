"""Refresh a doc-to-map page from a fresh outline of its source, keeping the user's work.

Claude writes the fresh outline from the source, starting from `read.py <map> --base`: the same
item keeps its #id, a new item has none, and an item that's gone is left out. This merges it into
the map: Claude's items follow the source, and the user's items, notes, edits and moves are kept.
The old map is kept as <map>.bak.

Usage: merge.py <map.html> <outline> [--dry-run] [--force] [--keep-outline]
Exit codes: 0 done, 1 the outline or the map has problems, 3 the outline looks like it lost ids
(fix it, or run again with --force if it's right).
"""
import argparse
import copy
import datetime
import json
import os
import sys
import unicodedata

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dtm  # noqa: E402

FIELD_NAMES = {"label": "label", "text": "text", "kind": "kind", "status": "status", "tags": "tags",
               "parent": "place in the map"}


class Guard(dtm.MapError):
    """The outline looks wrong, most likely because ids were lost. The merge stops unless forced."""


def merge(old, fresh, today=None, force=False):
    """Merges `fresh` (parsed from the outline, with the map's ids reserved) into the map `old`.
    -> (data, info). Raises dtm.MapError if the outline can't be merged, and Guard if it looks
    wrong (unless force). The inputs are never changed."""
    return _Merge(old, fresh, today).run(force)


def _norm(label):
    return " ".join(unicodedata.normalize("NFKC", label or "").casefold().split())


def _q(s):
    return json.dumps(s or "", ensure_ascii=False)


class _Merge:
    # Each node gets a status, a tentative parent (tp) and how it's placed among its siblings:
    #   status: fresh (in the outline, kept), user (the user's, kept), vanished (left the source),
    #           dropped (the source put it under a part the user deleted), follow (under a dropped one)
    #   how:    fresh (in the outline's order), old (after the sibling it followed before), end (last)

    def __init__(self, old, fresh, today):
        self.old = copy.deepcopy(old)
        self.fresh = copy.deepcopy(fresh)
        self.today = (today or datetime.date.today()).isoformat()

    def run(self, force):
        self._check()
        self._index()
        if not force:
            self._guards()
        self._place()
        self._break_loops()
        self._keep()
        self._rehome()
        self._break_loops(final=True)
        data = self._build()
        dtm.validate_data(data)
        return data, self.info

    # ------------------------------------------------------------ checks

    def _check(self):
        old, fresh = self.old, self.fresh
        problems = []
        self.O = {n["id"]: n for n in old["nodes"]}
        self.root = next(n["id"] for n in old["nodes"] if n.get("parent") is None)
        user_ids = {i for i, n in self.O.items() if dtm.kept_item(n)}
        froot = next(n for n in fresh["nodes"] if n.get("parent") is None)
        if froot["id"] != self.root:
            if any(n["id"] == self.root for n in fresh["nodes"]):
                problems.append(f"#{self.root} is the map's root, so it must be the root of the outline too.")
            else:
                self._rename(froot["id"], self.root)
        for n in fresh["nodes"]:
            at = f"#{n['id']} {_q(n['label'])}"
            if n["id"] in user_ids:
                problems.append(f"{at}: this id is an item the user added, or your answer to their request. "
                                "Leave those out of the outline; the merge keeps them.")
            if "asked" in n:
                problems.append(f"{at}: asked= can't be in a refresh outline. The merge keeps your answers.")
            if n.get("origin") == "user":
                problems.append(f"{at}: origin=user can't be in a refresh outline. The merge keeps the user's items.")
            if "edited" in n:
                problems.append(f"{at}: edited= can't be in a refresh outline. The merge keeps the user's edits.")
            if "notes" in n:
                problems.append(f"{at}: '~' notes are the user's, so they can't be in a refresh outline. "
                                "The merge keeps them.")
            n.pop("stale", None)
        if fresh["preset"]["id"] != old["preset"]["id"]:
            problems.append(f"The outline uses the {fresh['preset']['id']} preset, but the map uses "
                            f"{old['preset']['id']}. Write 'preset: {old['preset']['id']}'.")
        if fresh["meta"].get("topic") and not old["meta"].get("topic"):
            problems.append("The outline has no 'source:' line. Keep the map's source lines.")
        if problems:
            raise dtm.MapError(problems)

    def _rename(self, a, b):
        for n in self.fresh["nodes"]:
            if n["id"] == a:
                n["id"] = b
            if n.get("parent") == a:
                n["parent"] = b
        for ln in self.fresh.get("links") or []:
            for end in ("from", "to"):
                if ln.get(end) == a:
                    ln[end] = b

    def _index(self):
        self.F = {n["id"]: n for n in self.fresh["nodes"]}
        self.f_order = {n["id"]: i for i, n in enumerate(self.fresh["nodes"])}
        self.o_order = {n["id"]: i for i, n in enumerate(self.old["nodes"])}
        self.o_kids = {}
        for n in self.old["nodes"]:
            self.o_kids.setdefault(n.get("parent"), []).append(n["id"])
        self.removed = {r["id"]: r for r in self.old.get("removed") or []}
        self.base = dtm.Base(self.old)

    def _guards(self):
        lines, gone = [], {}
        for nid, n in self.O.items():
            if not dtm.kept_item(n) and nid not in self.F:
                label = self.base.value(n, "label")
                gone.setdefault(_norm(label), []).append((nid, label))
        for rid, r in self.removed.items():
            if rid not in self.F:
                gone.setdefault(_norm(r.get("label")), []).append((rid, r.get("label")))
        for f in self.fresh["nodes"]:
            if f["id"] in self.O or f["id"] in self.removed:
                continue
            match = gone.get(_norm(f["label"])) or []
            if len(match) == 1:
                oid, olabel = match[0]
                lines.append(f"#{f['id']} {_q(f['label'])} is new, but the map had #{oid} {_q(olabel)}, which isn't "
                             f"in the outline. Give it {{#{oid}}} if it's the same item.")
        items = [i for i in self.base.ids if i != self.root]
        lost = [i for i in items if i not in self.F]
        if len(items) >= 4 and 2 * len(lost) > len(items):
            lines.append(f"{len(lost)} of the map's {len(items)} items from the source aren't in the outline. "
                         "Did it keep their ids?")
        if lines:
            raise Guard(lines)

    # ------------------------------------------------------------ placing

    def _set(self, nid, status, parent, how):
        self.status[nid], self.tp[nid], self.how[nid] = status, parent, how

    def _place(self):
        self.status, self.tp, self.how, self.nodes = {}, {}, {}, {}
        self.conflicts, self.updated = {}, {}
        self.into_placed, self.undone, self.rehomed, self.kept = set(), [], [], None
        for f in self.fresh["nodes"]:
            fid = f["id"]
            if fid in self.removed:
                continue  # the user deleted it: it stays out
            o = self.O.get(fid)
            self.nodes[fid] = self._merge_fields(o, f) if o else self._new_node(f)
            if f.get("parent") is None:
                self._set(fid, "fresh", None, "fresh")
            elif o and "parent" in (o.get("edited") or []):
                self._user_place(o, f)
            else:
                self._fresh_place(fid)
        for nid, o in self.O.items():
            if nid not in self.nodes:
                self.nodes[nid] = copy.deepcopy(o)
                self._set(nid, "user" if dtm.kept_item(o) else "vanished", o.get("parent"), "old")

    def _into(self, rid):
        """The node that took over a deleted node's children, if it's still in the map."""
        seen, t = set(), self.removed.get(rid, {}).get("into")
        while t and t not in self.O:
            if t in seen or t not in self.removed:
                return None
            seen.add(t)
            t = self.removed[t].get("into")
        return t

    def _fresh_place(self, fid):
        p = self.F[fid]["parent"]
        if p in self.removed:
            into = self._into(p)
            if into:
                n = self.nodes[fid]
                n.setdefault("edited", [])
                if "parent" not in n["edited"]:
                    n["edited"].append("parent")
                n.setdefault("orig", {})["parent"] = p
                self.into_placed.add(fid)
                self._set(fid, "fresh", into, "end")
            else:
                self._set(fid, "dropped", self.O[fid].get("parent") if fid in self.O else None, "old")
        elif self.status.get(p) in ("dropped", "follow"):
            self._set(fid, "follow", p, "fresh")
        else:
            self._set(fid, "fresh", p, "fresh")

    def _user_place(self, o, f):
        """The user moved this node: it stays where they put it, and orig.parent follows the source."""
        fid, fp, up = o["id"], f["parent"], o.get("parent")
        n = self.nodes[fid]
        fresh_base = self.base.resolve(fp) if fp in self.removed else fp
        if fresh_base != self.base.parent.get(fid):  # the source moved it too
            if fp == up:  # to where the user put it: no longer a move of theirs
                self._drop_edit(n, "parent")
                self._fresh_place(fid)
                return
            self.conflicts.setdefault(fid, {})["parent"] = (n.get("orig") or {}).get("parent")
            n.setdefault("orig", {})["parent"] = fp
        self._set(fid, "fresh", up, "old")

    @staticmethod
    def _drop_edit(n, field):
        if field in (n.get("edited") or []):
            n["edited"].remove(field)
        (n.get("orig") or {}).pop(field, None)
        for key in ("edited", "orig"):
            if key in n and not n[key]:
                del n[key]

    def _merge_fields(self, o, f):
        fid = o["id"]
        n = {"id": fid, "parent": None, "label": o["label"]}
        edited = list(o.get("edited") or [])
        orig = dict(o.get("orig") or {})
        for field in dtm.CONTENT + ("src", "closed", "origin"):
            fv = f.get(field)
            if field in dtm.TRACKED and field in edited:
                uv = o.get(field)
                if field not in orig:
                    orig[field] = None if dtm._empty(fv) else fv
                elif not dtm.same(fv, orig[field]):
                    self.conflicts.setdefault(fid, {})[field] = orig[field]
                    orig[field] = None if dtm._empty(fv) else fv
                if dtm.same(uv, fv):  # the source caught up with the user's edit
                    edited.remove(field)
                    orig.pop(field, None)
                    self.conflicts.get(fid, {}).pop(field, None)
                value = uv
            else:
                value = fv
                if field in dtm.CONTENT and not dtm.same(o.get(field), fv):
                    self.updated.setdefault(fid, {})[field] = o.get(field)
            if not dtm._empty(value):
                n[field] = value
        if o.get("notes"):
            n["notes"] = o["notes"]
        if edited:
            n["edited"] = edited
        if orig:
            n["orig"] = orig
        return n

    @staticmethod
    def _new_node(f):
        return {k: v for k, v in f.items() if k not in ("side", "color")}

    # ------------------------------------------------------------ loops, keeping, re-homing

    def _find_cycle(self):
        done = set()
        for start in self.tp if self.kept is None else self.kept:
            path, at, x = [], {}, start
            while x is not None and x in self.tp and x not in at and x not in done:
                at[x] = len(path)
                path.append(x)
                x = self.tp[x]
            done.update(path)
            if x is not None and x in at:
                return path[at[x]:]
        return None

    def _break_loops(self, final=False):
        # A loop needs a place the user chose (a move, or a deleted node's children taken over),
        # because the outline and the old map are trees. Undo the first such place in map order.
        while True:
            cycle = self._find_cycle()
            if not cycle:
                return
            order = lambda i: (self.o_order.get(i, len(self.o_order)), self.f_order.get(i, 0))  # noqa: E731
            chosen = [m for m in cycle if self.status[m] == "fresh" and self.how[m] in ("old", "end")]
            m = min(chosen or cycle, key=order)
            n = self.nodes[m]
            if not chosen or final:
                self._set(m, self.status[m], self.root, "end")
                self.rehomed.append(m)
            elif m in self.into_placed:
                self.into_placed.discard(m)
                self._drop_edit(n, "parent")
                self._set(m, "dropped", self.O[m].get("parent") if m in self.O else None, "old")
            else:
                self._drop_edit(n, "parent")
                self.conflicts.get(m, {}).pop("parent", None)
                self.undone.append(m)
                self._fresh_place(m)

    @staticmethod
    def _work(o):
        """The user's work on a node: edits (a reorder alone doesn't count) or notes."""
        return any(e != "order" for e in o.get("edited") or []) or bool(o.get("notes"))

    def _keep(self):
        kept = {i for i, s in self.status.items() if s in ("fresh", "user")}
        kept |= {i for i, s in self.status.items()
                 if s in ("vanished", "dropped", "follow") and i in self.O and self._work(self.O[i])}
        for k in list(kept):  # a kept node keeps what's above it
            p = self.tp.get(k)
            while p is not None and p not in kept and p in self.status:
                kept.add(p)
                p = self.tp.get(p)
        for f in self.fresh["nodes"]:  # and what's under a kept dropped node follows it
            i = f["id"]
            if self.status.get(i) == "follow" and self.tp.get(i) in kept:
                kept.add(i)
        self.kept = kept

    def _rehome(self):
        for i in sorted(self.kept, key=lambda x: (self.o_order.get(x, len(self.o_order)), self.f_order.get(x, 0))):
            if i == self.root:
                continue
            p = self.tp[i]
            if self.status[i] != "dropped" and p is not None and p in self.kept:
                continue
            q = self.O[i].get("parent") if i in self.O else None
            while q is not None and q not in self.kept:
                q = self.O[q].get("parent") if q in self.O else None
            q = q or self.root
            self._set(i, self.status[i], q, "old" if i in self.O and self.O[i].get("parent") == q else "end")
            self.rehomed.append(i)

    # ------------------------------------------------------------ the result

    def _children(self, p, members):
        a = sorted((m for m in members if self.how[m] == "fresh"), key=lambda m: self.f_order.get(m, 0))
        a_set = set(a)
        b = {m for m in members if self.how[m] == "old" and m in self.O and self.O[m].get("parent") == p}
        rest = sorted((m for m in members if m not in a_set and m not in b),
                      key=lambda m: (self.f_order.get(m, len(self.f_order)), self.o_order.get(m, 0)))
        old_kids = self.o_kids.get(p, []) if p in self.O else []
        pn = self.nodes.get(p) or {}
        if "order" in (pn.get("edited") or []):
            # The user reordered these: keep their order; new ones go after their previous sibling in the outline.
            listed = [x for x in old_kids if x in a_set]
            out, have, prev = list(listed), set(listed), None
            for x in a:
                if x not in have:
                    out.insert(out.index(prev) + 1 if prev is not None else 0, x)
                prev = x
            a = out
        out, anchor = list(a), 0
        for x in old_kids:  # the user's and kept items go after the sibling they followed before
            if x in b:
                out.insert(anchor, x)
                anchor += 1
            elif x in a_set:
                anchor = out.index(x) + 1
        return out + rest

    def _build(self):
        old, kept = self.old, self.kept
        groups = {}
        for i in kept:
            if i != self.root:
                groups.setdefault(self.tp[i], []).append(i)
        kids = {p: self._children(p, members) for p, members in groups.items()}
        order = []

        def walk(i):
            order.append(i)
            for c in kids.get(i, []):
                walk(c)

        walk(self.root)
        nodes = []
        stale_new = []
        for i in order:
            n = self.nodes[i]
            n["parent"] = self.tp[i]
            if self.status[i] == "vanished":
                if not n.get("stale"):
                    stale_new.append(i)
                n["stale"] = True
            elif self.status[i] != "user":
                n.pop("stale", None)
            o, f = self.O.get(i), self.F.get(i)
            for key in ("side", "color"):
                n.pop(key, None)
            if n["parent"] == self.root:
                src = o if o and o.get("parent") == self.root and o.get("side") else f
                for key in ("side", "color"):
                    if src and key in src:
                        n[key] = src[key]
            else:
                # An item's own colour: the map's (the user's, or kept from before), else the
                # fresh outline's. A branch that became an item loses its branch colour.
                src = o if o and o.get("parent") != self.root and "color" in o else f
                if src and src.get("parent") != self.root and "color" in src:
                    n["color"] = src["color"]
            nodes.append(n)

        ids = set(order)
        old_links = {}
        for ln in old.get("links") or []:
            old_links.setdefault((ln.get("from"), ln.get("to"), ln.get("type", "relates")), ln.get("id"))
        answers = {k for k, n in self.O.items() if n.get("asked")}
        user_links = [dict(ln) for ln in old.get("links") or []
                      if (ln.get("origin") == "user" or ln.get("from") in answers or ln.get("to") in answers)
                      and ln.get("from") in ids and ln.get("to") in ids]
        removed_links = dtm.trim_removed_links(old.get("removedLinks"), ids)
        used = {ln.get("id") for ln in user_links}
        links = []
        for ln in self.fresh.get("links") or []:
            # Claude's links follow the fresh outline, except the ones the user deleted (or
            # rejected) and the ones the user has made too.
            if ln["from"] in ids and ln["to"] in ids and not any(
                    dtm.same_link(ln, x) for x in removed_links + user_links):
                ln = dict(ln)
                ln.pop("origin", None)
                was = old_links.get((ln["from"], ln["to"], ln["type"]))
                ln["id"] = was if was and was not in used else None
                used.add(ln["id"])
                links.append(ln)
        k = 1
        for ln in links:
            if ln["id"] is None:
                while f"l{k}" in used:
                    k += 1
                ln["id"] = f"l{k}"
                used.add(ln["id"])

        meta = dict(self.fresh["meta"], id=old["meta"]["id"], built=self.today)
        view = dtm.trim_view(old.get("view"), ids, lambda k: (self.O.get(k) or {}).get("parent") == self.tp[k],
                             {k for k in ids if self.tp.get(k) == self.root})
        view = dtm.keep_layout(view, self.fresh.get("view"))
        data = dict(old)
        data.update(meta=meta, preset=dtm.current_preset({"preset": old["preset"], "meta": meta}), nodes=nodes, links=links + user_links, view=view,
                    inbox=[x for x in old.get("inbox") or [] if isinstance(x, dict) and x.get("node") in ids],
                    study={k: v for k, v in (old.get("study") or {}).items() if k in ids})
        answered = dtm.trim_answered(old.get("answered"), ids)
        if answered:
            data["answered"] = answered
        else:
            data.pop("answered", None)
        dtm.keep_answers(old, data, ids)
        if not data.get("removed"):
            data.pop("removed", None)
        if removed_links:
            data["removedLinks"] = removed_links
        else:
            data.pop("removedLinks", None)

        moved = {}
        for i in order:
            o = self.O.get(i)
            if (o and self.status[i] == "fresh" and o.get("parent") != self.tp[i] and i not in self.undone
                    and i not in self.rehomed and (self.how[i] == "fresh" or i in self.into_placed)):
                moved[i] = o.get("parent")
        removed = [{"id": i, "label": self.base.value(self.O[i], "label"), "parent": self.O[i].get("parent")}
                   for i in self.o_order if self.status.get(i) == "vanished" and i not in kept]
        body = {
            "added": [i for i in order if i not in self.O],
            "updated": {i: v for i, v in self.updated.items() if i in ids},
            "moved": moved,
            "removed": removed,
            "conflicts": {i: v for i, v in self.conflicts.items() if v and i in ids},
            "stale": stale_new,
            "undone": [i for i in self.undone if i in ids],
            "rehomed": [i for i in dict.fromkeys(self.rehomed) if i in ids],
            "dropped": sum(1 for i, s in self.status.items() if s in ("dropped", "follow") and i not in kept),
        }
        body = {k: v for k, v in body.items() if v}
        data.pop("refresh", None)
        if body:
            data["refresh"] = dict({"at": self.today, "since": old["meta"].get("built", "")}, **body)
        self.info = {
            "refresh": body,
            "stale": sum(1 for n in nodes if n.get("stale")),
            "user_items": sum(1 for n in nodes if n.get("origin") == "user"),
            "changes": sum(len(n.get("edited") or []) for n in nodes if n.get("origin") != "user"),
            "notes": sum(1 for n in nodes if n.get("notes")),
        }
        return data


# ---------------------------------------------------------------- the report

def _count(k, one, many=None):
    return f"{k} {one if k == 1 else (many or one + 's')}"


def _and(words):
    return words[0] if len(words) == 1 else ", ".join(words[:-1]) + " and " + words[-1]


def report(data, info, map_name, backup=None, dry_run=False):
    """What the refresh did, as short text for Claude to pass on."""
    by_id = {n["id"]: n for n in data["nodes"]}

    def ref(i):
        return f"#{i} {_q(by_id[i]['label'])}" if i in by_id else f"#{i}"

    sources = ", ".join(s["name"] for s in data["meta"].get("sources") or []) or "Claude's own knowledge"
    if dry_run:
        out = [f"Dry run, nothing was written. Refreshing {map_name} from {sources} would give:"]
    else:
        out = [f"Refreshed {map_name} from {sources}. The old map is in {backup}."]
    r = info["refresh"]
    counts = [len(r.get("added", [])), len(r.get("updated", {})), len(r.get("moved", {})), len(r.get("removed", []))]
    if any(counts) or r.get("stale"):
        out.append("From the source: {} new, {} updated, {} moved, {} removed.".format(*counts))
    else:
        out.append("Nothing changed in the source.")
    out.append(f"Your work kept: {_count(info['user_items'], 'item')} you added, "
               f"{_count(info['changes'], 'change')}, {_count(info['notes'], 'note')}.")
    if r.get("dropped"):
        out.append(f"Left out: {_count(r['dropped'], 'new item')} under parts you deleted.")
    look = []
    for i, fields in r.get("conflicts", {}).items():
        names = [FIELD_NAMES.get(f, f) for f in fields]
        look.append(f"- {ref(i)}: the source changed the {_and(names)} you had changed. Your version is kept.")
    for i in r.get("stale", []):
        look.append(f"- {ref(i)}: no longer in the source. Kept because it has your work.")
    for i in r.get("undone", []):
        look.append(f"- {ref(i)}: your move was undone, because the source now puts its new parent inside it.")
    for i in r.get("rehomed", []):
        look.append(f"- {ref(i)}: its place in the map is gone, so it's now under {ref(by_id[i]['parent'])}.")
    if look:
        out.append("Needs a look in the page (What changed):")
        out += look
    older = info["stale"] - len(r.get("stale", []))
    if older:
        out.append(f"Still marked \"Not in source\" from before: {_count(older, 'item')}.")
    return "\n".join(out) + "\n"


# ---------------------------------------------------------------- command line

def _header_id(text):
    for line in text.lstrip("﻿").splitlines():
        s = line.strip()
        if s == "---":
            break
        key, sep, value = s.partition(":")
        if sep and key.strip().lower() == "id":
            return value.strip()
    return None


def main(argv=None):
    ap = argparse.ArgumentParser(description="Refresh a doc-to-map page from a fresh outline of its source.")
    ap.add_argument("map", help="the .map.html to refresh")
    ap.add_argument("outline", help="the fresh outline, written from read.py --base and the source")
    ap.add_argument("--dry-run", action="store_true", help="print the report and write nothing")
    ap.add_argument("--force", action="store_true", help="merge even if the outline looks like it lost ids")
    ap.add_argument("--keep-outline", action="store_true", help="don't delete the outline after merging")
    a = ap.parse_args(argv)
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")

    name = os.path.basename(a.map)
    try:
        page = dtm.read_text(a.map)
        old = dtm.validate_data(dtm.extract_data(page))
        text = dtm.read_text(a.outline)
        given = _header_id(text)
        if given and given != old["meta"]["id"]:
            raise dtm.MapError([f"The outline is for the map '{given}', but {name} is the map '{old['meta']['id']}'. "
                                "Start from read.py --base of this map."])
        reserved = {n["id"] for n in old["nodes"]} | {r["id"] for r in old.get("removed") or []}
        fresh = dtm.parse_outline(text, reserved=reserved)
        data, info = merge(old, fresh, force=a.force)
    except Guard as e:
        print("The map wasn't refreshed: the outline looks like it lost some ids.", file=sys.stderr)
        for p in e.problems:
            print(f"- {p}", file=sys.stderr)
        print("Fix the outline and run again, or run again with --force if it's right.", file=sys.stderr)
        return 3
    except dtm.MapError as e:
        print("The map wasn't refreshed. Fix these and run again:", file=sys.stderr)
        for p in e.problems:
            print(f"- {p}", file=sys.stderr)
        return 1
    except OSError as e:
        print(f"Can't read {e.filename or a.map}: {e.strerror or e}.", file=sys.stderr)
        return 1

    folders = (os.path.dirname(os.path.abspath(a.outline)), os.path.dirname(os.path.abspath(a.map)))
    dtm.add_source_hashes(data, *folders)
    dtm.keep_web_hashes(data, old)
    dtm.add_checkboxes(data, *folders)
    backup = a.map + ".bak"
    if not a.dry_run:
        try:
            if dtm.read_text(a.map) != page:
                print(f"{name} changed while merging (was it saved from the browser?), so nothing was written. "
                      "Run again.", file=sys.stderr)
                return 1
            dtm.write_text(backup, page)
            dtm.write_text(a.map, dtm.render_page(data))
        except dtm.MapError as e:
            print("\n".join(e.problems), file=sys.stderr)
            return 1
        except OSError as e:
            print(f"Can't write {e.filename or a.map}: {e.strerror or e}.", file=sys.stderr)
            return 1
        if not a.keep_outline and os.path.abspath(a.outline) != os.path.abspath(a.map):
            os.remove(a.outline)
            dtm.remove_extracts(data, a.outline, os.path.dirname(os.path.abspath(a.outline)),
                                os.path.dirname(os.path.abspath(a.map)))
    sys.stdout.write(report(data, info, name, os.path.basename(backup), a.dry_run))
    return 0


if __name__ == "__main__":
    sys.exit(main())
