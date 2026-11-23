// Tests for the page edits (edit.js). Run from the repo root: node --test "tests/*.test.js"
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const Edit = require('../skills/doc-to-map/page/edit.js');

const PRESET = {
  id: 'generic', name: 'Generic',
  kinds: { topic: { label: 'Topic' }, task: { label: 'Task', badge: 'TASK' }, term: { label: 'Term' } },
  statuses: { todo: { label: 'To do', tone: 'todo' }, done: { label: 'Done', tone: 'done' } }
};

function map() {
  return {
    format: 'doc-to-map', version: 1,
    meta: { id: 'm1', title: 'Map', lang: 'en', sources: [{ id: 's1', name: 'a.md', type: 'md' }], built: '2026-11-23' },
    preset: PRESET,
    nodes: [
      { id: 'r', parent: null, label: 'Root' },
      { id: 'a', parent: 'r', label: 'A', side: 'right', color: 1 },
      { id: 'a1', parent: 'a', label: 'A1', text: 'From the source.' },
      { id: 'a2', parent: 'a', label: 'A2', kind: 'term' },
      { id: 'a2x', parent: 'a2', label: 'A2x' },
      { id: 'b', parent: 'r', label: 'B', side: 'left', color: 2 },
      { id: 'b1', parent: 'b', label: 'B1' }
    ],
    links: [{ id: 'l1', from: 'a2x', to: 'b1', type: 'relates' }],
    inbox: [{ node: 'a2x', ask: 'explain', at: '2026-11-23' }],
    study: { a2x: { seen: 1 } },
    view: { positions: { a2: [10, 5], b1: [3, 3] } }
  };
}

const ids = (d) => d.nodes.map((n) => n.id);
const node = (d, id) => d.nodes.find((n) => n.id === id);
const throwsEdit = (fn, re) => assert.throws(fn, (e) => e instanceof Edit.EditError && re.test(e.message));

test('addChild adds a user node at the end of the parent, in document order', () => {
  const before = map();
  const { data, id } = Edit.addChild(before, 'a', { label: '  New item ', notes: 'mine' });
  assert.strictEqual(id, 'u1');
  assert.deepStrictEqual(ids(data), ['r', 'a', 'a1', 'a2', 'a2x', 'u1', 'b', 'b1']);
  assert.deepStrictEqual(node(data, 'u1'), { id: 'u1', parent: 'a', label: 'New item', notes: 'mine', origin: 'user' });
  assert.deepStrictEqual(before, map(), 'the input is never changed');
});

test('addChild at an index, and new ids skip used and removed ones', () => {
  const d = map();
  d.removed = [{ id: 'u1', label: 'Old' }];
  d.nodes.push({ id: 'u2', parent: 'b', label: 'Mine', origin: 'user' });
  const res = Edit.addChild(d, 'a', { label: 'First' }, 0);
  assert.strictEqual(res.id, 'u3');
  assert.deepStrictEqual(ids(res.data).slice(0, 4), ['r', 'a', 'u3', 'a1']);
});

test('a new branch takes the lighter side and the first free colour', () => {
  const d = map();
  d.nodes.push({ id: 'b2', parent: 'b', label: 'B2' }, { id: 'b3', parent: 'b', label: 'B3' }, { id: 'b4', parent: 'b', label: 'B4' });
  const { data, id } = Edit.addChild(d, 'r', { label: 'C' });
  assert.strictEqual(node(data, id).side, 'right', 'B has more items, so the new branch goes right');
  assert.strictEqual(node(data, id).color, 3);
});

test('addSibling goes right after the node; the root has none', () => {
  const { data, id } = Edit.addSibling(map(), 'a1', { label: 'Between' });
  assert.deepStrictEqual(ids(data).slice(0, 5), ['r', 'a', 'a1', id, 'a2']);
  throwsEdit(() => Edit.addSibling(map(), 'r', { label: 'X' }), /root/);
});

test('labels are checked', () => {
  throwsEdit(() => Edit.addChild(map(), 'a', {}), /empty/);
  throwsEdit(() => Edit.update(map(), 'a1', { label: '   ' }), /empty/);
  throwsEdit(() => Edit.update(map(), 'a1', { label: 'Two\nlines' }), /one line/);
  throwsEdit(() => Edit.update(map(), 'a1', { label: 'a :: b' }), /::/);
  throwsEdit(() => Edit.update(map(), 'a1', { label: 'ends ::' }), /::/);
  throwsEdit(() => Edit.update(map(), 'a1', { label: 'x'.repeat(201) }), /200/);
  throwsEdit(() => Edit.update(map(), 'a1', { side: 'left' }), /can’t be edited/);
  throwsEdit(() => Edit.update(map(), 'nope', { label: 'X' }), /no longer/);
});

