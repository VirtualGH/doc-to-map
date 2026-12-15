/* doc-to-map page edits. Every change to the map data is a pure function that returns new data,
   checked as a whole before it's used: a change that would break the map throws EditError and
   leaves the data alone. Also the undo history, the changes text for Claude and the saved page.
   No DOM here, so node --test can check it. */
const Edit = (() => {
  'use strict';
  const MAX_LABEL = 200;
  const TRACKED = ['label', 'text', 'kind', 'status', 'tags']; // user changes a refresh must keep
  const FIELDS = TRACKED.concat(['notes']);
  const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
  const BAD_LABEL = /(?:^|\s)::(?:\s|$)/;
  const LINK_TYPES = ['relates', 'depends-on', 'blocks', 'contradicts', 'example-of', 'supports']; // LINK_TYPES in dtm.py
  const UNDIRECTED = ['relates', 'contradicts']; // no arrow: B -> A is the same link as A -> B
  const MAX_LINK_LABEL = 80;
  const COLORS = 9; // the branch palette, --b1 to --b9 in style.css
  const ASK_MAX = 500, INBOX_ITEM_MAX = 20, INBOX_MAX = 200; // the requests to Claude (same in dtm.py)

  // Why an edit was refused, by code. The page shows these in English; i18n.js has the same
  // codes in other languages (EditError keeps the code and its arguments).
  const MESSAGES = {
    gone: () => 'That item is no longer in the map.',
    broken: (detail) => 'That change would break the map, so it wasn’t made: ' + detail,
    labelEmpty: () => 'A label can’t be empty.',
    labelLines: () => 'A label must be one line.',
    labelColons: () => 'A label can’t contain “ :: ”.',
    labelLong: (max) => 'Keep a label under ' + max + ' characters, and put the detail in the text.',
    unknownKind: (v) => '“' + v + '” isn’t a kind this map knows.',
    unknownStatus: (v) => '“' + v + '” isn’t a status this map knows.',
    unknownLinkType: (v) => '“' + v + '” isn’t a link type this map knows.',
    unknownLayout: (v) => '“' + v + '” isn’t a layout this map knows.',
    linkLabelLines: () => 'A link label must be one line.',
    linkLabelLong: (max) => 'Keep a link label under ' + max + ' characters.',
    linkGone: () => 'That link is no longer in the map.',
    tagComma: () => 'A tag can’t contain a comma.',
    notEditable: (field) => '“' + field + '” can’t be edited here.',
    rootNoSiblings: () => 'The root has no siblings. Add a child instead.',
    rootNoDelete: () => 'The root can’t be deleted.',
    insideIntoItself: () => 'What’s inside can’t move into the item being deleted.',
    noSourceValue: () => 'There’s no source value to go back to.',
    sourcePlaceGone: () => 'The place the source gives is no longer in the map.',
    onlyStale: () => 'Only items marked “Not in source” can be made yours.',
    rootNoMove: () => 'The root can’t move.',
    moveInsideItself: () => 'An item can’t move inside itself.',
    onlyBranchesSide: () => 'Only branches (the root’s children) have a side.',
    rootNoColour: () => 'The root has no colour of its own.',
    branchNeedsColour: () => 'A branch always has a colour. Pick another one.',
    colourRange: (max) => 'A colour is a number from 1 to ' + max + '.',
    onlyBranchesTurn: () => 'Only branches (the root’s children) turn around the root.',
    linkToItself: () => 'An item can’t link to itself.',
    linkExists: () => 'Those two items already have that link.',
    onlySuggestions: () => 'Only Claude’s suggestions can be accepted.',
    askEmpty: () => 'Write what you’d like Claude to do.',
    askLong: (max) => 'Keep a request under ' + max + ' characters.',
    askMany: (max) => 'That’s already ' + max + ' requests. Let Claude answer some first.',
    askGone: () => 'That request is no longer in the inbox.'
  };

  class EditError extends Error {
    constructor(message, code, args) {
      super(message);
      this.name = 'EditError';
      this.code = code || null;
      this.args = args || [];
    }
  }
  const fail = (code, ...args) => new EditError(MESSAGES[code](...args), code, args);

  const copy = (x) => JSON.parse(JSON.stringify(x));
  const same = (a, b) => JSON.stringify(a === undefined ? null : a) === JSON.stringify(b === undefined ? null : b);

  // id -> node, parent id -> children in order, and the root.
  function index(data) {
    const byId = new Map(), kids = new Map();
    data.nodes.forEach((n) => {
      byId.set(n.id, n);
      const p = n.parent == null ? null : n.parent;
      if (!kids.has(p)) kids.set(p, []);
      kids.get(p).push(n);
    });
    return { byId, kids, root: (kids.get(null) || [])[0] };
  }
  const kidsOf = (t, id) => t.kids.get(id) || [];

  function find(t, id) {
    const n = t.byId.get(id);
    if (!n) throw fail('gone');
    return n;
  }

  function subtree(t, n) {
    const out = [];
    const walk = (m) => { out.push(m); kidsOf(t, m.id).forEach(walk); };
    walk(n);
    return out;
  }

  // Writes the nodes back in document order: each node, then everything inside it.
  function flatten(data, t) {
    const out = t.root ? subtree(t, t.root) : [];
    if (out.length !== data.nodes.length) throw fail('broken', 'some items would be cut off from the root.');
    data.nodes = out;
  }

  function insertAt(list, n, at) {
    const i = at == null ? list.length : Math.max(0, Math.min(list.length, at));
    list.splice(i, 0, n);
  }

  function labelProblem(label) {
    if (typeof label !== 'string' || !label.trim()) return 'labelEmpty';
    if (/[\r\n]/.test(label)) return 'labelLines';
    if (BAD_LABEL.test(label)) return 'labelColons';
    return null;
  }

  // The same rules as validate_data in dtm.py, so a map the page saves always builds again.
  function check(data) {
    const preset = data.preset || {};
    const kinds = preset.kinds || {}, statuses = preset.statuses || {};
    const ids = new Set();
    let roots = 0;
    data.nodes.forEach((n) => {
      if (typeof n.id !== 'string' || !ID_RE.test(n.id)) throw fail('broken', 'an item has a bad id.');
      if (ids.has(n.id)) throw fail('broken', 'two items would share the id ' + n.id + '.');
      ids.add(n.id);
      const bad = labelProblem(n.label);
      if (bad) throw fail(bad);
      if (n.parent == null) roots++;
      if (n.kind !== undefined && !Object.prototype.hasOwnProperty.call(kinds, n.kind)) throw fail('unknownKind', n.kind);
      if (n.status !== undefined && !Object.prototype.hasOwnProperty.call(statuses, n.status)) throw fail('unknownStatus', n.status);
      if (n.color !== undefined && (n.parent == null || !Number.isInteger(n.color) || n.color < 1 || n.color > COLORS)) throw fail('broken', 'an item would have a bad colour.');
    });
    if (roots !== 1) throw fail('broken', 'a map needs exactly one root.');
    data.nodes.forEach((n) => {
      if (n.parent != null && !ids.has(n.parent)) throw fail('broken', 'an item would lose its parent.');
    });
    const t = index(data);
    if (subtree(t, t.root).length !== data.nodes.length) throw fail('broken', 'items would form a loop.');
    const linkIds = new Set();
    (data.links || []).forEach((l) => {
      if (typeof l.id !== 'string' || linkIds.has(l.id)) throw fail('broken', 'two links would share an id.');
      linkIds.add(l.id);
      if (!ids.has(l.from) || !ids.has(l.to)) throw fail('broken', 'a link would point nowhere.');
      if (l.from === l.to) throw fail('broken', 'a link would point back to its own item.');
      if (!LINK_TYPES.includes(typeOf(l))) throw fail('unknownLinkType', l.type);
    });
    (data.inbox || []).forEach((x) => {
      if (!ids.has(x.node)) throw fail('broken', 'a request to Claude would point nowhere.');
    });
    if (data.answered && !(data.answered.items || []).every((x) => ids.has(x))) throw fail('broken', 'an answer would point nowhere.');
    (data.answers || []).forEach((a) => {
      if (!ids.has(a.node)) throw fail('broken', 'a typed answer would point nowhere.');
    });
    return data;
  }

  // The typed answers on items that go, and what Claude graded among them (keep_answers in dtm.py).
  function dropTyped(d, ids) {
    if (!Array.isArray(d.answers)) return;
    d.answers = d.answers.filter((a) => !ids.has(a.node));
    if (!d.answers.length) delete d.answers;
    if (d.graded) {
      const kept = new Set((d.answers || []).map((a) => a.id));
      const left = (d.graded.ids || []).filter((x) => kept.has(x));
      if (left.length) d.graded = Object.assign({}, d.graded, { ids: left }); else delete d.graded;
    }
  }

  // ---------------------------------------------------------------- the inbox

  // A request to Claude on an item: Claude answers it later (/doc-to-map ask) with new items.
  function ask(data, id, text, today) {
    const d = copy(data);
    const n = find(index(d), id);
    const t = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
    if (!t) throw fail('askEmpty');
    if (t.length > ASK_MAX) throw fail('askLong', ASK_MAX);
    const inbox = Array.isArray(d.inbox) ? d.inbox : [];
    if (inbox.length >= INBOX_MAX || inbox.filter((x) => x.node === n.id).length >= INBOX_ITEM_MAX) {
      throw fail('askMany', inbox.length >= INBOX_MAX ? INBOX_MAX : INBOX_ITEM_MAX);
    }
    const used = new Set(inbox.map((x) => x.id));
    let k = 1;
    while (used.has('a' + k)) k++;
    d.inbox = inbox.concat([{ id: 'a' + k, node: n.id, ask: t, at: today }]);
    return check(d);
  }

  function unask(data, askId) {
    const d = copy(data);
    const inbox = Array.isArray(d.inbox) ? d.inbox : [];
    if (!inbox.some((x) => x.id === askId)) throw fail('askGone');
    d.inbox = inbox.filter((x) => x.id !== askId);
    return check(d);
  }

  // Drops ids from the answered record (deleted items), and the record when it's empty.
  function dropAnswered(d, ids) {
    if (!d.answered) return;
    const items = (d.answered.items || []).filter((x) => !ids.has(x));
    if (items.length) d.answered.items = items; else delete d.answered;
  }

  // ---------------------------------------------------------------- links

  const typeOf = (l) => l.type || 'relates';

  // Two links that say the same thing: the same ends and type, either way round for the types
  // without a direction.
  function sameLink(a, b) {
    if (typeOf(a) !== typeOf(b)) return false;
    if (a.from === b.from && a.to === b.to) return true;
    return UNDIRECTED.includes(typeOf(a)) && a.from === b.to && a.to === b.from;
  }

  function linkLabel(value) {
    if (value === null || value === undefined) return undefined;
    const s = String(value).trim();
    if (!s) return undefined;
    if (/[\r\n]/.test(s)) throw fail('linkLabelLines');
    if (s.length > MAX_LINK_LABEL) throw fail('linkLabelLong', MAX_LINK_LABEL);
    return s;
  }

  function linkType(value) {
    const s = value === null || value === undefined || value === '' ? 'relates' : String(value);
    if (!LINK_TYPES.includes(s)) throw fail('unknownLinkType', s);
    return s;
  }

  function findLink(d, id) {
    const l = (d.links || []).find((x) => x.id === id);
    if (!l) throw fail('linkGone');
    return l;
  }

  function newLinkId(d) {
    const used = new Set((d.links || []).map((l) => l.id));
    let k = 1;
    while (used.has('ul' + k)) k++;
    return 'ul' + k;
  }

  // Claude's link (or suggestion) that the user deleted or changed goes into removedLinks, so a
  // refresh doesn't bring it back. The user's own links just go.
  function forget(d, l) {
    if (l.origin === 'user') return;
    const r = { from: l.from, to: l.to, type: typeOf(l) };
    if (l.suggested) r.suggested = true;
    const list = (d.removedLinks || []).slice();
    if (!list.some((x) => sameLink(x, r))) list.push(r);
    d.removedLinks = list;
  }

  // The links of nodes that go, and their removedLinks entries (those nodes can't come back).
  function dropLinks(d, gone) {
    if (Array.isArray(d.links)) d.links = d.links.filter((l) => !gone.has(l.from) && !gone.has(l.to));
    if (Array.isArray(d.removedLinks)) {
      d.removedLinks = d.removedLinks.filter((r) => !gone.has(r.from) && !gone.has(r.to));
      if (!d.removedLinks.length) delete d.removedLinks;
    }
  }

  // A field value as typed -> the value stored (undefined = no value).
  function clean(field, value, preset) {
    if (value === null || value === undefined) return undefined;
    if (field === 'label') {
      const s = String(value).trim();
      const bad = labelProblem(s);
      if (bad) throw fail(bad);
      if (s.length > MAX_LABEL) throw fail('labelLong', MAX_LABEL);
      return s;
    }
    if (field === 'text' || field === 'notes') {
      const s = String(value).replace(/\r\n?/g, '\n').split('\n').map((l) => l.replace(/\s+$/, '')).join('\n').trim();
      return s || undefined;
    }
    if (field === 'kind' || field === 'status') {
      const s = String(value).trim();
      if (!s) return undefined;
      const table = (preset && preset[field === 'kind' ? 'kinds' : 'statuses']) || {};
      if (!Object.prototype.hasOwnProperty.call(table, s)) throw fail(field === 'kind' ? 'unknownKind' : 'unknownStatus', s);
      return s;
    }
    if (field === 'tags') {
      const list = Array.isArray(value) ? value : String(value).split(',');
      const out = [];
      list.forEach((tag) => {
        const s = String(tag).trim();
        if (s.includes(',')) throw fail('tagComma');
        if (s && !out.some((x) => x.toLowerCase() === s.toLowerCase())) out.push(s);
      });
      return out.length ? out : undefined;
    }
    throw fail('notEditable', field);
  }

  // On a source or Claude node, the first change to a field keeps its old value in orig and marks
  // the field edited, so a refresh keeps the change. Changing it back clears both.
  function track(n, field, before) {
    const orig = n.orig || {};
    let edited = n.edited || [];
    if (!(field in orig) && !edited.includes(field)) {
      orig[field] = before === undefined ? null : before;
      edited.push(field);
    } else if (field in orig && same(orig[field], n[field])) {
      delete orig[field];
      edited = edited.filter((k) => k !== field);
    }
    if (edited.length) n.edited = edited; else delete n.edited;
    if (Object.keys(orig).length) n.orig = orig; else delete n.orig;
  }

  // A reorder among the children of a source or Claude node marks the parent: edited gets
  // 'order' and orig.order the order before (only Claude's children count; the user's own items
  // keep their place anyway). Putting them back clears it.
  function trackOrder(p, before, after) {
    if (p.origin === 'user' || same(before, after)) return;
    const orig = p.orig || {};
    let edited = p.edited || [];
    if (!edited.includes('order')) {
      edited.push('order');
      orig.order = before;
    } else if (Array.isArray(orig.order) &&
        same(orig.order.filter((x) => after.includes(x)), after.filter((x) => orig.order.includes(x)))) {
      edited = edited.filter((k) => k !== 'order');
      delete orig.order;
    }
    if (edited.length) p.edited = edited; else delete p.edited;
    if (Object.keys(orig).length) p.orig = orig; else delete p.orig;
  }

  const claudeKids = (list) => list.filter((m) => m.origin !== 'user').map((m) => m.id);

  // Where the source put a node, and what it called it: the values before the user's edits.
  const baseOf = (n, field) => (n.edited && n.edited.includes(field) && n.orig && own(n.orig, field) ? n.orig[field] : n[field]);
  const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

  // A deleted source or Claude node, as a refresh needs it: so it doesn't come back, and so what's
  // new inside it goes where its children went (into). Stale nodes aren't listed: they're no
  // longer in the source anyway.
  function removedEntry(n, into) {
    const r = { id: n.id, label: baseOf(n, 'label') };
    const p = baseOf(n, 'parent');
    if (p != null) r.parent = p;
    if (into) r.into = into;
    return r;
  }

  function newId(data) {
    const used = new Set(data.nodes.map((n) => n.id).concat((data.removed || []).map((r) => r.id)));
    let k = 1;
    while (used.has('u' + k)) k++;
    return 'u' + k;
  }

  // A new branch goes on the side with fewer items and takes the first free colour (an item
  // that becomes a branch keeps a colour the user gave it).
  function makeBranch(t, node) {
    const load = { left: 0, right: 0 }, taken = new Set();
    kidsOf(t, t.root.id).forEach((b) => {
      if (b === node) return;
      load[b.side === 'left' ? 'left' : 'right'] += subtree(t, b).length;
      if (b.color) taken.add(b.color);
    });
    node.side = load.left < load.right ? 'left' : 'right';
    if (node.color) return;
    let c = 1;
    while (c <= 9 && taken.has(c)) c++;
    node.color = c <= 9 ? c : (kidsOf(t, t.root.id).length % 9) + 1;
  }

  function setFields(n, fields, preset) {
    Object.keys(fields).forEach((key) => {
      if (!FIELDS.includes(key)) throw fail('notEditable', key);
      const v = clean(key, fields[key], preset);
      if (v === undefined) delete n[key]; else n[key] = v;
    });
  }

  // The page's view: Two sides keeps its offsets in view.positions; All around keeps its own
  // offsets and the branch angles in view.around, so switching never mixes them.
  const LAYOUTS = ['sides', 'around', 'tree', 'org', 'timeline', 'fishbone']; // LAYOUTS in core.js and dtm.py
  const OWN_VIEW = LAYOUTS.slice(1); // layouts that keep their offsets in view[layout]
  const layoutIn = (d) => (d.view && LAYOUTS.includes(d.view.layout) ? d.view.layout : 'sides');
  const aroundOn = (d) => layoutIn(d) === 'around';

  function viewOf(d) {
    if (!d.view || typeof d.view !== 'object') d.view = {};
    return d.view;
  }

  // Drops empty parts of the view, so a map that's back to the default saves as it was.
  function tidyView(d) {
    const v = d.view;
    if (!v) return d;
    if (v.positions && !Object.keys(v.positions).length) delete v.positions;
    OWN_VIEW.forEach((mode) => {
      if (!v[mode]) return;
      ['positions', 'angles'].forEach((k) => { if (v[mode][k] && !Object.keys(v[mode][k]).length) delete v[mode][k]; });
      if (!Object.keys(v[mode]).length) delete v[mode];
    });
    return d;
  }

  // Offsets in every layout, and branch angles.
  function dropPositions(d, ids) {
    const v = d.view;
    if (!v) return;
    [v.positions, v.around && v.around.angles].concat(OWN_VIEW.map((mode) => v[mode] && v[mode].positions)).forEach((store) => {
      if (store) ids.forEach((id) => { delete store[id]; });
    });
    tidyView(d);
  }

  // ---------------------------------------------------------------- operations

  // -> { data, id } with the new node (origin user) as the parent's child at `at` (default: last).
  function addChild(data, parentId, fields, at) {
    const d = copy(data), t = index(d);
    const p = find(t, parentId);
    const node = { id: newId(d), parent: p.id, label: '' };
    setFields(node, Object.assign({ label: '' }, fields || {}), d.preset);
    node.origin = 'user';
    if (p === t.root) makeBranch(t, node);
    const list = kidsOf(t, p.id).slice();
    insertAt(list, node, at);
    t.kids.set(p.id, list);
    t.byId.set(node.id, node);
    d.nodes.push(node);
    flatten(d, t);
    return { data: check(d), id: node.id };
  }

  // -> { data, id } with the new node right after the given one.
  function addSibling(data, id, fields) {
    const t = index(data);
    const n = find(t, id);
    if (n.parent == null) throw fail('rootNoSiblings');
    return addChild(data, n.parent, fields, kidsOf(t, n.parent).indexOf(n) + 1);
  }

  function update(data, id, patch) {
    const d = copy(data), t = index(d);
    const n = find(t, id);
    Object.keys(patch).forEach((field) => {
      const value = clean(field, patch[field], d.preset);
      const before = n[field];
      if (same(before, value)) return;
      if (value === undefined) delete n[field]; else n[field] = value;
      if (n.origin !== 'user' && TRACKED.includes(field)) track(n, field, before);
    });
    return check(d);
  }

  // -> { data, next, count }: the node and everything inside it go, with their links, positions,
  // inbox entries and study data. Source and Claude nodes are listed in `removed`, so a refresh
  // doesn't bring them back. `next` is the node to select afterwards.
  function remove(data, id) {
    const d = copy(data), t = index(d);
    const n = find(t, id);
    if (n === t.root) throw fail('rootNoDelete');
    const gone = subtree(t, n), ids = new Set(gone.map((m) => m.id));
    const sibs = kidsOf(t, n.parent), i = sibs.indexOf(n);
    const next = (sibs[i - 1] || sibs[i + 1] || t.byId.get(n.parent)).id;
    d.nodes = d.nodes.filter((m) => !ids.has(m.id));
    dropLinks(d, ids);
    if (Array.isArray(d.inbox)) d.inbox = d.inbox.filter((x) => !ids.has(x.node));
    dropAnswered(d, ids);
    dropTyped(d, ids);
    if (d.study) ids.forEach((x) => { delete d.study[x]; });
    dropPositions(d, ids);
    if (d.view && Array.isArray(d.view.collapsed)) d.view.collapsed = d.view.collapsed.filter((x) => !ids.has(x));
    const dropped = gone.filter((m) => m.origin !== 'user' && !m.stale && !m.asked).map((m) => removedEntry(m));
    if (dropped.length) d.removed = (d.removed || []).concat(dropped);
    return { data: check(d), next, count: gone.length };
  }

  // -> { data, next, count }: deletes only the node. What's inside moves under intoId (default:
  // the node's parent, taking the node's place), tracked as moves. count = the children moved.
  function dissolve(data, id, intoId) {
    const d = copy(data), t = index(d);
    const n = find(t, id);
    if (n === t.root) throw fail('rootNoDelete');
    const into = find(t, intoId == null ? n.parent : intoId);
    if (subtree(t, n).includes(into)) throw fail('insideIntoItself');
    const parent = t.byId.get(n.parent);
    const inside = kidsOf(t, n.id).slice();
    const sibs = kidsOf(t, parent.id).slice(), at = sibs.indexOf(n);
    if (into === parent) {
      sibs.splice(at, 1, ...inside);
      t.kids.set(parent.id, sibs);
    } else {
      sibs.splice(at, 1);
      t.kids.set(parent.id, sibs);
      t.kids.set(into.id, kidsOf(t, into.id).concat(inside));
    }
    t.kids.delete(n.id);
    inside.forEach((c) => {
      c.parent = into.id;
      if (c.origin !== 'user') track(c, 'parent', n.id);
      if (into === t.root) makeBranch(t, c);
      else { delete c.side; delete c.color; }
    });
    d.nodes = d.nodes.filter((m) => m !== n);
    dropLinks(d, new Set([n.id]));
    if (Array.isArray(d.inbox)) d.inbox = d.inbox.filter((x) => x.node !== n.id);
    dropAnswered(d, new Set([n.id]));
    dropTyped(d, new Set([n.id]));
    if (d.study) delete d.study[n.id];
    dropPositions(d, inside.map((c) => c.id).concat([n.id]));
    if (d.view && Array.isArray(d.view.collapsed)) d.view.collapsed = d.view.collapsed.filter((x) => x !== n.id);
    if (n.origin !== 'user' && !n.stale && !n.asked) d.removed = (d.removed || []).concat([removedEntry(n, into.id)]);
    flatten(d, t);
    return { data: check(d), next: (inside[0] || into).id, count: inside.length };
  }

  // ---------------------------------------------------------------- after a refresh

  // Drops a refresh record that has nothing left to show.
  function pruneRefresh(d) {
    const r = d.refresh;
    if (!r) return d;
    ['conflicts', 'updated', 'moved'].forEach((k) => { if (r[k] && !Object.keys(r[k]).length) delete r[k]; });
    ['added', 'stale', 'undone', 'rehomed', 'removed'].forEach((k) => { if (Array.isArray(r[k]) && !r[k].length) delete r[k]; });
    if (!r.dropped) delete r.dropped;
    if (!Object.keys(r).some((k) => k !== 'at' && k !== 'since')) delete d.refresh;
    return d;
  }

  // "Mark all as seen".
  function clearRefresh(data) {
    const d = copy(data);
    delete d.refresh;
    delete d.answered;
    return d;
  }

  // Done with the message about Claude's grades (/doc-to-map study): the grades stay on the answers.
  function clearGraded(data) {
    const d = copy(data);
    delete d.graded;
    return d;
  }

  // A field the source changed under the user's edit: 'source' takes the source's value (which
  // clears the edit), 'mine' keeps the user's. Either way the conflict is settled.
  function resolveConflict(data, id, field, choice) {
    let d = copy(data);
    const n = find(index(d), id);
    if (choice === 'source') {
      const orig = n.orig || {};
      if (!own(orig, field)) throw fail('noSourceValue');
      if (field === 'parent') {
        if (!index(d).byId.has(orig.parent)) throw fail('sourcePlaceGone');
        d = move(d, id, orig.parent);
      } else {
        d = update(d, id, { [field]: orig[field] });
      }
    }
    const all = d.refresh && d.refresh.conflicts;
    if (all && all[id]) {
      delete all[id][field];
      if (!Object.keys(all[id]).length) delete all[id];
    }
    return pruneRefresh(d);
  }

  // A node kept although it left the source becomes the user's own item.
  function adopt(data, id) {
    const d = copy(data);
    const n = find(index(d), id);
    if (!n.stale) throw fail('onlyStale');
    n.origin = 'user';
    ['edited', 'orig', 'src', 'stale'].forEach((k) => { delete n[k]; });
    if (d.refresh && Array.isArray(d.refresh.stale)) d.refresh.stale = d.refresh.stale.filter((x) => x !== id);
    return check(pruneRefresh(d));
  }

  // Moves the node (with everything inside it) under parentId at `at` (default: last).
  function move(data, id, parentId, at) {
    const d = copy(data), t = index(d);
    const n = find(t, id), p = find(t, parentId);
    if (n === t.root) throw fail('rootNoMove');
    if (subtree(t, n).includes(p)) throw fail('moveInsideItself');
    const old = t.byId.get(n.parent);
    const before = claudeKids(kidsOf(t, old.id));
    const from = kidsOf(t, old.id).filter((m) => m !== n);
    t.kids.set(old.id, from);
    const to = p === old ? from : kidsOf(t, p.id).slice();
    insertAt(to, n, at);
    t.kids.set(p.id, to);
    if (p === old && n.origin !== 'user') trackOrder(old, before, claudeKids(to));
    if (p !== old) {
      n.parent = p.id;
      if (n.origin !== 'user') track(n, 'parent', old.id);
      if (p === t.root) makeBranch(t, n);
      else if (old === t.root) { delete n.side; delete n.color; }
      dropPositions(d, [n.id]);
    }
    flatten(d, t);
    return check(d);
  }

  // Puts a branch on the left or right of the root.
  function setSide(data, id, side) {
    const d = copy(data), t = index(d);
    const n = find(t, id);
    if (n.parent !== t.root.id) throw fail('onlyBranchesSide');
    n.side = side === 'left' ? 'left' : 'right';
    dropPositions(d, [n.id]);
    return check(d);
  }

  // A node's own colour (1 to 9, the branch palette); null gives it back its parent's. What's
  // inside it follows, unless it has a colour of its own. A branch always has one.
  function setColor(data, id, color) {
    const d = copy(data), t = index(d);
    const n = find(t, id);
    if (n === t.root) throw fail('rootNoColour');
    if (color === null || color === undefined || color === '') {
      if (n.parent === t.root.id) throw fail('branchNeedsColour');
      delete n.color;
    } else {
      const c = Number(color);
      if (!Number.isInteger(c) || c < 1 || c > COLORS) throw fail('colourRange', COLORS);
      n.color = c;
    }
    return check(d);
  }

  // -> { data, cleared }: the map uses another preset (its kinds and statuses, as the page embeds
  // it). Every kind or status the new preset lacks is dropped, in the node and in `orig`; a field
  // left equal to its original leaves `edited`. It's a change of words, not the user's edit of
  // each node: the next refresh lets Claude classify in the new preset. meta.presetWas keeps the
  // preset Claude built with, for Copy for Claude.
  function setPreset(data, preset) {
    if (!preset || typeof preset.id !== 'string' || !ID_RE.test(preset.id) ||
        typeof preset.kinds !== 'object' || typeof preset.statuses !== 'object') throw fail('broken', 'that preset is broken.');
    const d = copy(data);
    const from = (d.preset && d.preset.id) || 'generic';
    let cleared = 0;
    d.nodes.forEach((n) => {
      [['kind', preset.kinds], ['status', preset.statuses]].forEach(([field, table]) => {
        if (n[field] !== undefined && !own(table, n[field])) { delete n[field]; cleared++; }
        if (!n.orig || !own(n.orig, field)) return;
        if (n.orig[field] != null && !own(table, n.orig[field])) n.orig[field] = null;
        if (n.edited && n.edited.includes(field) && same(n.orig[field], n[field])) {
          delete n.orig[field];
          n.edited = n.edited.filter((k) => k !== field);
          if (!n.edited.length) delete n.edited;
          if (!Object.keys(n.orig).length) delete n.orig;
        }
      });
    });
    d.preset = copy(preset);
    d.meta = Object.assign({}, d.meta);
    if (d.meta.presetWas === undefined) { if (from !== preset.id) d.meta.presetWas = from; }
    else if (d.meta.presetWas === preset.id) delete d.meta.presetWas;
    return { data: check(d), cleared };
  }

  // A node's drag offset on the board, saved with the layout in use. [0, 0] clears it.
  function setPosition(data, id, xy) {
    const d = copy(data);
    find(index(d), id);
    const x = Math.round(Number(xy[0]) || 0), y = Math.round(Number(xy[1]) || 0);
    const v = viewOf(d), mode = layoutIn(d);
    let pos;
    if (mode !== 'sides') {
      v[mode] = Object.assign({}, v[mode]);
      pos = v[mode].positions = Object.assign({}, v[mode].positions);
    } else {
      pos = v.positions = Object.assign({}, v.positions);
    }
    if (x || y) pos[id] = [x, y]; else delete pos[id];
    return tidyView(d);
  }

  // Clears the offsets of the layout in use (and, in All around, the branch angles).
  function resetPositions(data) {
    const d = copy(data);
    if (!d.view) return d;
    const mode = layoutIn(d);
    if (mode === 'sides') delete d.view.positions; else delete d.view[mode];
    return d;
  }

  // One of LAYOUTS: 'sides' (the default, left and right of the root), 'around' (branches all
  // around it), 'tree' (all on the right), 'org' (top-down), 'timeline' or 'fishbone'.
  function setLayout(data, layout) {
    if (!LAYOUTS.includes(layout)) throw fail('unknownLayout', layout);
    const d = copy(data);
    const v = viewOf(d);
    if (layout === 'sides') delete v.layout; else v.layout = layout;
    if (!Object.keys(v).length) delete d.view;
    return d;
  }

  // All around: pins a branch at an angle (degrees clockwise from 12 o'clock), or with null lets
  // the layout choose again. Either way its own offset goes.
  function setAngle(data, id, angle) {
    const d = copy(data), t = index(d);
    const n = find(t, id);
    if (n.parent !== t.root.id) throw fail('onlyBranchesTurn');
    const v = viewOf(d);
    v.around = Object.assign({}, v.around);
    const angles = v.around.angles = Object.assign({}, v.around.angles);
    if (angle === null || angle === undefined) delete angles[id];
    else angles[id] = ((Math.round(Number(angle) || 0) % 360) + 360) % 360;
    if (v.around.positions) {
      v.around.positions = Object.assign({}, v.around.positions);
      delete v.around.positions[id];
    }
    tidyView(d);
    if (!Object.keys(v).length) delete d.view;
    return d;
  }

  // -> { data, id }: the user's own link from one item to another.
  function addLink(data, from, to, type, label) {
    const d = copy(data), t = index(d);
    find(t, from);
    find(t, to);
    if (from === to) throw fail('linkToItself');
    const link = { id: newLinkId(d), from, to, type: linkType(type) };
    const text = linkLabel(label);
    if (text) link.label = text;
    link.origin = 'user';
    d.links = (d.links || []).slice();
    if (d.links.some((l) => sameLink(l, link))) throw fail('linkExists');
    d.links.push(link);
    return { data: check(d), id: link.id };
  }

  // Changes a link's type or label, or turns it round (reverse: true). Claude's link becomes the
  // user's, and the original is kept out of later refreshes.
  function updateLink(data, id, patch) {
    const d = copy(data);
    const l = findLink(d, id);
    const next = Object.assign({}, l);
    if (own(patch, 'type')) next.type = linkType(patch.type);
    if (own(patch, 'label')) {
      const text = linkLabel(patch.label);
      if (text) next.label = text; else delete next.label;
    }
    if (patch.reverse) { next.from = l.to; next.to = l.from; }
    if (same(next, l)) return d;
    if (d.links.some((x) => x !== l && sameLink(x, next))) throw fail('linkExists');
    if (l.origin !== 'user') {
      forget(d, l);
      next.origin = 'user';
      delete next.suggested;
    }
    d.links = d.links.map((x) => (x === l ? next : x));
    return check(d);
  }

  function removeLink(data, id) {
    const d = copy(data);
    const l = findLink(d, id);
    d.links = d.links.filter((x) => x !== l);
    forget(d, l);
    return check(d);
  }

  // Claude's suggestion becomes the user's own link. (Rejecting it is removeLink.)
  function acceptLink(data, id) {
    const d = copy(data);
    const l = findLink(d, id);
    if (!l.suggested) throw fail('onlySuggestions');
    delete l.suggested;
    l.origin = 'user';
    return check(d);
  }

  // ---------------------------------------------------------------- history

  // Snapshots of the data as JSON text, each with the node selected there.
  class History {
    constructor(text, sel, limit) {
      this.limit = limit || 200;
      this.reset(text, sel);
    }
    reset(text, sel) {
      this.list = [{ text, sel }];
      this.at = 0;
    }
    now() { return this.list[this.at]; }
    canUndo() { return this.at > 0; }
    canRedo() { return this.at < this.list.length - 1; }
    // merge: replace the latest step instead of adding one (add + name = one step).
    // before: the selection to come back to when this step is undone.
    push(text, sel, opts) {
      opts = opts || {};
      this.list.length = this.at + 1;
      if (opts.merge && this.at > 0) {
        this.list[this.at] = { text, sel };
      } else {
        if (opts.before !== undefined) this.list[this.at].sel = opts.before;
        this.list.push({ text, sel });
        if (this.list.length > this.limit) this.list.shift();
      }
      this.at = this.list.length - 1;
    }
    undo() {
      if (!this.canUndo()) return null;
      this.at--;
      return this.list[this.at];
    }
    redo() {
      if (!this.canRedo()) return null;
      this.at++;
      return this.list[this.at];
    }
    // Undoes the latest step and forgets it (Esc while naming a new node).
    drop() {
      const s = this.undo();
      this.list.length = this.at + 1;
      return s;
    }
  }

  // ---------------------------------------------------------------- text for Claude

  // What the user changed, as short text. read.py --changes (changes_text in dtm.py) gives the
  // same text; tests/fixtures/changes.* checks both.
  function changesText(data, opts) {
    opts = opts || {};
    const q = (s) => JSON.stringify(s == null ? '' : String(s));
    const plain = (v) => {
      if (v == null || v === '') return 'none';
      if (Array.isArray(v)) return v.length ? v.join(', ') : 'none';
      return String(v);
    };
    const t = index(data);
    const ref = (n) => '#' + n.id + ' ' + q(n.label);
    const refId = (id) => (t.byId.has(id) ? ref(t.byId.get(id)) : '#' + id);
    const added = [], changed = [], moved = [], reordered = [], notes = [];
    subtree(t, t.root).forEach((n) => {
      if (n.origin === 'user') {
        let line = '- ' + ref(n) + ' under ' + refId(n.parent);
        if (n.kind) line += ' · kind: ' + n.kind;
        if (n.status) line += ' · status: ' + n.status;
        if (n.tags && n.tags.length) line += ' · tags: ' + n.tags.join(', ');
        added.push(line);
        if (n.text) added.push('  text: ' + q(n.text));
        if (n.notes) added.push('  notes: ' + q(n.notes));
        return;
      }
      const orig = n.orig || {}, edited = n.edited || [];
      const parts = [];
      edited.forEach((f) => {
        if (f === 'parent' || f === 'order') return;
        const was = Object.prototype.hasOwnProperty.call(orig, f);
        if (f === 'label') parts.push('label' + (was ? ' (was ' + q(orig.label) + ')' : ''));
        else if (f === 'text') parts.push('text: ' + q(n.text) + (was ? ' (was ' + q(orig.text) + ')' : ''));
        else parts.push(f + ': ' + plain(n[f]) + (was ? ' (was ' + plain(orig[f]) + ')' : ''));
      });
      if (parts.length) changed.push('- ' + ref(n) + ': ' + parts.join('; '));
      if (edited.includes('parent')) {
        moved.push('- ' + ref(n) + ': now under ' + refId(n.parent) +
          (orig.parent != null ? ' (was under ' + refId(orig.parent) + ')' : ''));
      }
      if (edited.includes('order')) reordered.push('- ' + ref(n) + ': changed the order of what\'s inside');
      if (n.notes) notes.push('- ' + ref(n) + ': ' + q(n.notes));
    });
    const removed = (data.removed || []).map((r) => '- #' + r.id + ' ' + q(r.label) +
      (r.into ? ' (what was inside is now under ' + refId(r.into) + ')' : ''));
    const linkLine = (l) => '- ' + refId(l.from) + ' -> ' + refId(l.to) + ' · ' + typeOf(l) + (l.label ? ' · ' + q(l.label) : '');
    const linksAdded = (data.links || []).filter((l) => l.origin === 'user').map(linkLine);
    const linksRemoved = (data.removedLinks || []).map((r) => linkLine(r) + (r.suggested ? ' (Claude\'s suggestion)' : ''));
    const asks = (data.inbox || []).map((x) => '- @' + x.id + ' on ' + refId(x.node) + ': ' + q(x.ask));
    const waiting = (data.answers || []).filter((a) => !a.grade);
    const onItems = new Set(waiting.map((a) => a.node)).size;
    const toGrade = waiting.length ? ['- ' + waiting.length + ' typed answer' + (waiting.length === 1 ? '' : 's') + ' on ' +
      onItems + ' item' + (onItems === 1 ? '' : 's')] : [];

    const meta = data.meta || {};
    const out = ['Changes in the doc-to-map map ' + q(meta.title)];
    if (opts.file) out.push('File: ' + opts.file);
    out.push('Map id: ' + (meta.id || ''));
    if (opts.unsaved) out.push('Not saved yet: these changes are only in the browser, not in the file.');
    const preset = [];
    if (meta.presetWas && (data.preset || {}).id !== meta.presetWas) {
      preset.push('- from ' + meta.presetWas + ' to ' + data.preset.id + ': kinds and statuses the new preset lacks were cleared');
    }
    const sections = [['Preset changed by the user', preset], ['Added by the user', added], ['Changed by the user', changed], ['Moved by the user', moved],
      ['Reordered by the user', reordered], ['Removed by the user', removed], ['Notes by the user', notes],
      ['Links added by the user', linksAdded], ['Links removed by the user', linksRemoved],
      ['Requests to Claude (answer them with /doc-to-map ask)', asks],
      ['Answers to grade (grade them with /doc-to-map study)', toGrade]];
    if (sections.some((s) => s[1].length)) {
      sections.forEach(([title, lines]) => { if (lines.length) out.push('', title + ':', ...lines); });
    } else {
      out.push('', 'No changes: the map is as Claude built it.');
    }
    return out.join('\n') + '\n';
  }

  // ---------------------------------------------------------------- the saved page

  const BLOCK_RE = /<script type="application\/json" id="dtm-data">([\s\S]*?)<\/script>/;

  // The data as JSON that is safe inside a <script> element (same as json_block in dtm.py).
  function blockJson(data) {
    return JSON.stringify(data, null, 1).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
  }

  function readPage(html) {
    const m = BLOCK_RE.exec(html);
    if (!m) return null;
    try { return JSON.parse(m[1]); } catch (e) { return null; }
  }

  const escText = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  // The whole page from its static parts (taken from the page at start) and the data.
  // Keep the order in step with page/template.html.
  function pageText(parts, data) {
    return '<!doctype html>\n<html lang="' + escText(parts.lang).replace(/"/g, '&quot;') + '">\n' +
      parts.charset + '\n' +
      (parts.comment ? '<!--' + parts.comment + '-->\n' : '') +
      parts.metas.map((m) => m + '\n').join('') +
      '<title>' + escText((data.meta && data.meta.title) || '') + '</title>\n' +
      parts.style + '\n\n' +
      parts.body + '\n\n' +
      (parts.presets ? parts.presets + '\n' : '') +
      '<script type="application/json" id="dtm-data">' + blockJson(data) + '<\/script>\n' +
      parts.script + '\n';
  }

  // Before overwriting a file: 'ok', 'other' (it holds a different map) or 'changed' (it isn't
  // what this page opened or last saved). savedText is JSON.stringify of that data.
  function diskState(html, mapId, savedText, picked) {
    if (!String(html).trim()) return 'ok';
    const d = readPage(html);
    if (!d) return picked ? 'ok' : 'changed';
    if (!d.meta || d.meta.id !== mapId) return 'other';
    return JSON.stringify(d) === savedText ? 'ok' : 'changed';
  }

  // A short hash of a string (cyrb53), to tell versions of the file apart.
  function hash(str) {
    let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
  }

  return {
    EditError, MESSAGES, History, TRACKED, FIELDS, MAX_LABEL, LINK_TYPES, UNDIRECTED, MAX_LINK_LABEL,
    copy, check, addChild, addSibling, update, remove, dissolve, move, setSide, setPosition, resetPositions,
    setLayout, setAngle, setColor, setPreset, COLORS, LAYOUTS, addLink, updateLink, removeLink, acceptLink, sameLink,
    clearRefresh, clearGraded, resolveConflict, adopt, changesText, blockJson, readPage, pageText, diskState, hash,
    ask, unask, ASK_MAX
  };
})();

if (typeof module === 'object' && module.exports) module.exports = Edit;
