// Tests for study mode's cards and records (study.js) and the Anki export (export.js).
// Run from the repo root: node --test "tests/*.test.js"
const test = require('node:test');
const assert = require('node:assert');
const Study = require('../plugins/doc-to-map/skills/doc-to-map/page/study.js');
const Export = require('../plugins/doc-to-map/skills/doc-to-map/page/export.js');

const STUDY = { id: 'study', name: 'Study', kinds: { topic: {}, term: { label: 'Term' } },
  statuses: { understood: { tone: 'done' }, unsure: { tone: 'partial' }, review: { tone: 'todo' } } };
const PROJECT = { id: 'project', name: 'Project', kinds: { topic: {} },
  statuses: { todo: { tone: 'todo' }, doing: { tone: 'partial' }, done: { tone: 'done' } } };

function map(preset, extra) {
  return Object.assign({
    format: 'doc-to-map', version: 1, meta: { id: 'm1', title: 'Cells & life' }, preset: preset || STUDY,
    nodes: [
      { id: 'r', parent: null, label: 'Cells', text: 'The root has a text but no card.' },
      { id: 'a', parent: 'r', label: 'Organelles', side: 'right', color: 1 },
      { id: 'a1', parent: 'a', label: 'Nucleus', text: 'Holds the DNA.', quiz: [['What does the nucleus hold?', 'The <DNA>.'], ['Is it in bacteria?', 'No.']] },
      { id: 'a2', parent: 'a', label: 'Ribosome', facts: [['Size', '20 nm']], list: ['makes proteins'], tags: ['exam day'] },
      { id: 'b', parent: 'r', label: 'Division', side: 'left', color: 2, text: 'Cells divide.\nTwice, in meiosis.' },
      { id: 'b1', parent: 'b', label: 'Mitosis' }
    ],
    links: []
  }, extra || {});
}

test('an item’s cards: Claude’s questions, then its text, else what’s inside it', () => {
  const d = map(), t = Study.index(d);
  const kinds = (id) => Study.cards(t, t.byId.get(id)).map((c) => c.key + ':' + c.kind);
  assert.deepStrictEqual(kinds('a1'), ['q0:quiz', 'q1:quiz', 't:text']);
  assert.deepStrictEqual(kinds('a'), ['k:kids'], 'no text: what’s inside it');
  assert.deepStrictEqual(Study.cards(t, t.byId.get('a')).at(0).back, { kids: ['Nucleus', 'Ribosome'] });
  assert.deepStrictEqual(kinds('a2'), ['t:text'], 'facts and a list are enough for a text card');
  assert.deepStrictEqual(kinds('b1'), [], 'a leaf with no text has no card');
  assert.deepStrictEqual(Study.path(t, t.byId.get('a1')), ['Cells', 'Organelles']);
  const code = [{ lang: 'rust', text: 'fn main() {}' }];
  const withCode = map(null, { nodes: d.nodes.map((n) => (n.id === 'b1' ? Object.assign({}, n, { code }) : n)) });
  const tc = Study.index(withCode);
  assert.deepStrictEqual(Study.cards(tc, tc.byId.get('b1')), [{ key: 't', kind: 'text', front: 'Mitosis',
    back: { text: '', code, list: [], facts: [] } }], 'code alone makes a text card');
});

test('the items to study, in outline order, for the map or a branch', () => {
  const d = map();
  assert.deepStrictEqual(Study.items(d, null), ['a', 'a1', 'a2', 'b'], 'not the root, not a leaf with nothing on it');
  assert.deepStrictEqual(Study.items(d, 'a'), ['a', 'a1', 'a2']);
  assert.deepStrictEqual(Study.items(d, 'b1'), []);
});

test('a session’s order: not yet, then never studied, then the oldest', () => {
  const study = {
    a: { seen: 1, knew: 1, last: '2026-12-05', ok: true },
    a1: { seen: 2, knew: 1, last: '2026-12-08', ok: false },
    b: { seen: 1, knew: 1, last: '2026-12-01', ok: true }
  };
  assert.deepStrictEqual(Study.order(['a', 'a1', 'a2', 'b'], study), ['a1', 'a2', 'b', 'a']);
  assert.deepStrictEqual(Study.order(['b', 'a'], {}), ['b', 'a'], 'ties keep the order given');
});

test('a recorded answer: the study data, and the status in the study preset only', () => {
  let d = Study.record(map(), 'a1', true, '2026-12-09');
  assert.deepStrictEqual(d.study.a1, { seen: 1, knew: 1, last: '2026-12-09', ok: true });
  const n = d.nodes.find((x) => x.id === 'a1');
  assert.strictEqual(n.status, 'understood');
  assert.deepStrictEqual(n.edited, ['status'], 'the user’s edit, so a refresh keeps it');
  d = Study.record(d, 'a1', false, '2026-12-10');
  assert.deepStrictEqual(d.study.a1, { seen: 2, knew: 1, last: '2026-12-10', ok: false });
  assert.strictEqual(d.nodes.find((x) => x.id === 'a1').status, 'review');
  const given = map();
  Study.record(given, 'a1', true, '2026-12-09');
  assert.ok(given.study === undefined && given.nodes[2].status === undefined, 'the data given is left alone');

  const p = Study.record(map(PROJECT), 'a1', true, '2026-12-09');
  assert.strictEqual(p.nodes.find((x) => x.id === 'a1').status, undefined, 'studying doesn’t mark a project’s tasks done');
  assert.strictEqual(p.study.a1.ok, true);
  assert.throws(() => Study.record(map(), 'gone', true, '2026-12-09'), /no longer in the map/);
});