test('update cleans values and refuses unknown kinds and statuses', () => {
  const d = Edit.update(map(), 'a1', { text: ' line one  \r\n\r\nline two \n', tags: ' exam, Exam ,, hard', status: 'todo', kind: 'task' });
  const n = node(d, 'a1');
  assert.strictEqual(n.text, 'line one\n\nline two');
  assert.deepStrictEqual(n.tags, ['exam', 'hard']);
  throwsEdit(() => Edit.update(map(), 'a1', { kind: 'chapter' }), /kind/);
  throwsEdit(() => Edit.update(map(), 'a1', { status: 'maybe' }), /status/);
  throwsEdit(() => Edit.update(map(), 'a1', { tags: ['a,b'] }), /comma/);
  const cleared = Edit.update(d, 'a1', { kind: '', status: '', tags: '' });
  assert.ok(!('kind' in node(cleared, 'a1')) && !('status' in node(cleared, 'a1')) && !('tags' in node(cleared, 'a1')));
});

test('editing a source node records edited and orig; changing it back clears them', () => {
  let d = Edit.update(map(), 'a1', { label: 'New A1', status: 'done' });
  assert.deepStrictEqual(node(d, 'a1').edited, ['label', 'status']);
  assert.deepStrictEqual(node(d, 'a1').orig, { label: 'A1', status: null });
  d = Edit.update(d, 'a1', { label: 'Newer A1' });
  assert.deepStrictEqual(node(d, 'a1').orig, { label: 'A1', status: null }, 'orig keeps the first value');
  d = Edit.update(d, 'a1', { label: 'A1', status: '' });
  assert.ok(!('edited' in node(d, 'a1')) && !('orig' in node(d, 'a1')));
  const notes = Edit.update(map(), 'a1', { notes: 'my note' });
  assert.ok(!('edited' in node(notes, 'a1')), 'notes are the user’s own, never from the source');
  const user = Edit.addChild(map(), 'a', { label: 'Mine' });
  const changed = Edit.update(user.data, user.id, { label: 'Still mine' });
  assert.ok(!('edited' in node(changed, user.id)), 'user nodes are all the user’s');
});

test('an unchanged update gives equal data', () => {
  const d = map();
  assert.deepStrictEqual(Edit.update(d, 'a1', { label: 'A1', text: 'From the source.' }), d);
});

test('remove takes the subtree, its links, positions, inbox and study, and lists source nodes', () => {
  const d = map();
  d.nodes.push({ id: 'u1', parent: 'a2', label: 'Mine', origin: 'user' });
  const res = Edit.remove(d, 'a2');
  assert.strictEqual(res.count, 3);
  assert.strictEqual(res.next, 'a1');
  assert.deepStrictEqual(ids(res.data), ['r', 'a', 'a1', 'b', 'b1']);
  assert.deepStrictEqual(res.data.links, []);
  assert.deepStrictEqual(res.data.inbox, []);
  assert.deepStrictEqual(res.data.study, {});
  assert.deepStrictEqual(res.data.view.positions, { b1: [3, 3] });
  assert.deepStrictEqual(res.data.removed, [{ id: 'a2', label: 'A2' }, { id: 'a2x', label: 'A2x' }]);
  assert.strictEqual(Edit.remove(map(), 'a1').next, 'a2', 'the first child selects its next sibling');
  assert.strictEqual(Edit.remove(map(), 'b1').next, 'b', 'an only child selects its parent');
  throwsEdit(() => Edit.remove(map(), 'r'), /root/);
});

test('move reparents with its subtree, records the old parent and fixes branch fields', () => {
  const d = Edit.move(map(), 'a2', 'b');
  assert.deepStrictEqual(ids(d), ['r', 'a', 'a1', 'b', 'b1', 'a2', 'a2x']);
  const a2 = node(d, 'a2');
  assert.deepStrictEqual([a2.parent, a2.edited, a2.orig], ['b', ['parent'], { parent: 'a' }]);
  assert.ok(!('a2' in d.view.positions), 'its own offset is cleared');
  const back = Edit.move(d, 'a2', 'a');
  assert.ok(!('edited' in node(back, 'a2')), 'moving it back clears the mark');

  const up = Edit.move(map(), 'a2', 'r', 1);
  assert.deepStrictEqual(ids(up), ['r', 'a', 'a1', 'a2', 'a2x', 'b', 'b1']);
  assert.ok(node(up, 'a2').side && node(up, 'a2').color, 'a new branch gets a side and colour');
  const down = Edit.move(map(), 'b', 'a');
  assert.ok(!('side' in node(down, 'b')) && !('color' in node(down, 'b')));

  throwsEdit(() => Edit.move(map(), 'r', 'a'), /root/);
  throwsEdit(() => Edit.move(map(), 'a', 'a2x'), /inside itself/);
  throwsEdit(() => Edit.move(map(), 'a', 'a'), /inside itself/);
});

test('move reorders among siblings without marking it as moved', () => {
  const d = Edit.move(map(), 'a2', 'a', 0);
  assert.deepStrictEqual(ids(d), ['r', 'a', 'a2', 'a2x', 'a1', 'b', 'b1']);
  assert.ok(!('edited' in node(d, 'a2')));
  assert.deepStrictEqual(Edit.move(map(), 'a1', 'a', 0), map());
});

