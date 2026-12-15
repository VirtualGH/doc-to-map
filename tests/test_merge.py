"""Tests for the refresh: read.py --base and merge.py.

Run from the repo root: python -m unittest discover -s tests
The user's edits are made here the way the page makes them (edit.js), on small maps.
"""
import copy
import datetime
import json
import os
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPTS = os.path.join(ROOT, "plugins", "doc-to-map", "skills", "doc-to-map", "scripts")
sys.path.insert(0, SCRIPTS)
import dtm  # noqa: E402
import merge  # noqa: E402

BUILT = datetime.date(2026, 11, 23)
LATER = datetime.date(2026, 11, 30)

BASE = """title: Plants
source: notes.md
---
- Plants
  - Light {#light} :: Light becomes energy.
    - Photosystem {#ps} :: Absorbs light.
    - Water {#water} :: Split for electrons.
  - Calvin {#calvin} :: Fixes CO2.
    - Rubisco {#rubisco} :: The enzyme.
    - Stroma {#stroma}
  - Terms {#terms}
    - ATP {#atp}
    - NADPH {#nadph}
"""


def build(text=BASE):
    return dtm.parse_outline(text, today=BUILT)


def node(d, i):
    return next(n for n in d["nodes"] if n["id"] == i)


def ids(d):
    return [n["id"] for n in d["nodes"]]


def kids(d, i):
    return [n["id"] for n in d["nodes"] if n.get("parent") == i]


# ---------------------------------------------------------------- the user's edits, as edit.js makes them

def _track(n, field, before):
    orig, edited = n.setdefault("orig", {}), n.setdefault("edited", [])
    if field not in edited:
        edited.append(field)
        orig[field] = before
    elif dtm.same(orig.get(field), n.get(field)):
        edited.remove(field)
        orig.pop(field, None)
    for key in ("edited", "orig"):
        if not n[key]:
            del n[key]


def edit(d, i, **fields):
    n = node(d, i)
    for f, v in fields.items():
        before = n.get(f)
        n[f] = v
        if f != "notes" and n.get("origin") != "user":
            _track(n, f, before)
    return d


def _relist(d, children):
    out = []

    def walk(i):
        out.append(node(d, i))
        for c in children.get(i, []):
            walk(c)

    walk(next(n["id"] for n in d["nodes"] if n.get("parent") is None))
    d["nodes"] = out


def _children(d):
    ch = {}
    for n in d["nodes"]:
        ch.setdefault(n.get("parent"), []).append(n["id"])
    return ch


def move(d, i, parent, at=None):
    n = node(d, i)
    ch = _children(d)
    ch[n["parent"]].remove(i)
    if parent != n["parent"]:
        before = n["parent"]
        n["parent"] = parent
        if n.get("origin") != "user":
            _track(n, "parent", before)
    else:
        p = node(d, parent)
        if p.get("origin") != "user" and "order" not in (p.get("edited") or []):
            p.setdefault("edited", []).append("order")
    lst = ch.setdefault(parent, [])
    lst.insert(len(lst) if at is None else at, i)
    _relist(d, ch)
    return d


def add_user(d, parent, i, label, at=None, **fields):
    d["nodes"].append(dict({"id": i, "parent": parent, "label": label, "origin": "user"}, **fields))
    ch = _children(d)
    ch[parent].remove(i)
    ch[parent].insert(len(ch[parent]) if at is None else at, i)
    _relist(d, ch)
    return d