test('each session shows an item’s next card', () => {
  let d = map();
  const fronts = [];
  for (let i = 0; i < 4; i++) {
    fronts.push(Study.pick(d, 'a1').front);
    d = Study.record(d, 'a1', true, '2026-12-09');
  }
  assert.deepStrictEqual(fronts, ['What does the nucleus hold?', 'Is it in bacteria?', 'Nucleus', 'What does the nucleus hold?']);
  assert.deepStrictEqual(Study.pick(d, 'a1').path, ['Cells', 'Organelles']);
  assert.strictEqual(Study.pick(d, 'b1'), null);
});

test('Anki: headers, every card, HTML escaped, tags and steady guids', () => {
  const text = Export.anki(map(), { words: { whatsInside: (l) => 'Inside ' + l + '?' } });
  const lines = text.trimEnd().split('\n');
  assert.deepStrictEqual(lines.slice(0, 6), ['#separator:tab', '#html:true', '#notetype:Basic', '#deck:Cells & life', '#tags column:3', '#guid column:4']);
  const rows = lines.slice(6).map((l) => l.split('\t'));
  assert.ok(rows.every((r) => r.length === 4), 'four fields each, no stray tabs');
  assert.deepStrictEqual(rows.map((r) => r[3]), ['dtm-m1-a-k', 'dtm-m1-a1-q0', 'dtm-m1-a1-q1', 'dtm-m1-a1-t', 'dtm-m1-a2-t', 'dtm-m1-b-t']);
  assert.deepStrictEqual(rows[0].slice(0, 2), ['<small>Cells</small><br>Inside Organelles?', '<ul><li>Nucleus</li><li>Ribosome</li></ul>']);
  assert.deepStrictEqual(rows[1].slice(0, 2), ['<small>Cells › Organelles</small><br>What does the nucleus hold?', 'The &lt;DNA&gt;.']);
  assert.strictEqual(rows[4][1], '<b>Size:</b> 20 nm<br><ul><li>makes proteins</li></ul>');
  assert.strictEqual(rows[4][2], 'Cells_&_life Organelles exam_day');
  assert.strictEqual(rows[5][1], 'Cells divide.<br><br>Twice, in meiosis.');
  assert.strictEqual(Export.anki(map()).split('\n')[6].split('\t')[0], '<small>Cells</small><br>What’s inside “Organelles”?', 'English by default');
});

test('Markdown lists Claude’s questions, in the map’s words', () => {
  const md = Export.markdown(map(), { words: { question: 'D', answer: 'R' } });
  assert.match(md, /\*\*D:\*\* What does the nucleus hold\? \*\*R:\*\* The <DNA>\./);
});

// Typed answers (Study with typed answers design).
const card = (front, back) => ({ front, back });

test('key terms: the answer’s words, without small words, the question’s words or formulas', () => {
  const c = card('What happens in the light reactions?', { text: 'Water is split by light energy; oxygen is released.', list: ['ATP and NADPH are made'] });
  assert.deepStrictEqual(Study.keyTerms(c).map((t) => t.word), ['Water', 'split', 'energy', 'oxygen', 'released', 'ATP', 'NADPH']);
  assert.deepStrictEqual(Study.keyTerms(card('Formula', { text: 'Area is $\\pi r^2$, about 3 times the square' })).map((t) => t.word), ['Area', '3', 'times', 'square']);
  assert.deepStrictEqual(Study.keyTerms(card('Ribosome', { facts: [['Size', '20 nm']], list: ['makes proteins'] })).map((t) => t.word), ['proteins', '20'],
    'the list, then the facts’ values; 1–2 letters only with a digit');
  assert.deepStrictEqual(Study.keyTerms(card('Che cosa fa la clorofilla?', { text: 'La clorofilla assorbe la luce rossa e blu, non quella verde.' })).map((t) => t.word),
    ['assorbe', 'luce', 'rossa', 'blu', 'verde'], 'Italian small words too');
  const long = card('Q', { text: 'alpha beta gamma delta epsilon zeta theta iota kappa lambda omicron sigma upsilon omega' });
  const terms = Study.keyTerms(long).map((t) => t.word);
  assert.strictEqual(terms.length, 12, 'the longest twelve');
  assert.ok(!terms.includes('zeta') && !terms.includes('iota') && terms.indexOf('epsilon') < terms.indexOf('omicron'), 'kept in their order: ' + terms);
  assert.deepStrictEqual(Study.keyTerms(card('What’s inside?', { kids: ['Nucleus', 'Ribosome'] })).map((t) => t.word), ['Nucleus', 'Ribosome']);
});