test('setSide, setPosition and resetPositions', () => {
  assert.strictEqual(node(Edit.setSide(map(), 'a', 'left'), 'a').side, 'left');
  throwsEdit(() => Edit.setSide(map(), 'a1', 'left'), /branches/);
  let d = Edit.setPosition(map(), 'a1', [4.4, -2.6]);
  assert.deepStrictEqual(d.view.positions.a1, [4, -3]);
  d = Edit.setPosition(d, 'a1', [0, 0]);
  assert.ok(!('a1' in d.view.positions));
  assert.ok(!('positions' in Edit.resetPositions(map()).view));
});

test('check refuses broken data', () => {
  const two = map(); two.nodes.push({ id: 'z', parent: null, label: 'Z' });
  throwsEdit(() => Edit.check(two), /one root/);
  const loop = map(); node(loop, 'a').parent = 'a2x';
  throwsEdit(() => Edit.check(loop), /loop/);
  const dup = map(); dup.nodes.push({ id: 'a1', parent: 'a', label: 'Again' });
  throwsEdit(() => Edit.check(dup), /share the id/);
  const link = map(); link.links.push({ id: 'l2', from: 'a1', to: 'gone' });
  throwsEdit(() => Edit.check(link), /link/);
});

test('history: undo, redo, merge, drop and the limit', () => {
  const h = new Edit.History('A', 'r', 3);
  h.push('B', 'u1', { before: 'a' });
  assert.deepStrictEqual(h.list[0], { text: 'A', sel: 'a' }, 'undo comes back to the selection before the step');
  h.push('B2', 'u1', { merge: true });
  assert.strictEqual(h.list.length, 2);
  assert.strictEqual(h.undo().text, 'A');
  assert.strictEqual(h.redo().text, 'B2');
  assert.strictEqual(h.redo(), null);
  h.push('C', 'x');
  h.push('D', 'x');
  assert.deepStrictEqual(h.list.map((s) => s.text), ['B2', 'C', 'D'], 'only the last 3 are kept');
  assert.strictEqual(h.drop().text, 'C');
  assert.strictEqual(h.canRedo(), false);
  h.undo();
  h.push('E', 'x');
  assert.deepStrictEqual(h.list.map((s) => s.text), ['B2', 'E'], 'a new step drops the redo steps');
});

test('changesText gives the same text as read.py --changes (shared fixture)', () => {
  const dir = path.join(__dirname, 'fixtures');
  const data = JSON.parse(fs.readFileSync(path.join(dir, 'changes.json'), 'utf8'));
  const want = fs.readFileSync(path.join(dir, 'changes.txt'), 'utf8').replace(/\r\n/g, '\n');
  assert.strictEqual(Edit.changesText(data, { file: 'notes.map.html' }), want);
  assert.match(Edit.changesText(data, { unsaved: true }), /\nMap id: fixture01\nNot saved yet/);
  assert.match(Edit.changesText(map()), /\n\nNo changes: the map is as Claude built it\.\n$/);
});

test('pageText puts the escaped data in the page, and diskState reads it back', () => {
  const d = map();
  d.meta.title = 'A <b> & "c"';
  d.nodes[0].text = '</script><script>alert(1)</script>';
  const parts = {
    lang: 'en', charset: '<meta charset="utf-8">', comment: ' licence ', metas: ['<meta name="generator" content="x">'],
    style: '<style id="dtm-style">body{}</style>', body: '<div class="app"></div>', script: '<script>/* code */</script>'
  };
  const page = Edit.pageText(parts, d);
  assert.ok(page.startsWith('<!doctype html>\n<html lang="en">\n<meta charset="utf-8">\n<!-- licence -->\n'));
  assert.ok(page.includes('<title>A &lt;b&gt; &amp; "c"</title>'));
  assert.strictEqual(page.toLowerCase().split('</script>').length - 1, 2, 'the data can’t close its script');
  assert.deepStrictEqual(Edit.readPage(page), d);
  const saved = JSON.stringify(d);
  assert.strictEqual(Edit.diskState(page, 'm1', saved, false), 'ok');
  assert.strictEqual(Edit.diskState(page, 'other', saved, false), 'other');
  assert.strictEqual(Edit.diskState(page, 'm1', JSON.stringify(map()), false), 'changed');
  assert.strictEqual(Edit.diskState('', 'm1', saved, false), 'ok');
  assert.strictEqual(Edit.diskState('<p>not a map</p>', 'm1', saved, true), 'ok', 'a newly picked file');
  assert.strictEqual(Edit.diskState('<p>not a map</p>', 'm1', saved, false), 'changed');
});

test('hash tells strings apart and is stable', () => {
  assert.strictEqual(Edit.hash('abc'), Edit.hash('abc'));
  assert.notStrictEqual(Edit.hash('abc'), Edit.hash('abd'));
});
