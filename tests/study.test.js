// Tests for study mode's cards and records (study.js) and the Anki export (export.js).
// Run from the repo root: node --test "tests/*.test.js"
const test = require('node:test');
const assert = require('node:assert');
const Study = require('../skills/doc-to-map/page/study.js');
const Export = require('../skills/doc-to-map/page/export.js');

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
