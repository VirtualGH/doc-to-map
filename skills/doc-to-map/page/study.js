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

  // One item's cards, in order: Claude's questions; its text (with its code, list and facts);
  // what's inside it, when it has children and no text. Each: { key, kind, front, back } where
  // back is { text, code, list, facts } or { kids }. `key` stays the same while the item does
  // (Anki's guid).
  function cards(t, n) {
    const out = [];
    (n.quiz || []).forEach(([q, a], i) => out.push({ key: 'q' + i, kind: 'quiz', front: q, back: { text: a } }));
    const kids = t.kids.get(n.id) || [];
    if (n.text || (n.list && n.list.length) || (n.facts && n.facts.length) || (n.code && n.code.length)) {
      out.push({ key: 't', kind: 'text', front: n.label,
        back: { text: n.text || '', code: n.code || [], list: n.list || [], facts: n.facts || [] } });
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

  // A session's order: what was "Not yet" last time, then "Partly", then what was never studied,
  // then the rest from the longest ago. Ties keep the outline order.
  function order(ids, study) {
    study = study || {};
    const rank = (id) => (!own(study, id) ? 2 : study[id].ok ? 3 : study[id].half ? 1 : 0);
    return ids.map((id, i) => ({ id, i, r: rank(id), last: own(study, id) ? study[id].last : '' }))
      .sort((a, b) => a.r - b.r || (a.r === 3 && a.last !== b.last ? (a.last < b.last ? -1 : 1) : 0) || a.i - b.i)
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

  // ---------------------------------------------------------------- a typed answer, checked

  // Words that carry little meaning on their own, in English and Italian (accents taken off): the
  // check leaves them out of an answer's key terms.
  const fold = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const SMALL = new Set(fold(
    'a an and are as at be been being but by can could did do does done for from had has have how if in into is it its ' +
    'may might more most much must no nor not of on or our so such than that the their them then there these they this ' +
    'those to too up very was we were what when where which while who whom whose why will with would you your also ' +
    'about after again all any because before between both each few other only own same some just over under out off ' +
    'once here its it\'s one two use used using make makes made get gets like via per ' +
    'il lo la le gli un uno una di da del dello della dei degli delle al allo alla ai agli alle dal dallo dalla dai ' +
    'dagli dalle nel nello nella nei negli nelle sul sullo sulla sui sugli sulle col coi con per tra fra che chi cui ' +
    'non come dove quando perché ma se anche però più meno molto molti molte poco tutto tutti tutte questo questa ' +
    'questi queste quello quella quelli quelle è ed od sono era erano essere stato stata ha hanno ho hai avere fa fanno ' +
    'può possono ogni suo sua suoi sue loro mio mia tuo tua nostro nostra si ci ne vi mi ti lui lei noi voi esso essa ' +
    'cosa quale quali qual cioè dunque quindi poi già ancora sempre mai'
  ).split(/\s+/));
  const KEY_TERMS = 12; // the most key terms a card's answer gives
  const TYPED_MAX = 1000, FRONT_MAX = 300, ANSWERS_MAX = 200; // ANSWER_* in dtm.py

  // The words of a text, without what formulas are made of ($\frac{a}{b}$ gives nothing).
  function words(s) {
    const text = String(s || '').replace(/\$\$[\s\S]*?\$\$/g, ' ')
      .replace(/\$[^$\n]*[\\^_{}][^$\n]*\$/g, ' ').replace(/\\[a-zA-Z]+/g, ' ');
    return text.match(/[\p{L}\p{N}]+/gu) || [];
  }
  // A typed word stands for a key term when it is the same word, or (for a term of 5 letters or
  // more, without digits) starts with the same 70% of its letters, 4 at least: "reaction" for
  // "reactions", "cloroplasto" for "cloroplasti".
  function alike(key, word) {
    if (key === word) return true;
    if (key.length < 5 || /\d/.test(key)) return false;
    const n = Math.max(4, Math.ceil(key.length * 0.7));
    return word.length >= n && word.slice(0, n) === key.slice(0, n);
  }

  // A card's key terms: the words of its answer (the text, the list, the facts' values; the names
  // inside for a "What's inside" card) that aren't small words, 1 or 2 letters (unless they have a
  // digit) or already in the question; the longest KEY_TERMS, in their order. [{word, key}]
  function keyTerms(card) {
    const b = card.back || {};
    const asked = words(card.front).map(fold);
    const seen = new Set(), all = [];
    [b.text].concat(b.list || [], (b.facts || []).map((f) => f[1]), b.kids || []).forEach((part) => words(part).forEach((w) => {
      const key = fold(w);
      if (seen.has(key) || SMALL.has(key) || (key.length < 3 && !/\d/.test(key)) || asked.some((q) => alike(key, q) || alike(q, key))) return;
      seen.add(key);
      all.push({ word: w, key, at: all.length });
    }));
    return all.slice().sort((p, q) => q.key.length - p.key.length || p.at - q.at).slice(0, KEY_TERMS)
      .sort((p, q) => p.at - q.at).map(({ word, key }) => ({ word, key }));
  }

  // The page's check of a typed answer against the card's answer: each key term, found or not,
  // and the result it suggests: 70% of them or more, Knew it; 35% or more, Partly; else Not yet.
  // No suggestion for a card whose answer has no key terms.
  function check(typed, card) {
    const said = words(typed).map(fold);
    const terms = keyTerms(card).map((t) => ({ term: t.word, found: said.some((w) => alike(t.key, w)) }));
    const found = terms.filter((t) => t.found).length, of = terms.length;
    const share = of ? found / of : 0;
    return { terms, found, of, suggest: !of ? null : share >= 0.7 ? 'knew' : share >= 0.35 ? 'partly' : 'not' };
  }

  // ---------------------------------------------------------------- recording

  const RESULTS = ['not', 'partly', 'knew'];
  const TONE = { knew: 'done', partly: 'partial', not: 'todo' };
  const resultOf = (r) => (r === true ? 'knew' : r === false ? 'not' : RESULTS.includes(r) ? r : null);
  const cut = (s, max) => (String(s).length > max ? String(s).slice(0, max - 1) + '…' : String(s));

  // -> new data with the answer recorded: study[id] = {seen, knew, partly, last, ok, half} (partly
  // and half only when there are any), and in the study preset the status too (Knew it: the status
  // of tone done; Partly: partial; Not yet: todo), as the user's edit. Other presets keep their
  // statuses: studying a project map doesn't mark tasks done. `result`: 'knew', 'partly' or 'not'
  // (true and false still mean Knew it and Not yet). With `typed` ({card, front, typed, check}),
  // the typed answer is kept in data.answers for Claude to grade (/doc-to-map study).
  function record(data, id, result, today, typed) {
    const r = resultOf(result);
    if (!r) throw new Error('A result is knew, partly or not.');
    let d;
    const want = data.preset && data.preset.id === 'study' ? statusOfTone(data.preset, TONE[r]) : null;
    const n = data.nodes.find((x) => x.id === id);
    if (!n) throw new EditRef.EditError('That item is no longer in the map.', 'gone');
    if (want && n.status !== want) d = EditRef.update(data, id, { status: want });
    else d = EditRef.copy(data);
    const was = d.study && own(d.study, id) ? d.study[id] : { seen: 0, knew: 0 };
    d.study = Object.assign({}, d.study || {});
    const rec = { seen: was.seen + 1, knew: was.knew + (r === 'knew' ? 1 : 0) };
    const partly = (was.partly || 0) + (r === 'partly' ? 1 : 0);
    if (partly) rec.partly = partly;
    Object.assign(rec, { last: today, ok: r === 'knew' });
    if (r === 'partly') rec.half = true;
    d.study[id] = rec;
    if (typed && String(typed.typed || '').trim()) d.answers = addAnswer(d.answers, id, r, today, typed);
    return d;
  }

  // The answers with one more, numbered t1, t2…; past ANSWERS_MAX the oldest graded go first, then
  // the oldest.
  function addAnswer(list, node, said, today, typed) {
    const out = (list || []).slice();
    const n = out.reduce((m, x) => Math.max(m, Number(String(x.id).slice(1)) || 0), 0) + 1;
    const a = { id: 't' + n, node, card: String(typed.card || ''), front: cut(typed.front || '', FRONT_MAX),
      typed: cut(String(typed.typed).trim(), TYPED_MAX), at: today, said };
    if (typed.check) a.check = [typed.check.found, typed.check.of];
    out.push(a);
    while (out.length > ANSWERS_MAX) {
      const i = out.findIndex((x) => x.grade);
      out.splice(i < 0 ? 0 : i, 1);
    }
    return out;
  }

  // An item's typed answers, oldest first; and the last one Claude graded for one of its cards.
  const answersOf = (data, id) => (data.answers || []).filter((a) => a.node === id);
  const lastGraded = (data, id, card) => answersOf(data, id).filter((a) => a.card === card && a.grade).pop() || null;
  // The answers waiting for Claude.
  const ungraded = (data) => (data.answers || []).filter((a) => !a.grade);

  return { index, path, cards, items, order, pick, record, statusOfTone, check, keyTerms, answersOf, lastGraded, ungraded,
    RESULTS, TYPED_MAX, FRONT_MAX, ANSWERS_MAX };
})();

if (typeof module === 'object' && module.exports) module.exports = Study;
