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

// ---------------------------------------------------------------- All around

// A small seeded random generator, so the generated maps are the same on every run.
function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

// A map with `branches` branches of random size and depth, random label widths, some folded.
function randomTree(seed, branches) {
  const rand = rng(seed);
  const spec = [['r', null]];
  for (let b = 0; b < branches; b++) {
    spec.push(['b' + b, 'r']);
    const items = Math.floor(rand() * 7);
    for (let i = 0; i < items; i++) {
      spec.push([`b${b}i${i}`, 'b' + b, rand() < 0.1 ? { closed: true } : undefined]);
      const deep = rand() < 0.35 ? Math.floor(rand() * 4) : 0;
      for (let j = 0; j < deep; j++) spec.push([`b${b}i${i}d${j}`, `b${b}i${i}`]);
    }
  }
  const t = Core.buildTree(data(spec));
  t.nodes.forEach((n) => { n.w = n.depth ? 50 + Math.floor(rand() * 220) : 120 + Math.floor(rand() * 200); n.h = n.depth ? 28 : 54; });
  return t;
}

const centre = (n) => [n.tx + n.w / 2, n.ty];

// The line from the root into a branch, sampled as the page draws it (drawSpoke in app.js).
function spokePoints(root, b) {
  const f = b.grow === 'left' ? [b.tx + b.w, b.ty] : b.grow === 'down' ? [b.tx + b.w / 2, b.ty - b.h / 2]
    : b.grow === 'up' ? [b.tx + b.w / 2, b.ty + b.h / 2] : [b.tx, b.ty];
  const [px, py] = centre(root);
  const len = Math.hypot(f[0] - px, f[1] - py), ux = (f[0] - px) / len, uy = (f[1] - py) / len;
  const out0 = Math.min(Math.abs(ux) > 1e-6 ? root.w / 2 / Math.abs(ux) : Infinity, Math.abs(uy) > 1e-6 ? root.h / 2 / Math.abs(uy) : Infinity);
  const p0 = [px + ux * out0, py + uy * out0], k = Math.hypot(f[0] - p0[0], f[1] - p0[1]) * 0.45;
  const g = { right: [1, 0], left: [-1, 0], down: [0, 1], up: [0, -1] }[b.grow];
  const p1 = [p0[0] + ux * k, p0[1] + uy * k], p2 = [f[0] - g[0] * k, f[1] - g[1] * k];
  const pts = [];
  for (let i = 0; i <= 40; i++) {
    const t = i / 40, s = 1 - t;
    pts.push([0, 1].map((c) => s * s * s * p0[c] + 3 * s * s * t * p1[c] + 3 * s * t * t * p2[c] + t * t * t * f[c]));
  }
  return pts;
}

function linesThroughNodes(t, shown) {
  const bad = [];
  t.root.kids.forEach((b) => {
    if (b.el === false) return;
    const pts = spokePoints(t.root, b);
    shown.forEach((n) => {
      if (n.depth === 0 || n.branch === b || n === b) return;
      if (pts.some(([x, y]) => x > n.tx && x < n.tx + n.w && Math.abs(y - n.ty) < n.h / 2)) bad.push(b.id + '>' + n.id);
    });
  });
  return bad;
}

test('All around: no overlaps and no line from the root through a node, on many maps', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const t = randomTree(seed, 1 + (seed % 12));
    const { shown } = Core.layout(t, false, { mode: 'around' });
    assert.deepStrictEqual(overlaps(shown), [], 'seed ' + seed);
    assert.deepStrictEqual(linesThroughNodes(t, shown), [], 'seed ' + seed);
  }
});

const turned = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
const farthest = (t) => Math.max(...t.root.kids.map((b) => Math.hypot(b.tx + b.w / 2 - t.root.tx - t.root.w / 2, b.ty - t.root.ty)));

test('All around: one pinned branch keeps its angle exactly, with no overlaps', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const t = randomTree(seed, 2 + (seed % 11));
    const b = t.root.kids[seed % t.root.kids.length], a = (seed * 53) % 360;
    const { shown } = Core.layout(t, false, { mode: 'around', angles: { [b.id]: a } });
    assert.strictEqual(b.angle, a, 'seed ' + seed);
    assert.deepStrictEqual(overlaps(shown), [], 'seed ' + seed);
    assert.deepStrictEqual(linesThroughNodes(t, shown), [], 'seed ' + seed);
  }
});

test('All around: several pins keep their angles unless another pin takes the ray, then turn a little', () => {
  let pins = 0, moved = 0;
  for (let seed = 1; seed <= 30; seed++) {
    const t = randomTree(seed, 3 + (seed % 7));
    const angles = {};
    t.root.kids.forEach((b, i) => { if (i % 2 === 0) angles[b.id] = (seed * 37 + i * 101) % 360; });
    const { shown } = Core.layout(t, false, { mode: 'around', angles });
    Object.keys(angles).forEach((id) => {
      const d = turned(t.byId.get(id).angle, angles[id]);
      pins++;
      if (d) moved++;
      assert.ok(d <= 12, 'seed ' + seed + ' ' + id + ' turned ' + d);
    });
    assert.deepStrictEqual(overlaps(shown), [], 'seed ' + seed);
  }
  assert.ok(moved <= pins / 10, moved + ' of ' + pins + ' pins moved');
});

