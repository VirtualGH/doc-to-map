// Tests for the page edits (edit.js). Run from the repo root: node --test "tests/*.test.js"
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const Edit = require('../plugins/doc-to-map/skills/doc-to-map/page/edit.js');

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
    inbox: [{ id: 'a1', node: 'a2x', ask: 'explain', at: '2026-11-23' }],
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
  assert.deepStrictEqual(res.data.removed, [{ id: 'a2', label: 'A2', parent: 'a' }, { id: 'a2x', label: 'A2x', parent: 'a2' }]);
  const renamed = Edit.update(Edit.move(map(), 'a2', 'b'), 'a2', { label: 'Mine now' });
  assert.deepStrictEqual(Edit.remove(renamed, 'a2').data.removed[0], { id: 'a2', label: 'A2', parent: 'a' },
    'a refresh needs where the source put it and what it called it');
  const stale = map(); node(stale, 'b1').stale = true;
  assert.ok(!('removed' in Edit.remove(stale, 'b1').data), 'a node no longer in the source isn’t listed');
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

test('a reorder marks the parent; putting it back clears the mark', () => {
  const d = Edit.move(map(), 'a2', 'a', 0);
  assert.deepStrictEqual([node(d, 'a').edited, node(d, 'a').orig], [['order'], { order: ['a1', 'a2'] }]);
  const back = Edit.move(d, 'a1', 'a', 0);
  assert.ok(!('edited' in node(back, 'a')) && !('orig' in node(back, 'a')));
  const mine = Edit.addChild(map(), 'a', { label: 'Mine' }, 0);
  const moved = Edit.move(mine.data, mine.id, 'a');
  assert.ok(!('edited' in node(moved, 'a')), 'moving the user’s own item among Claude’s isn’t a reorder');
  assert.match(Edit.changesText(d), /Reordered by the user:\n- #a "A": changed the order of what's inside\n/);
});

test('dissolve deletes only the node; its parent takes over what was inside', () => {
  const d = map();
  d.nodes.push({ id: 'a2y', parent: 'a2', label: 'A2y', origin: 'user' });
  const res = Edit.dissolve(d, 'a2');
  assert.deepStrictEqual(ids(res.data), ['r', 'a', 'a1', 'a2x', 'a2y', 'b', 'b1']);
  assert.deepStrictEqual([node(res.data, 'a2x').edited, node(res.data, 'a2x').orig], [['parent'], { parent: 'a2' }]);
  assert.ok(!('edited' in node(res.data, 'a2y')), 'the user’s own item just moves');
  assert.deepStrictEqual(res.data.removed, [{ id: 'a2', label: 'A2', parent: 'a', into: 'a' }]);
  assert.deepStrictEqual(res.data.links, [{ id: 'l1', from: 'a2x', to: 'b1', type: 'relates' }], 'the children keep their links');
  assert.deepStrictEqual(res.data.view.positions, { b1: [3, 3] });
  assert.deepStrictEqual([res.next, res.count], ['a2x', 2]);
  assert.match(Edit.changesText(res.data), /- #a2 "A2" \(what was inside is now under #a "A"\)/);
});

test('dissolve into another node, onto the root, and never into itself', () => {
  const other = Edit.dissolve(map(), 'a2', 'b');
  assert.deepStrictEqual(ids(other.data), ['r', 'a', 'a1', 'b', 'b1', 'a2x']);
  assert.strictEqual(other.data.removed[0].into, 'b');
  const top = Edit.dissolve(map(), 'b');
  const b1 = node(top.data, 'b1');
  assert.strictEqual(b1.parent, 'r');
  assert.ok(b1.side && b1.color, 'a child that becomes a branch gets a side and a colour');
  throwsEdit(() => Edit.dissolve(map(), 'a', 'a2x'), /can’t move into/);
  throwsEdit(() => Edit.dissolve(map(), 'a', 'a'), /can’t move into/);
  throwsEdit(() => Edit.dissolve(map(), 'r'), /root/);
  const leaf = Edit.dissolve(map(), 'a1');
  assert.deepStrictEqual([leaf.count, leaf.next], [0, 'a'], 'a node with nothing inside just goes');
});

function refreshed() {
  const d = Edit.update(map(), 'a1', { label: 'My A1' });
  node(d, 'a1').orig = { label: 'A1 from the new source' };
  d.nodes.push({ id: 's9', parent: 'b', label: 'Old part', stale: true, notes: 'mine', edited: ['label'], orig: { label: 'Old' }, src: { s: 's1' } });
  d.refresh = { at: '2026-11-30', since: '2026-11-23', added: ['b1'], conflicts: { a1: { label: 'A1' } }, stale: ['s9'] };
  return d;
}

test('resolveConflict: the source’s value clears the edit, mine keeps it; both settle it', () => {
  const src = Edit.resolveConflict(refreshed(), 'a1', 'label', 'source');
  assert.strictEqual(node(src, 'a1').label, 'A1 from the new source');
  assert.ok(!('edited' in node(src, 'a1')) && !('orig' in node(src, 'a1')));
  assert.ok(!('conflicts' in src.refresh));
  const mine = Edit.resolveConflict(refreshed(), 'a1', 'label', 'mine');
  assert.strictEqual(node(mine, 'a1').label, 'My A1');
  assert.ok(!('conflicts' in mine.refresh));
  assert.deepStrictEqual(mine.refresh.added, ['b1'], 'the rest of the record stays');

  const moved = Edit.move(map(), 'a2', 'b');
  node(moved, 'a2').orig.parent = 'a1';
  moved.refresh = { at: '2026-11-30', conflicts: { a2: { parent: 'a' } } };
  const back = Edit.resolveConflict(moved, 'a2', 'parent', 'source');
  assert.strictEqual(node(back, 'a2').parent, 'a1');
  assert.ok(!('refresh' in back), 'an empty record goes');
});

test('adopt makes a stale node the user’s own; clearRefresh drops the record', () => {
  const d = Edit.adopt(refreshed(), 's9');
  assert.deepStrictEqual(node(d, 's9'), { id: 's9', parent: 'b', label: 'Old part', notes: 'mine', origin: 'user' });
  assert.ok(!('stale' in d.refresh));
  throwsEdit(() => Edit.adopt(map(), 'a1'), /Not in source/);
  assert.ok(!('refresh' in Edit.clearRefresh(refreshed())));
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

test('setLayout switches between Two sides and All around, and back to the default', () => {
  const d = Edit.setLayout(map(), 'around');
  assert.strictEqual(d.view.layout, 'around');
  assert.deepStrictEqual(d.view.positions, map().view.positions, 'Two sides offsets stay');
  assert.ok(!('layout' in Edit.setLayout(d, 'sides').view));
  throwsEdit(() => Edit.setLayout(map(), 'spiral'), /layout/);
});

test('setAngle pins a branch, keeps it in 0..359, clears its offset; null unpins', () => {
  let d = Edit.setLayout(map(), 'around');
  d = Edit.setPosition(d, 'a', [30, 40]);
  d = Edit.setPosition(d, 'a1', [5, 5]);
  assert.deepStrictEqual(d.view.around.positions, { a: [30, 40], a1: [5, 5] });
  assert.deepStrictEqual(d.view.positions, map().view.positions, 'All around offsets go in their own place');
  d = Edit.setAngle(d, 'a', -15);
  assert.deepStrictEqual(d.view.around.angles, { a: 345 });
  assert.deepStrictEqual(d.view.around.positions, { a1: [5, 5] }, 'the branch loses its offset, its items keep theirs');
  assert.strictEqual(Edit.setAngle(d, 'b', 372.4).view.around.angles.b, 12);
  d = Edit.setAngle(d, 'a', null);
  assert.ok(!('angles' in d.view.around));
  throwsEdit(() => Edit.setAngle(d, 'a1', 90), /branches/);
});

test('setColor gives a node its own colour; null gives back its parent’s; the root has none', () => {
  const Core = require('../plugins/doc-to-map/skills/doc-to-map/page/core.js');
  let d = Edit.setColor(map(), 'a2', 5);
  assert.strictEqual(node(d, 'a2').color, 5);
  assert.strictEqual(node(d, 'a2').edited, undefined, 'a colour isn’t a tracked edit: a refresh keeps it anyway');
  const t = Core.buildTree(d);
  assert.deepStrictEqual(['a', 'a1', 'a2', 'a2x'].map((id) => t.byId.get(id).color), [1, 1, 5, 5], 'what’s inside takes it');
  d = Edit.setColor(d, 'a', 3);
  assert.deepStrictEqual(['a', 'a1', 'a2', 'a2x'].map((id) => Core.buildTree(d).byId.get(id).color), [3, 3, 5, 5]);
  d = Edit.setColor(d, 'a2', null);
  assert.ok(!('color' in node(d, 'a2')));
  assert.strictEqual(Core.buildTree(d).byId.get('a2x').color, 3);
  throwsEdit(() => Edit.setColor(d, 'r', 2), /root/);
  throwsEdit(() => Edit.setColor(d, 'a', null), /branch always has a colour/);
  throwsEdit(() => Edit.setColor(d, 'a1', 10), /1 to 9/);
  throwsEdit(() => Edit.check(Object.assign(map(), { nodes: map().nodes.map((n) => (n.id === 'r' ? Object.assign({}, n, { color: 1 }) : n)) })), /bad colour/);
});

test('an item that becomes a branch keeps its own colour; a branch that becomes an item loses its', () => {
  let d = Edit.setColor(map(), 'a2', 7);
  d = Edit.move(d, 'a2', 'r');
  assert.strictEqual(node(d, 'a2').color, 7);
  d = Edit.move(d, 'b', 'a');
  assert.ok(!('color' in node(d, 'b')), 'it takes its new branch’s colour');
});

test('resetPositions clears only the layout in use', () => {
  let d = Edit.setLayout(map(), 'around');
  d = Edit.setAngle(Edit.setPosition(d, 'a1', [5, 5]), 'b', 200);
  const around = Edit.resetPositions(d);
  assert.ok(!('around' in around.view));
  assert.deepStrictEqual(around.view.positions, map().view.positions);
  const sides = Edit.resetPositions(Edit.setLayout(d, 'sides'));
  assert.ok(!('positions' in sides.view));
  assert.deepStrictEqual(sides.view.around, d.view.around);
});

test('moving or removing a node drops its All around offset and angle', () => {
  let d = Edit.setLayout(map(), 'around');
  d = Edit.setAngle(Edit.setAngle(d, 'a', 30), 'b', 200);
  d = Edit.setPosition(d, 'b1', [1, 2]);
  const moved = Edit.move(d, 'b', 'a');
  assert.deepStrictEqual(moved.view.around.angles, { a: 30 }, 'b is no longer a branch');
  assert.ok(!('around' in Edit.remove(Edit.setAngle(d, 'a', null), 'b').data.view), 'b and b1 went with it');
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
  const twice = map(); twice.links.push({ id: 'l1', from: 'a1', to: 'b' });
  throwsEdit(() => Edit.check(twice), /share an id/);
  const self = map(); self.links.push({ id: 'l2', from: 'a1', to: 'a1' });
  throwsEdit(() => Edit.check(self), /own item/);
  const kind = map(); kind.links.push({ id: 'l2', from: 'a1', to: 'b', type: 'causes' });
  throwsEdit(() => Edit.check(kind), /“causes” isn’t a link type/);
});

test('addLink adds the user’s link; refusals', () => {
  const before = map();
  const { data, id } = Edit.addLink(before, 'a1', 'b', 'depends-on', '  needs B ');
  assert.strictEqual(id, 'ul1');
  assert.deepStrictEqual(data.links[1], { id: 'ul1', from: 'a1', to: 'b', type: 'depends-on', label: 'needs B', origin: 'user' });
  assert.deepStrictEqual(before, map(), 'the input is never changed');
  assert.strictEqual(Edit.addLink(data, 'b', 'a1', 'depends-on').id, 'ul2', 'the other way round is another link');
  assert.deepStrictEqual(Edit.addLink(map(), 'a1', 'b').data.links[1].type, 'relates', 'relates is the default');
  throwsEdit(() => Edit.addLink(map(), 'a1', 'a1'), /itself/);
  throwsEdit(() => Edit.addLink(map(), 'a1', 'gone'), /no longer in the map/);
  throwsEdit(() => Edit.addLink(map(), 'a1', 'b', 'causes'), /isn’t a link type/);
  throwsEdit(() => Edit.addLink(map(), 'a1', 'b', 'relates', 'two\nlines'), /one line/);
  throwsEdit(() => Edit.addLink(map(), 'a1', 'b', 'relates', 'x'.repeat(81)), /under 80/);
  throwsEdit(() => Edit.addLink(data, 'a1', 'b', 'depends-on'), /already have that link/);
  throwsEdit(() => Edit.addLink(map(), 'b1', 'a2x', 'relates'), /already have that link/, 'relates has no direction');
  assert.ok(Edit.addLink(map(), 'b1', 'a2x', 'supports'), 'another type is another link');
});

test('updateLink changes the user’s link; Claude’s link becomes the user’s and the original is kept out', () => {
  const mine = Edit.addLink(map(), 'a1', 'b', 'relates').data;
  const relabelled = Edit.updateLink(mine, 'ul1', { label: 'see B', type: 'supports' });
  assert.deepStrictEqual(relabelled.links[1], { id: 'ul1', from: 'a1', to: 'b', type: 'supports', label: 'see B', origin: 'user' });
  assert.ok(!relabelled.removedLinks, 'the user’s own link leaves no trace');
  const turned = Edit.updateLink(relabelled, 'ul1', { reverse: true, label: '' });
  assert.deepStrictEqual(turned.links[1], { id: 'ul1', from: 'b', to: 'a1', type: 'supports', origin: 'user' });

  const claude = Edit.updateLink(map(), 'l1', { type: 'blocks' });
  assert.deepStrictEqual(claude.links, [{ id: 'l1', from: 'a2x', to: 'b1', type: 'blocks', origin: 'user' }]);
  assert.deepStrictEqual(claude.removedLinks, [{ from: 'a2x', to: 'b1', type: 'relates' }]);
  assert.deepStrictEqual(Edit.updateLink(map(), 'l1', { type: 'relates', label: '' }), map(), 'no change, no trace');
  const both = Edit.addLink(Edit.addLink(map(), 'a1', 'b', 'blocks').data, 'b', 'a1', 'blocks').data;
  throwsEdit(() => Edit.updateLink(both, 'ul1', { reverse: true }), /already have that link/);
  throwsEdit(() => Edit.updateLink(map(), 'nope', { label: 'x' }), /no longer in the map/);
});

test('removeLink and acceptLink; removing a node drops its link records', () => {
  const d = map();
  d.links.push({ id: 'l2', from: 'a1', to: 'b1', type: 'contradicts', suggested: true });
  const gone = Edit.removeLink(d, 'l1');
  assert.deepStrictEqual(gone.links.map((l) => l.id), ['l2']);
  assert.deepStrictEqual(gone.removedLinks, [{ from: 'a2x', to: 'b1', type: 'relates' }]);
  const rejected = Edit.removeLink(gone, 'l2');
  assert.deepStrictEqual(rejected.removedLinks[1], { from: 'a1', to: 'b1', type: 'contradicts', suggested: true });
  const accepted = Edit.acceptLink(d, 'l2');
  assert.deepStrictEqual(accepted.links[1], { id: 'l2', from: 'a1', to: 'b1', type: 'contradicts', origin: 'user' });
  throwsEdit(() => Edit.acceptLink(d, 'l1'), /Only Claude’s suggestions/);
  const mine = Edit.addLink(map(), 'a1', 'b').data;
  assert.ok(!Edit.removeLink(mine, 'ul1').removedLinks, 'the user’s own link just goes');
  assert.deepStrictEqual(Edit.remove(rejected, 'b').data.removedLinks, undefined, 'b1 went, and its records with it');
  assert.deepStrictEqual(Edit.dissolve(rejected, 'a2x').data.removedLinks, [{ from: 'a1', to: 'b1', type: 'contradicts', suggested: true }]);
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
  assert.match(Edit.changesText(Object.assign(map(), { inbox: [] })), /\n\nNo changes: the map is as Claude built it\.\n$/);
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

test('setPreset clears the kinds and statuses the new preset lacks, also in orig, and can be undone by switching back', () => {
  const MEETING = {
    id: 'meeting', name: 'Meeting',
    kinds: { topic: { label: 'Topic' }, action: { label: 'Action item', badge: 'ACTION' } },
    statuses: { todo: { label: 'To do', tone: 'todo' }, done: { label: 'Done', tone: 'done' } }
  };
  let d = map();
  d = Edit.update(d, 'a1', { kind: 'task', status: 'done' }); // edited: kind (was none), status (was none)
  d = Edit.update(d, 'a2', { status: 'todo' });               // kind=term from the source stays as it was
  const before = JSON.stringify(d);
  const res = Edit.setPreset(d, MEETING);
  const m = res.data;
  assert.strictEqual(JSON.stringify(d), before, 'the input is never changed');
  assert.strictEqual(m.preset.id, 'meeting');
  assert.strictEqual(m.meta.presetWas, 'generic');
  assert.strictEqual(res.cleared, 2, 'a1 kind=task and a2 kind=term');
  assert.deepStrictEqual(node(m, 'a1'), { id: 'a1', parent: 'a', label: 'A1', text: 'From the source.', status: 'done',
    edited: ['status'], orig: { status: null } }, 'kind gone, and with it the edit (none, as it was)');
  assert.deepStrictEqual(node(m, 'a2'), { id: 'a2', parent: 'a', label: 'A2', status: 'todo', edited: ['status'], orig: { status: null } });
  assert.match(Edit.changesText(m), /Preset changed by the user:\n- from generic to meeting/);

  // An original value the new preset lacks becomes none, so the base outline stays valid.
  let e = map();
  e = Edit.update(e, 'a2', { kind: 'task' });                 // orig.kind = term
  const f = Edit.setPreset(e, Object.assign({}, MEETING, { kinds: { topic: {}, task: {} } })).data;
  assert.deepStrictEqual(node(f, 'a2'), { id: 'a2', parent: 'a', label: 'A2', kind: 'task', edited: ['kind'], orig: { kind: null } });

  const back = Edit.setPreset(m, PRESET).data;
  assert.strictEqual(back.meta.presetWas, undefined, 'back to the preset Claude built with');
  assert.doesNotMatch(Edit.changesText(back), /Preset changed/);
  throwsEdit(() => Edit.setPreset(d, { id: 'x' }), /preset is broken/);
});

test('ask adds a request to Claude on an item; unask takes it back', () => {
  const before = map();
  const d = Edit.ask(before, 'a1', '  Give   an example ', '2026-12-09');
  assert.deepStrictEqual(d.inbox[1], { id: 'a2', node: 'a1', ask: 'Give an example', at: '2026-12-09' });
  assert.deepStrictEqual(before, map(), 'the input is never changed');
  const back = Edit.unask(d, 'a1');
  assert.deepStrictEqual(back.inbox.map((x) => x.id), ['a2']);
  assert.strictEqual(Edit.ask(back, 'b', 'more', '2026-12-09').inbox[1].id, 'a1', 'a free id is used again');
  throwsEdit(() => Edit.ask(d, 'a1', '   ', '2026-12-09'), /Write what you’d like Claude to do/);
  throwsEdit(() => Edit.ask(d, 'a1', 'x'.repeat(Edit.ASK_MAX + 1), '2026-12-09'), /under 500 characters/);
  throwsEdit(() => Edit.ask(d, 'nope', 'x', '2026-12-09'), /no longer in the map/);
  throwsEdit(() => Edit.unask(d, 'a9'), /no longer in the inbox/);
  let full = map();
  for (let i = 0; i < 19; i++) full = Edit.ask(full, 'a2x', 'q' + i, '2026-12-09');
  throwsEdit(() => Edit.ask(full, 'a2x', 'one more', '2026-12-09'), /already 20 requests/);
});

test('deleting Claude’s answers drops them from the answered record, not into removed', () => {
  const d = map();
  d.nodes.push({ id: 'ans', parent: 'a1', label: 'An example', origin: 'claude', asked: 'Give an example' },
    { id: 'ans2', parent: 'b1', label: 'Another', origin: 'claude', asked: 'More' });
  d.answered = { at: '2026-12-09', items: ['ans', 'ans2'] };
  const one = Edit.remove(d, 'ans').data;
  assert.deepStrictEqual(one.answered.items, ['ans2']);
  assert.strictEqual(one.removed, undefined, 'a refresh never brings an answer back, so it isn’t listed');
  const both = Edit.dissolve(one, 'ans2').data;
  assert.strictEqual(both.answered, undefined);
  const seen = Edit.clearRefresh(Object.assign(map(), { answered: { at: '2026-12-09', items: ['a1'] }, refresh: { at: 'x' } }));
  assert.strictEqual(seen.answered, undefined, 'Mark all as seen clears the answers too');
  assert.strictEqual(seen.refresh, undefined);
  throwsEdit(() => Edit.check(Object.assign(map(), { inbox: [{ id: 'a1', node: 'gone', ask: 'x', at: '2026-12-09' }] })), /point nowhere/);
});

test('each layout keeps its own drag offsets, and Reset layout clears only those', () => {
  let d = Edit.setPosition(map(), 'a1', [5, 5]);
  d = Edit.setLayout(d, 'org');
  d = Edit.setPosition(d, 'a1', [7, -3]);
  assert.deepStrictEqual(d.view.org.positions, { a1: [7, -3] });
  assert.deepStrictEqual(d.view.positions.a1, [5, 5], 'Two sides keeps its own');
  d = Edit.setLayout(d, 'fishbone');
  d = Edit.setPosition(d, 'b1', [1, 2]);
  const removed = Edit.remove(d, 'a').data;
  assert.strictEqual(removed.view.org, undefined, 'deleting an item drops its offsets in every layout');
  assert.deepStrictEqual(removed.view.fishbone.positions, { b1: [1, 2] });
  const reset = Edit.resetPositions(d);
  assert.strictEqual(reset.view.fishbone, undefined);
  assert.deepStrictEqual(reset.view.org.positions, { a1: [7, -3] });
  assert.deepStrictEqual(Edit.LAYOUTS, ['sides', 'around', 'tree', 'org', 'timeline', 'fishbone']);
});