def delete(d, i, into=None):
    n = node(d, i)
    base_parent = dtm.Base.claimed(n)
    if into is None:
        gone, todo = [], [i]
        while todo:
            x = todo.pop(0)
            gone.append(x)
            todo += kids(d, x)
        for x in gone:
            m = node(d, x)
            if m.get("origin") != "user":
                d.setdefault("removed", []).append({"id": x, "label": m["label"], "parent": dtm.Base.claimed(m)})
        d["nodes"] = [m for m in d["nodes"] if m["id"] not in gone]
        return d
    ch = _children(d)
    inside = ch.pop(i, [])
    for c in inside:
        cn = node(d, c)
        cn["parent"] = into
        if cn.get("origin") != "user":
            _track(cn, "parent", i)
    lst = ch[n["parent"]]
    if into == n["parent"]:
        at = lst.index(i)
        lst[at:at + 1] = inside
    else:
        lst.remove(i)
        ch.setdefault(into, []).extend(inside)
    d["nodes"] = [m for m in d["nodes"] if m["id"] != i]
    if n.get("origin") != "user":
        d.setdefault("removed", []).append({"id": i, "label": n["label"], "parent": base_parent, "into": into})
    _relist(d, ch)
    return d


# ---------------------------------------------------------------- refresh helpers

def reserved(d):
    return {n["id"] for n in d["nodes"]} | {r["id"] for r in d.get("removed") or []}


def refresh(old, text, force=False):
    fresh = dtm.parse_outline(text, today=LATER, reserved=reserved(old))
    return merge.merge(old, fresh, today=LATER, force=force)


def base_text(d):
    return dtm.base_outline(d)


def replace(text, old, new):
    assert old in text, old
    return text.replace(old, new, 1)


