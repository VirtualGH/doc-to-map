/* doc-to-map study: the cards of a map's items, the order a session shows them in, and an answer
   recorded in the map. Pure functions, no DOM. Tested with node --test. */
const Study = (() => {
  'use strict';
  const EditRef = typeof Edit !== 'undefined' ? Edit : require('./edit.js');
  const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

  // The tree in document order.
  function index(data) {
    const byId = new Map(), kids = new Map();
    let root = null;
    data.nodes.forEach((n) => { byId.set(n.id, n); kids.set(n.id, []); });
    data.nodes.forEach((n) => {
      if (n.parent == null) { if (!root) root = n; } else if (kids.has(n.parent)) kids.get(n.parent).push(n);
    });
    return { root, byId, kids };
  }

  // The labels from the root down to the item's parent.
  function path(t, n) {
    const out = [];
    for (let p = n.parent == null ? null : t.byId.get(n.parent); p; p = p.parent == null ? null : t.byId.get(p.parent)) out.unshift(p.label);
    return out;
  }

  // One item's cards, in order: Claude's questions; its text (with its list and facts); what's
  // inside it, when it has children and no text. Each: { key, kind, front, back } where back is
  // { text, list, facts } or { kids }. `key` stays the same while the item does (Anki's guid).
  function cards(t, n) {
    const out = [];
    (n.quiz || []).forEach(([q, a], i) => out.push({ key: 'q' + i, kind: 'quiz', front: q, back: { text: a } }));
    const kids = t.kids.get(n.id) || [];
    if (n.text || (n.list && n.list.length) || (n.facts && n.facts.length)) {
      out.push({ key: 't', kind: 'text', front: n.label, back: { text: n.text || '', list: n.list || [], facts: n.facts || [] } });
    } else if (kids.length) {
      out.push({ key: 'k', kind: 'kids', front: n.label, back: { kids: kids.map((c) => c.label) } });
    }
    return out;
  }

  // The ids of the items to study under `scopeId` (the whole map when it's the root), in outline
  // order: the scope itself unless it's the root, then everything inside it that has a card.
  function items(data, scopeId) {
    const t = index(data);
    const start = (scopeId != null && t.byId.get(scopeId)) || t.root;
    const out = [];
    (function walk(n) {
      if (n !== t.root && cards(t, n).length) out.push(n.id);
      (t.kids.get(n.id) || []).forEach(walk);
    })(start);
    return out;
  }

  // A session's order: what was "Not yet" last time, then what was never studied, then the rest
  // from the longest ago. Ties keep the outline order.
  function order(ids, study) {
    study = study || {};
    const rank = (id) => (!own(study, id) ? 1 : study[id].ok ? 2 : 0);
    return ids.map((id, i) => ({ id, i, r: rank(id), last: own(study, id) ? study[id].last : '' }))
      .sort((a, b) => a.r - b.r || (a.r === 2 && a.last !== b.last ? (a.last < b.last ? -1 : 1) : 0) || a.i - b.i)
      .map((x) => x.id);
  }

  // The card a session shows for an item: its cards in turn, one per session.
  function pick(data, id) {
    const t = index(data), n = t.byId.get(id);
    const list = n ? cards(t, n) : [];
    if (!list.length) return null;
    const seen = data.study && own(data.study, id) ? data.study[id].seen : 0;
    return Object.assign({ path: path(t, n) }, list[seen % list.length]);
  }

  // The preset's status of a tone, if it has one.
  function statusOfTone(preset, tone) {
    const statuses = (preset && preset.statuses) || {};
    return Object.keys(statuses).find((k) => statuses[k].tone === tone) || null;
  }

  // -> new data with the answer recorded: study[id] = {seen, knew, last, ok}, and in the study
  // preset the status too (Knew it: the status of tone done; Not yet: of tone todo), as the user's
  // edit. Other presets keep their statuses: studying a project map doesn't mark tasks done.
  function record(data, id, knew, today) {
    let d;
    const want = data.preset && data.preset.id === 'study' ? statusOfTone(data.preset, knew ? 'done' : 'todo') : null;
    const n = data.nodes.find((x) => x.id === id);
    if (!n) throw new EditRef.EditError('That item is no longer in the map.', 'gone');
    if (want && n.status !== want) d = EditRef.update(data, id, { status: want });
    else d = EditRef.copy(data);
    const was = d.study && own(d.study, id) ? d.study[id] : { seen: 0, knew: 0 };
    d.study = Object.assign({}, d.study || {});
    d.study[id] = { seen: was.seen + 1, knew: was.knew + (knew ? 1 : 0), last: today, ok: !!knew };
    return d;
  }

  return { index, path, cards, items, order, pick, record, statusOfTone };
})();

if (typeof module === 'object' && module.exports) module.exports = Study;
