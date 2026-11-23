// Tests for the page core (tree and layout). Run from the repo root: node --test "tests/*.test.js"
const test = require('node:test');
const assert = require('node:assert');
const Core = require('../skills/doc-to-map/page/core.js');

function data(spec) {
  // spec: [id, parent, extra?]
  return { nodes: spec.map(([id, parent, extra]) => Object.assign({ id, parent, label: id }, extra || {})) };
}

function sized(tree) {
  tree.nodes.forEach((n) => { n.w = 60 + n.id.length * 7; n.h = n.depth === 0 ? 60 : 30; });
  return tree;
}

const SAMPLE = data([
  ['r', null],
  ['a', 'r', { side: 'right', color: 2 }], ['a1', 'a'], ['a2', 'a'], ['a2x', 'a2'], ['a2y', 'a2'], ['a3', 'a'],
  ['b', 'r', { side: 'left' }], ['b1', 'b'], ['b2', 'b'],
  ['c', 'r', { side: 'right', closed: true }], ['c1', 'c'],
  ['d', 'r', { side: 'right' }]
]);

test('buildTree links parents, depths, branches and colours', () => {
  const t = Core.buildTree(SAMPLE);
  assert.strictEqual(t.root.id, 'r');
  assert.deepStrictEqual(t.nodes.map((n) => n.id), ['r', 'a', 'a1', 'a2', 'a2x', 'a2y', 'a3', 'b', 'b1', 'b2', 'c', 'c1', 'd']);
  const a2x = t.byId.get('a2x');
  assert.strictEqual(a2x.depth, 3);
  assert.strictEqual(a2x.branch.id, 'a');
  assert.strictEqual(a2x.color, 2);
  assert.strictEqual(t.byId.get('b1').side, 'left');
  assert.strictEqual(t.byId.get('b').color, 2, 'a branch without a colour takes one by position');
  assert.strictEqual(t.byId.get('c').open, false);
  assert.strictEqual(Core.visible(t.byId.get('c1')), false);
});

function overlaps(shown) {
  const bad = [];
  for (let i = 0; i < shown.length; i++) {
    for (let j = i + 1; j < shown.length; j++) {
      const a = shown[i], b = shown[j];
      const xo = a.tx < b.tx + b.w && b.tx < a.tx + a.w;
      const yo = Math.abs(a.ty - b.ty) < (a.h + b.h) / 2;
      if (xo && yo) bad.push(a.id + '/' + b.id);
    }
  }
  return bad;
}

test('layout places shown nodes without overlaps, children outward', () => {
  const t = sized(Core.buildTree(SAMPLE));
  const { shown, bounds } = Core.layout(t, false);
  assert.deepStrictEqual(shown.map((n) => n.id).sort(), ['a', 'a1', 'a2', 'a2x', 'a2y', 'a3', 'b', 'b1', 'b2', 'c', 'd', 'r'].sort());
  assert.deepStrictEqual(overlaps(shown), []);
  shown.filter((n) => n.depth > 0).forEach((n) => {
    if (n.dir === 'right') assert.ok(n.tx >= n.parent.tx + n.parent.w, n.id + ' should be right of its parent');
    else assert.ok(n.tx + n.w <= n.parent.tx, n.id + ' should be left of its parent');
  });
  const a2 = t.byId.get('a2');
  assert.strictEqual(a2.ty, (t.byId.get('a2x').ty + t.byId.get('a2y').ty) / 2, 'a parent sits between its children');
  assert.ok(bounds.W > 0 && bounds.H > 0);
});

test('narrow layout puts every branch on the right', () => {
  const t = sized(Core.buildTree(SAMPLE));
  const { shown } = Core.layout(t, true);
  assert.ok(shown.filter((n) => n.depth > 0).every((n) => n.dir === 'right'));
  assert.deepStrictEqual(overlaps(shown), []);
});

test('opening every node still gives no overlaps', () => {
  const t = sized(Core.buildTree(SAMPLE));
  t.nodes.forEach((n) => { n.open = true; });
  assert.deepStrictEqual(overlaps(Core.layout(t, false).shown), []);
});

test('an offset moves a node together with its subtree', () => {
  const t = sized(Core.buildTree(SAMPLE));
  Core.layout(t, false);
  const before = ['a2', 'a2x', 'a1'].map((id) => [t.byId.get(id).tx, t.byId.get(id).ty]);
  t.byId.get('a2').ox = 30;
  t.byId.get('a2').oy = -10;
  Core.layout(t, false);
  const after = ['a2', 'a2x', 'a1'].map((id) => [t.byId.get(id).tx, t.byId.get(id).ty]);
  assert.deepStrictEqual(after[0], [before[0][0] + 30, before[0][1] - 10]);
  assert.deepStrictEqual(after[1], [before[1][0] + 30, before[1][1] - 10]);
  assert.deepStrictEqual(after[2], before[2], 'a sibling stays put');
});

test('hay collects the searchable text', () => {
  const h = Core.hay({ label: 'Rubisco', text: 'Fixes CO2', list: ['Enzyme'], facts: [['Where', 'Stroma']], tags: ['Exam'] });
  assert.strictEqual(h, 'rubisco fixes co2 enzyme where stroma exam');
});