class MergeTest(unittest.TestCase):
    def assertStable(self, data):
        """Refreshing a map with its own base outline changes nothing but the build date."""
        again, info = refresh(data, base_text(data))
        self.assertEqual(info["refresh"], {}, "nothing should count as changed")
        self.assertNotIn("refresh", again)

        def plain(d):
            d = {k: v for k, v in copy.deepcopy(d).items() if k != "refresh"}
            d["meta"].pop("built", None)
            d["links"] = sorted(d.get("links") or [], key=lambda ln: ln["id"])
            return d

        self.assertEqual(plain(again), plain(data))
        self.assertEqual(again["meta"]["built"], LATER.isoformat())

    def test_base_of_a_new_map_is_its_outline(self):
        data = build()
        self.assertEqual(build(base_text(data))["nodes"], data["nodes"])
        self.assertStable(data)

    def test_unedited_node_takes_the_fresh_values(self):
        data = build()
        text = replace(base_text(data), "Absorbs light.", "Absorbs red and blue light.")
        new, info = refresh(data, text)
        self.assertEqual(node(new, "ps")["text"], "Absorbs red and blue light.")
        self.assertEqual(new["refresh"]["updated"], {"ps": {"text": "Absorbs light."}})
        self.assertEqual(new["refresh"]["since"], "2026-11-23")
        self.assertIn("From the source: 0 new, 1 updated, 0 moved, 0 removed.", merge.report(new, info, "m.map.html", "m.bak"))
        self.assertStable(new)

    def test_changed_code_counts_as_updated(self):
        data = build(replace(BASE, "    - Rubisco {#rubisco} :: The enzyme.\n",
                             "    - Rubisco {#rubisco} :: The enzyme.\n      ```python\n      fix(co2)\n      ```\n"))
        self.assertStable(data)
        text = replace(base_text(data), "fix(co2)", "fix(co2, rubp)")
        new, info = refresh(data, text)
        self.assertEqual(node(new, "rubisco")["code"], [{"lang": "python", "text": "fix(co2, rubp)"}])
        self.assertEqual(new["refresh"]["updated"], {"rubisco": {"code": [{"lang": "python", "text": "fix(co2)"}]}})
        self.assertStable(new)

    def test_edited_field_is_kept_and_a_source_change_under_it_is_a_conflict(self):
        data = edit(build(), "light", label="Light stage")
        same, _ = refresh(data, base_text(data))
        self.assertEqual(node(same, "light")["label"], "Light stage")
        new, info = refresh(data, replace(base_text(data), "- Light {", "- Light reactions {"))
        n = node(new, "light")
        self.assertEqual((n["label"], n["edited"], n["orig"]), ("Light stage", ["label"], {"label": "Light reactions"}))
        self.assertEqual(new["refresh"]["conflicts"], {"light": {"label": "Light"}})
        self.assertIn('- #light "Light stage": the source changed the label you had changed. Your version is kept.',
                      merge.report(new, info, "m.map.html", "m.bak"))
        self.assertStable(new)

    def test_an_edit_the_source_caught_up_with_is_no_longer_an_edit(self):
        data = edit(build(), "light", label="Light reactions", status="todo")
        new, _ = refresh(data, replace(base_text(data), "- Light {", "- Light reactions {"))
        n = node(new, "light")
        self.assertEqual((n["label"], n["edited"], n["orig"]), ("Light reactions", ["status"], {"status": None}))
        self.assertNotIn("conflicts", new.get("refresh", {}))

    def test_new_items_and_user_items_keep_their_places(self):
        data = add_user(build(), "light", "u1", "My question", at=1, notes="ask")
        text = replace(base_text(data), "    - Photosystem {", "    - Chlorophyll :: The green pigment.\n    - Photosystem {")
        new, info = refresh(data, text)
        self.assertEqual(kids(new, "light"), ["chlorophyll", "ps", "u1", "water"])
        self.assertEqual(node(new, "u1")["notes"], "ask")
        self.assertEqual(new["refresh"]["added"], ["chlorophyll"])
        self.assertIn("Your work kept: 1 item you added, 0 changes, 1 note.", merge.report(new, info, "m", "b"))
        self.assertStable(new)

    def test_new_ids_never_take_an_old_one(self):
        data = build()
        text = replace(base_text(data), "  - Terms {", "  - Water :: Another water.\n  - Terms {")
        new, _ = refresh(data, text)
        self.assertIn("water-2", ids(new))
        self.assertEqual(node(new, "water")["parent"], "light")

    def test_a_node_that_left_the_source_goes_unless_it_has_the_users_work(self):
        data = build()
        text = replace(base_text(data), "    - Water {#water} :: Split for electrons.\n", "")
        new, info = refresh(data, text)
        self.assertNotIn("water", ids(new))
        self.assertEqual(new["refresh"]["removed"], [{"id": "water", "label": "Water", "parent": "light"}])

        noted = edit(build(), "water", notes="mine")
        new, info = refresh(noted, text)
        self.assertTrue(node(new, "water")["stale"])
        self.assertEqual(new["refresh"]["stale"], ["water"])
        self.assertIn('- #water "Water": no longer in the source. Kept because it has your work.',
                      merge.report(new, info, "m", "b"))
        self.assertIn('// kept for the user, not in the source: #water "Water"', base_text(new))
        self.assertStable(new)

        again, info = refresh(new, base_text(new))
        self.assertTrue(node(again, "water")["stale"])
        self.assertIn('Still marked "Not in source" from before: 1 item.', merge.report(again, info, "m", "b"))

    def test_a_parent_that_left_stays_while_it_holds_the_users_item(self):
        data = add_user(build(), "terms", "u1", "My example")
        text = base_text(data).split("  - Terms {")[0]
        new, _ = refresh(data, text)
        self.assertEqual(kids(new, "terms"), ["u1"])
        self.assertTrue(node(new, "terms")["stale"])
        self.assertNotIn("stale", node(new, "u1"))
        self.assertEqual([r["id"] for r in new["refresh"]["removed"]], ["atp", "nadph"])
        self.assertStable(new)

    def test_a_deleted_item_stays_out_with_what_is_new_inside_it(self):
        data = delete(build(), "terms")
        text = base_text(data) + "  - Terms {#terms}\n    - ATP {#atp}\n    - GTP\n"
        new, info = refresh(data, text)
        self.assertNotIn("terms", ids(new))
        self.assertNotIn("gtp", ids(new))
        self.assertEqual(new["refresh"]["dropped"], 1)
        self.assertIn("Left out: 1 new item under parts you deleted.", merge.report(new, info, "m", "b"))
        self.assertEqual(new["removed"], data["removed"])
        self.assertStable(new)

    def test_a_deleted_item_whose_inside_was_kept_passes_new_items_on(self):
        data = delete(build(), "terms", into="calvin")
        self.assertEqual(kids(data, "calvin"), ["rubisco", "stroma", "atp", "nadph"])
        self.assertStable(data)
        text = replace(base_text(data), "    - ATP {#atp}\n    - NADPH {#nadph}\n", "")
        text += "  - Terms {#terms}\n    - ATP {#atp}\n    - NADPH {#nadph}\n    - GTP\n"
        new, _ = refresh(data, text)
        self.assertEqual(kids(new, "calvin"), ["rubisco", "stroma", "atp", "nadph", "gtp"])
        self.assertEqual(node(new, "gtp")["orig"], {"parent": "terms"})
        self.assertNotIn("conflicts", new["refresh"])
        self.assertStable(new)

    def test_a_user_move_is_kept_and_follows_the_source(self):
        data = move(build(), "stroma", "light")
        same, _ = refresh(data, base_text(data))
        self.assertEqual(node(same, "stroma")["parent"], "light")
        text = replace(base_text(data), "    - Stroma {#stroma}\n", "") + "  - Stroma {#stroma}\n"
        new, info = refresh(data, text)
        n = node(new, "stroma")
        self.assertEqual((n["parent"], n["orig"]), ("light", {"parent": "plants"}))
        self.assertEqual(new["refresh"]["conflicts"], {"stroma": {"parent": "calvin"}})
        self.assertIn("the source changed the place in the map you had changed", merge.report(new, info, "m", "b"))
        self.assertStable(new)

    def test_a_loop_undoes_the_users_move(self):
        data = move(build(), "calvin", "light")
        text = (f"title: Plants\nsource: notes.md\nid: {data['meta']['id']}\n---\n- Plants {{#plants}}\n"
                "  - Calvin {#calvin} :: Fixes CO2.\n"
                "    - Light {#light} :: Light becomes energy.\n"
                "      - Photosystem {#ps} :: Absorbs light.\n      - Water {#water} :: Split for electrons.\n"
                "    - Rubisco {#rubisco} :: The enzyme.\n    - Stroma {#stroma}\n"
                "  - Terms {#terms}\n    - ATP {#atp}\n    - NADPH {#nadph}\n")
        new, info = refresh(data, text)
        self.assertEqual(node(new, "light")["parent"], "calvin")
        self.assertEqual(node(new, "calvin")["parent"], "plants")
        self.assertNotIn("edited", node(new, "calvin"))
        self.assertEqual(new["refresh"]["undone"], ["calvin"])
        self.assertIn("your move was undone", merge.report(new, info, "m", "b"))
        self.assertStable(new)

    def test_a_users_reorder_is_kept(self):
        data = move(build(), "water", "light", at=0)
        self.assertEqual(node(data, "light")["edited"], ["order"])
        text = replace(base_text(data), "    - Photosystem {", "    - Chlorophyll\n    - Photosystem {")
        new, _ = refresh(data, text)
        self.assertEqual(kids(new, "light"), ["water", "chlorophyll", "ps"])
        plain, _ = refresh(build(), replace(base_text(build()), "    - Water {#water} :: Split for electrons.\n", "")
                           .replace("    - Photosystem {", "    - Water {#water} :: Split for electrons.\n    - Photosystem {"))
        self.assertEqual(kids(plain, "light"), ["water", "ps"], "without a reorder, the source's order wins")
        self.assertStable(new)

    def test_view_inbox_and_study_follow_the_nodes(self):
        data = build()
        data["view"] = {"positions": {"ps": [5, 5], "stroma": [1, 2], "water": [3, 3]}, "theme": "dark"}
        data["inbox"] = [{"id": "a1", "node": "water", "ask": "why", "at": "2026-11-23"},
                         {"id": "a2", "node": "ps", "ask": "how", "at": "2026-11-23"}]
        data["study"] = {"water": {"seen": 1, "knew": 1, "last": "2026-12-01", "ok": True},
                         "ps": {"seen": 2, "knew": 0, "last": "2026-12-02", "ok": False}}
        text = replace(base_text(data), "    - Water {#water} :: Split for electrons.\n", "")
        text = replace(text, "    - Photosystem {#ps} :: Absorbs light.\n", "") + "    - Photosystem {#ps} :: Absorbs light.\n"
        new, _ = refresh(data, text)
        self.assertEqual(node(new, "ps")["parent"], "terms")
        self.assertEqual(new["refresh"]["moved"], {"ps": "light"})
        self.assertEqual(new["view"], {"positions": {"stroma": [1, 2]}, "theme": "dark"})
        self.assertEqual(new["inbox"], [{"id": "a2", "node": "ps", "ask": "how", "at": "2026-11-23"}])
        self.assertEqual(new["study"], {"ps": {"seen": 2, "knew": 0, "last": "2026-12-02", "ok": False}})

    def test_all_around_offsets_and_angles_follow_the_nodes(self):
        data = build()
        data["view"] = {"layout": "around", "around": {
            "positions": {"ps": [5, 5], "stroma": [1, 2]}, "angles": {"light": 30, "terms": 200, "calvin": 120}}}
        self.assertStable(data)
        # The source moves Terms under Calvin and Photosystem under Terms.
        text = replace(base_text(data), "  - Terms {#terms left c3}\n", "    - Terms {#terms}\n")
        text = replace(text, "    - ATP {#atp}\n    - NADPH {#nadph}\n", "      - ATP {#atp}\n      - NADPH {#nadph}\n")
        text = replace(text, "    - Photosystem {#ps} :: Absorbs light.\n", "")
        text += "      - Photosystem {#ps} :: Absorbs light.\n"
        new, _ = refresh(data, text)
        self.assertEqual(node(new, "terms")["parent"], "calvin")
        self.assertEqual(new["view"], {"layout": "around", "around": {
            "positions": {"stroma": [1, 2]}, "angles": {"light": 30, "calvin": 120}}})
        self.assertStable(new)

    def test_a_layout_line_switches_the_layout(self):
        data = build()
        data["view"] = {"layout": "around", "around": {"angles": {"light": 30}}}
        self.assertNotIn("layout:", base_text(data), "the base leaves the layout to the user")
        new, _ = refresh(data, replace(base_text(data), "\n---\n", "\nlayout: sides\n---\n"))
        self.assertEqual(new["view"], {"layout": "sides", "around": {"angles": {"light": 30}}})
        new, _ = refresh(new, replace(base_text(new), "\n---\n", "\nlayout: around\n---\n"))
        self.assertEqual(new["view"]["layout"], "around")
        self.assertStable(new)

    def test_branches_keep_their_side_and_colour(self):
        data = build()
        node(data, "light")["side"], node(data, "light")["color"] = "left", 7
        text = base_text(data) + "  - Glossary\n"
        new, _ = refresh(data, text)
        self.assertEqual((node(new, "light")["side"], node(new, "light")["color"]), ("left", 7))
        g = node(new, "glossary")
        self.assertIn(g["side"], ("left", "right"))
        self.assertNotIn(g["color"], {node(new, b)["color"] for b in ("light", "calvin", "terms")})

    def test_items_keep_the_users_colour(self):
        data = build()
        node(data, "water")["color"] = 4
        # Only in node attributes: the map's random id can contain "c4".
        self.assertNotRegex(base_text(data), r"\{[^}]*\bc4\b", "an item's colour is the user's work, not in the base")
        new, report = refresh(data, replace(base_text(data), "Split for electrons.", "Split for its electrons."))
        self.assertEqual(node(new, "water")["color"], 4)
        self.assertStable(new)

    def test_links_follow_the_outline_and_keep_their_ids(self):
        data = build(replace(BASE, "    - Water {#water} :: Split for electrons.\n",
                             "    - Water {#water} :: Split for electrons.\n      -> #rubisco\n      -> #atp supports\n"))
        self.assertEqual([ln["id"] for ln in data["links"]], ["l1", "l2"])
        text = replace(base_text(data), "      -> #rubisco\n", "")
        text = replace(text, "    - Rubisco {#rubisco} :: The enzyme.\n", "    - Rubisco {#rubisco} :: The enzyme.\n      -> #ps\n")
        new, _ = refresh(data, text)
        self.assertEqual(sorted((ln["id"], ln["from"], ln["to"]) for ln in new["links"]),
                         [("l1", "rubisco", "ps"), ("l2", "water", "atp")])

    def test_links_the_user_deleted_rejected_or_made_stay_that_way(self):
        data = build(replace(BASE, "    - Water {#water} :: Split for electrons.\n",
                             "    - Water {#water} :: Split for electrons.\n      -> #rubisco\n      -> #atp supports\n"
                             "      -> #stroma contradicts suggested :: two places?\n"))
        self.assertIs(data["links"][2]["suggested"], True)
        # As edit.js does it: the user deletes l1, rejects the suggestion and makes a link of their own.
        data["links"] = [data["links"][1], {"id": "ul1", "from": "ps", "to": "calvin", "type": "depends-on", "origin": "user"}]
        data["removedLinks"] = [{"from": "water", "to": "rubisco", "type": "relates"},
                                {"from": "water", "to": "stroma", "type": "contradicts", "suggested": True}]
        text = base_text(data)
        self.assertNotIn("-> #calvin", text, "the user's link isn't in the base")
        self.assertIn("// link deleted by the user: #water -> #rubisco relates\n", text)
        self.assertIn("// suggestion rejected by the user: #water -> #stroma contradicts\n", text)
        self.assertStable(data)
        # Claude adds them all again anyway (Rubisco -> Water is the deleted link the other way
        # round, which is the same for relates), and one new link.
        text = replace(text, "      -> #atp supports\n",
                       "      -> #atp supports\n      -> #stroma contradicts suggested\n")
        text = replace(text, "    - Photosystem {#ps} :: Absorbs light.\n",
                       "    - Photosystem {#ps} :: Absorbs light.\n      -> #calvin depends-on\n      -> #calvin supports\n")
        text = replace(text, "    - Rubisco {#rubisco} :: The enzyme.\n", "    - Rubisco {#rubisco} :: The enzyme.\n      -> #water\n")
        new, _ = refresh(data, text)
        self.assertEqual(sorted((ln["id"], ln["from"], ln["to"], ln["type"], ln.get("origin")) for ln in new["links"]),
                         [("l1", "ps", "calvin", "supports", None), ("l2", "water", "atp", "supports", None),
                          ("ul1", "ps", "calvin", "depends-on", "user")])
        self.assertEqual(new["removedLinks"], data["removedLinks"])
        self.assertStable(new)
        # A record goes with its node: Rubisco leaves the source.
        gone, _ = refresh(new, replace(base_text(new), "    - Rubisco {#rubisco} :: The enzyme.\n", ""))
        self.assertEqual(gone["removedLinks"], [data["removedLinks"][1]])

    def test_refusals(self):
        data = add_user(build(), "light", "u1", "Mine")
        base = base_text(data)
        cases = [
            (base + "  - Mine again {#u1}\n", "an item the user added"),
            (base + "  - X {origin=user}\n", "origin=user"),
            (base + "  - X {edited=label}\n", "edited="),
            (base + "  - X\n    ~ a note\n", "notes are the user's"),
        ]
        for text, fragment in cases:
            with self.assertRaises(dtm.MapError) as e:
                refresh(data, text)
            self.assertIn(fragment, "\n".join(e.exception.problems))
        other = copy.deepcopy(data)
        other["preset"]["id"] = "study"
        with self.assertRaises(dtm.MapError) as e:
            refresh(other, base)
        self.assertIn("Write 'preset: study'", "\n".join(e.exception.problems))
        with self.assertRaises(dtm.MapError) as e:
            refresh(data, "title: Plants\n---\n- Plants\n")
        self.assertIn("no 'source:' line", "\n".join(e.exception.problems))
        with self.assertRaises(dtm.MapError) as e:
            refresh(data, replace(base, "- Plants {#plants}", "- Other root\n  - Plants {#plants}"))
        self.assertIn("must be the root of the outline", "\n".join(e.exception.problems))
        renamed, _ = refresh(data, replace(base, "- Plants {#plants}", "- Plants and light"))
        self.assertEqual(ids(renamed)[0], "plants", "the outline's root always takes the map's root id")

    def test_guards_stop_a_merge_that_lost_ids(self):
        data = edit(build(), "water", notes="mine")
        text = replace(base_text(data), "    - Water {#water}", "    - Water")
        with self.assertRaises(merge.Guard) as e:
            refresh(data, text)
        self.assertIn('#water-2 "Water" is new, but the map had #water "Water"', e.exception.problems[0])
        forced, _ = refresh(data, text, force=True)
        self.assertTrue(node(forced, "water")["stale"])

        deleted = delete(build(), "terms")
        with self.assertRaises(merge.Guard) as e:
            refresh(deleted, base_text(deleted) + "  - Terms\n")
        self.assertIn("Give it {#terms}", e.exception.problems[0])

        lost = BASE.replace(" {#light}", "").replace(" {#calvin}", "").replace(" {#ps}", "").replace(" {#water}", "") \
            .replace(" {#rubisco}", "").replace(" {#stroma}", "")
        with self.assertRaises(merge.Guard) as e:
            refresh(build(), lost.replace("Light", "Light!").replace("Water", "Water!").replace("Rubisco", "Rubisco!")
                    .replace("Calvin", "Calvin!").replace("Photosystem", "PS").replace("Stroma", "Stroma!"))
        self.assertIn("6 of the map's 9 items from the source aren't in the outline", "\n".join(e.exception.problems))

    def test_the_inputs_are_not_changed(self):
        data = edit(build(), "light", label="Mine")
        before = copy.deepcopy(data)
        refresh(data, replace(base_text(data), "Absorbs light.", "x"))
        self.assertEqual(data, before)