test('All around: two pins on (almost) the same ray throw nothing far out', () => {
  // A drag that drops one branch next to another pinned one used to send branches thousands
  // of pixels away: the others were squeezed into the gap between the pins in document order.
  for (let seed = 1; seed <= 60; seed++) {
    const t = randomTree(seed, 3 + (seed % 10));
    const k = t.root.kids, a = (seed * 41) % 360;
    const angles = { [k[seed % k.length].id]: a, [k[(seed + 1 + (seed % 2)) % k.length].id]: (a + (seed % 7) - 3 + 360) % 360 };
    const { shown } = Core.layout(t, false, { mode: 'around', angles });
    assert.ok(farthest(t) < 1600, 'seed ' + seed + ': a branch at ' + Math.round(farthest(t)) + ' px');
    assert.deepStrictEqual(overlaps(shown), [], 'seed ' + seed);
  }
});

test('All around: pinning one branch leaves the others near their places', () => {
  for (let seed = 1; seed <= 30; seed++) {
    const t = randomTree(seed, 4 + (seed % 8));
    Core.layout(t, false, { mode: 'around' });
    const before = t.root.kids.map((b) => b.angle);
    const b = t.root.kids[seed % t.root.kids.length];
    Core.layout(t, false, { mode: 'around', angles: { [b.id]: (b.angle + 40) % 360 } });
    t.root.kids.forEach((c, i) => {
      if (c !== b) assert.ok(turned(c.angle, before[i]) <= 75, 'seed ' + seed + ' ' + c.id + ' went ' + before[i] + ' -> ' + c.angle);
    });
  }
});

test('All around: a branch grows by its angle, and its items grow outward', () => {
  const t = sized(Core.buildTree(SAMPLE));
  t.nodes.forEach((n) => { n.open = true; });
  const pins = { a: 0, b: 90, c: 180, d: 270 };
  const { shown } = Core.layout(t, false, { mode: 'around', angles: pins });
  assert.deepStrictEqual(['a', 'b', 'c', 'd'].map((id) => t.byId.get(id).grow), ['up', 'right', 'down', 'left']);
  const [rx, ry] = centre(t.root);
  assert.ok(t.byId.get('a').ty < ry && t.byId.get('c').ty > ry, 'up above the root, down below it');
  assert.ok(t.byId.get('b').tx > rx && t.byId.get('d').tx + t.byId.get('d').w < rx, 'right and left of it');
  shown.filter((n) => n.depth > 1).forEach((n) => {
    const p = n.parent;
    if (n.grow === 'right') assert.ok(n.tx >= p.tx + p.w, n.id + ' right of its parent');
    if (n.grow === 'left') assert.ok(n.tx + n.w <= p.tx, n.id + ' left of its parent');
    if (n.grow === 'down') assert.ok(n.ty > p.ty && n.tx > p.tx, n.id + ' below its parent, indented');
    if (n.grow === 'up') assert.ok(n.ty < p.ty && n.tx > p.tx, n.id + ' above its parent, indented');
  });
  assert.deepStrictEqual(overlaps(shown), []);
});

test('All around: with nothing pinned, the first branch is at 12 o’clock and the rest go clockwise', () => {
  const t = sized(Core.buildTree(SAMPLE));
  Core.layout(t, false, { mode: 'around' });
  const angles = t.root.kids.map((b) => b.angle);
  assert.ok(angles[0] <= 18 || angles[0] >= 342, 'first branch near 12 o’clock: ' + angles[0]);
  for (let i = 2; i < angles.length; i++) {
    assert.ok(((angles[i] - angles[0] + 360) % 360) > ((angles[i - 1] - angles[0] + 360) % 360), 'clockwise: ' + angles);
  }
});

test('All around: one branch, no branches, and offsets', () => {
  const one = sized(Core.buildTree(data([['r', null], ['a', 'r'], ['a1', 'a']])));
  assert.deepStrictEqual(overlaps(Core.layout(one, false, { mode: 'around' }).shown), []);
  const none = sized(Core.buildTree(data([['r', null]])));
  assert.strictEqual(Core.layout(none, false, { mode: 'around' }).shown.length, 1);
  const t = sized(Core.buildTree(SAMPLE));
  Core.layout(t, false, { mode: 'around' });
  const before = [t.byId.get('a2x').tx, t.byId.get('a2x').ty];
  t.byId.get('a2').ox = 25;
  Core.layout(t, false, { mode: 'around' });
  assert.deepStrictEqual([t.byId.get('a2x').tx, t.byId.get('a2x').ty], [before[0] + 25, before[1]]);
});

test('growOf and angleOf', () => {
  assert.deepStrictEqual([0, 29, 30, 90, 151, 180, 209, 270, 331].map(Core.growOf),
    ['up', 'up', 'right', 'right', 'down', 'down', 'down', 'left', 'up']);
  assert.deepStrictEqual([[0, -1], [1, 0], [0, 1], [-1, 0], [1, -1]].map(([x, y]) => Core.angleOf(x, y)), [0, 90, 180, 270, 45]);
});

test('hay collects the searchable text', () => {
  const h = Core.hay({ label: 'Rubisco', text: 'Fixes CO2', list: ['Enzyme'], facts: [['Where', 'Stroma']], tags: ['Exam'] });
  assert.strictEqual(h, 'rubisco fixes co2 enzyme where stroma exam');
});