test('the check: terms found by their start, case and accents ignored, and the result it suggests', () => {
  const c = card('What happens in the light reactions?', { text: 'Water is split by light energy; oxygen is released and ATP is made in the thylakoids.' });
  let r = Study.check('WATER gets split, releasing oxygen; the thylakoid makes ATP', c);
  assert.deepStrictEqual(r.terms.filter((t) => !t.found).map((t) => t.term), ['energy']);
  assert.strictEqual(r.suggest, 'knew', r.found + '/' + r.of);
  r = Study.check('water, oxygen and ATP', c);
  assert.strictEqual(r.suggest, 'partly', r.found + '/' + r.of);
  r = Study.check('sugar', c);
  assert.deepStrictEqual([r.found, r.suggest], [0, 'not']);
  assert.strictEqual(Study.check('anything', card('Q', { text: 'It is.' })).suggest, null, 'no key terms, no suggestion');
  const it = card('Cosa fa la clorofilla?', { text: 'Assorbe la luce rossa; la città è verde.' });
  assert.strictEqual(Study.check('assorbire luce rossa citta verde', it).found, 5, 'accents ignored (citta), and assorbire for assorbe');
});

test('three results: Partly is counted, comes back after Not yet, and sets the study preset’s partial status', () => {
  let d = Study.record(map(), 'a1', 'partly', '2026-12-12');
  assert.deepStrictEqual(d.study.a1, { seen: 1, knew: 0, partly: 1, last: '2026-12-12', ok: false, half: true });
  assert.strictEqual(d.nodes.find((x) => x.id === 'a1').status, 'unsure');
  d = Study.record(d, 'a1', 'knew', '2026-12-13');
  assert.deepStrictEqual(d.study.a1, { seen: 2, knew: 1, partly: 1, last: '2026-12-13', ok: true });
  d = Study.record(d, 'a2', 'not', '2026-12-13');
  assert.deepStrictEqual(d.study.a2, { seen: 1, knew: 0, last: '2026-12-13', ok: false });
  assert.throws(() => Study.record(map(), 'a1', 'maybe', '2026-12-12'), /knew, partly or not/);
  const study = {
    a: { seen: 1, knew: 1, last: '2026-12-05', ok: true },
    a1: { seen: 1, knew: 0, partly: 1, last: '2026-12-08', ok: false, half: true },
    a2: { seen: 1, knew: 0, last: '2026-12-08', ok: false }
  };
  assert.deepStrictEqual(Study.order(['a', 'a1', 'a2', 'b'], study), ['a2', 'a1', 'b', 'a'], 'not yet, partly, never, knew');
});

test('a typed answer is kept for Claude: numbered, cut to size, the oldest graded going first past the limit', () => {
  let d = Study.record(map(), 'a1', 'partly', '2026-12-12', { card: 'q0', front: 'What does the nucleus hold?', typed: '  the DNA  ', check: { found: 1, of: 2 } });
  assert.deepStrictEqual(d.answers, [{ id: 't1', node: 'a1', card: 'q0', front: 'What does the nucleus hold?', typed: 'the DNA', at: '2026-12-12', said: 'partly', check: [1, 2] }]);
  d = Study.record(d, 'a2', 'knew', '2026-12-12', { card: 't', front: 'Ribosome', typed: 'x'.repeat(2000) });
  assert.strictEqual(d.answers[1].id, 't2');
  assert.strictEqual(d.answers[1].typed.length, Study.TYPED_MAX);
  assert.ok(!('check' in d.answers[1]));
  assert.strictEqual(Study.record(d, 'a2', 'knew', '2026-12-12', { card: 't', front: 'Ribosome', typed: '   ' }).answers.length, 2, 'nothing typed, nothing kept');
  d.answers[0].grade = { verdict: 'not', note: 'It holds the DNA, not proteins.', at: '2026-12-13' };
  assert.deepStrictEqual(Study.lastGraded(d, 'a1', 'q0').grade.verdict, 'not');
  assert.strictEqual(Study.lastGraded(d, 'a2', 't'), null);
  assert.deepStrictEqual(Study.ungraded(d).map((a) => a.id), ['t2']);
  const full = Object.assign(map(), { answers: Array.from({ length: Study.ANSWERS_MAX }, (_, i) =>
    Object.assign({ id: 't' + (i + 1), node: 'a1', card: 't', front: 'F', typed: 'x', at: '2026-12-01', said: 'not' }, i === 5 ? { grade: { verdict: 'not', note: 'n', at: '2026-12-02' } } : {})) });
  const more = Study.record(full, 'a1', 'not', '2026-12-12', { card: 't', front: 'F', typed: 'y' });
  assert.strictEqual(more.answers.length, Study.ANSWERS_MAX);
  assert.ok(!more.answers.some((a) => a.id === 't6') && more.answers.at(-1).id === 't201', 'the graded one went first');
});