class BaseTest(unittest.TestCase):
    def test_base_outline_puts_the_users_work_back(self):
        data = build()
        edit(data, "ps", label="PS II", text="Mine", notes="note")
        move(data, "stroma", "light")
        add_user(data, "calvin", "u1", "Mine")
        delete(data, "atp")
        text = base_text(data)
        self.assertIn("- Photosystem {#ps} :: Absorbs light.", text)
        self.assertNotIn("Mine", text)
        self.assertNotIn("~", text)
        self.assertNotIn("edited=", text)
        base = build(text)
        self.assertEqual(node(base, "stroma")["parent"], "calvin")
        self.assertIn('// deleted by the user: #atp "ATP" (was under #terms)', text)

    def test_base_follows_a_deleted_parent_to_who_took_over(self):
        data = move(build(), "atp", "light")
        delete(data, "terms", into="calvin")
        base = build(base_text(data))
        self.assertEqual(node(base, "atp")["parent"], "calvin", "its old parent is gone, and calvin took its place")
        self.assertEqual(node(base, "nadph")["parent"], "calvin")
        delete(data, "calvin")
        self.assertEqual(node(build(base_text(data)), "atp")["parent"], "plants",
                         "calvin is gone too: the root, calvin's old parent, stands for both")

    def test_source_states_and_hashes(self):
        with tempfile.TemporaryDirectory() as tmp:
            with open(os.path.join(tmp, "notes.md"), "w", encoding="utf-8", newline="\n") as f:
                f.write("# Plants\n")
            data = dtm.add_source_hashes(build(), tmp)
            s = data["meta"]["sources"][0]
            self.assertEqual((len(s["sha256"]), s["size"]), (16, 9))
            self.assertEqual(dtm.source_states(data, tmp), [("notes.md", "unchanged since the build")])
            with open(os.path.join(tmp, "notes.md"), "a", encoding="utf-8", newline="\n") as f:
                f.write("More.\n")
            self.assertEqual(dtm.source_states(data, tmp), [("notes.md", "changed since the build")])
            self.assertEqual(dtm.source_states(data, os.path.join(tmp, "nope")), [("notes.md", "not found next to the map")])
            self.assertIn("// source notes.md: changed since the build\n---\n", dtm.base_outline(data, dtm.source_states(data, tmp)))


class MergeCliTest(unittest.TestCase):
    def run_script(self, name, *args):
        return subprocess.run([sys.executable, os.path.join(SCRIPTS, name), *args],
                              capture_output=True, text=True, encoding="utf-8")

    def test_dry_run_merge_backup_and_guard(self):
        with tempfile.TemporaryDirectory() as tmp:
            page = os.path.join(tmp, "plants.map.html")
            with open(os.path.join(tmp, "notes.md"), "w", encoding="utf-8") as f:
                f.write("# Plants\n")
            data = edit(build(), "light", notes="my note")
            dtm.write_text(page, dtm.render_page(data))
            outline = os.path.join(tmp, "plants.outline.txt")
            r = self.run_script("read.py", page, "--base", "-o", outline)
            self.assertEqual(r.returncode, 0, r.stderr)
            with open(outline, encoding="utf-8") as f:
                text = f.read()
            self.assertIn("// source notes.md: found, but the map has no hash to compare", text)
            with open(outline, "w", encoding="utf-8") as f:
                f.write(replace(text, "Absorbs light.", "Absorbs red light."))
            before = dtm.read_text(page)
            extracted = os.path.join(tmp, "notes.dtm-extract.txt")
            with open(extracted, "w", encoding="utf-8") as f:
                f.write("# Plants\n")

            r = self.run_script("merge.py", page, outline, "--dry-run")
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertTrue(r.stdout.startswith("Dry run, nothing was written."))
            self.assertEqual(dtm.read_text(page), before)
            self.assertTrue(os.path.exists(outline))
            self.assertTrue(os.path.exists(extracted))

            r = self.run_script("merge.py", page, outline)
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertIn("Refreshed plants.map.html from notes.md. The old map is in plants.map.html.bak.", r.stdout)
            self.assertIn("1 updated", r.stdout)
            self.assertFalse(os.path.exists(outline))
            self.assertFalse(os.path.exists(extracted))
            self.assertEqual(dtm.read_text(page + ".bak"), before)
            new = dtm.extract_data(dtm.read_text(page))
            self.assertEqual(node(new, "ps")["text"], "Absorbs red light.")
            self.assertEqual(node(new, "light")["notes"], "my note")
            self.assertEqual(len(new["meta"]["sources"][0]["sha256"]), 16)
            r = self.run_script("read.py", page, "--base")
            self.assertIn("// source notes.md: unchanged since the build", r.stdout)

            with open(outline, "w", encoding="utf-8") as f:
                f.write(replace(r.stdout, "    - Water {#water}", "    - Water"))
            r = self.run_script("merge.py", page, outline)
            self.assertEqual(r.returncode, 3)
            self.assertIn("--force", r.stderr)

            with open(outline, "w", encoding="utf-8") as f:
                f.write(replace(base_text(new), f"id: {new['meta']['id']}", "id: another-map"))
            r = self.run_script("merge.py", page, outline)
            self.assertEqual(r.returncode, 1)
            self.assertIn("is for the map 'another-map'", r.stderr)


if __name__ == "__main__":
    unittest.main()
