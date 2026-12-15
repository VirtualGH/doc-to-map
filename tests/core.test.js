// Tests for the page core (tree and layout). Run from the repo root: node --test "tests/*.test.js"
const test = require('node:test');
const assert = require('node:assert');
const Core = require('../plugins/doc-to-map/skills/doc-to-map/page/core.js');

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
  assert.ok(Core.hay({ label: 'Area', code: [{ lang: 'rust', text: 'fn area(&self)' }] }).includes('fn area(&self)'), 'and the code');
});

// ---------------------------------------------------------------- code

const tokens = (code, lang) => Core.highlight(code, lang).filter(([c]) => c).map(([c, s]) => c + ':' + s);

test('highlight: Rust', () => {
  const code = '#[derive(Debug)]\nstruct Rectangle {\n    width: u32, // px\n}\n' +
    'impl Rectangle {\n    fn area(&self) -> u32 { self.width * self.height }\n}\n' +
    'enum IpAddr { V4(u8, u8, u8, u8), V6(String) }\n' +
    'fn main() {\n    let s: &\'static str = r#"say "hi""#;\n    let c = \'x\';\n    let b = b\'\\n\';\n' +
    '    /* outer /* inner */ still */\n    const MAX_POINTS: u32 = 100_000;\n    println!("{}", Some(1.5e3f64));\n}';
  assert.deepStrictEqual(tokens(code, 'rust'), [
    'at:#[derive(Debug)]', 'kw:struct', 'ty:Rectangle', 'ty:u32', 'com:// px',
    'kw:impl', 'ty:Rectangle', 'kw:fn', 'fn:area', 'kw:self', 'ty:u32', 'kw:self', 'kw:self',
    'kw:enum', 'ty:IpAddr', 'ty:V4', 'ty:u8', 'ty:u8', 'ty:u8', 'ty:u8', 'ty:V6', 'ty:String',
    'kw:fn', 'fn:main', 'kw:let', 'at:\'static', 'ty:str', 'str:r#"say "hi""#', 'kw:let', 'str:\'x\'', 'kw:let', 'str:b\'\\n\'',
    'com:/* outer /* inner */ still */', 'kw:const', 'num:MAX_POINTS', 'ty:u32', 'num:100_000',
    'fn:println!', 'str:"{}"', 'ty:Some', 'num:1.5e3f64'
  ]);
  assert.deepStrictEqual(tokens('a != b; x..10', 'rust'), ['num:10'], 'a != b is no macro, and a range is no float');
});

test('highlight: other languages, and plain text as it is', () => {
  assert.deepStrictEqual(tokens('@cache\ndef f(x=None):\n    return f"{x}" + """doc\n"""  # note', 'python'),
    ['at:@cache', 'kw:def', 'fn:f', 'num:None', 'kw:return', 'str:f"{x}"', 'str:"""doc\n"""', 'com:# note']);
  assert.deepStrictEqual(tokens('[package]\nname = "hello" # crate\nedition = 2021', 'toml'),
    ['ty:[package]', 'at:name', 'str:"hello"', 'com:# crate', 'at:edition', 'num:2021']);
  assert.deepStrictEqual(tokens('const n = `a ${b}`; // c', 'js'), ['kw:const', 'str:`a ${b}`', 'com:// c']);
  assert.deepStrictEqual(tokens('echo "$HOME" $PATH # c', 'bash'), ['str:"$HOME"', 'at:$PATH', 'com:# c']);
  assert.deepStrictEqual(tokens('{"a": 1, "b": "c"}', 'json'), ['at:"a"', 'num:1', 'at:"b"', 'str:"c"']);
  assert.deepStrictEqual(tokens('SELECT name FROM t -- c', 'sql'), ['kw:SELECT', 'kw:FROM', 'com:-- c']);
  assert.deepStrictEqual(tokens('#include <stdio.h>\nint x = 0;', 'c'), ['at:#include <stdio.h>', 'ty:int', 'num:0']);
  assert.deepStrictEqual(tokens('if x { return "s" } // c', 'nim'), ['kw:if', 'kw:return', 'str:"s"', 'com:// c'], 'generic rules');
  assert.deepStrictEqual(Core.highlight('$ cargo run\nerror[E0382]: borrow of moved value: `s1`', 'console'),
    [['', '$ cargo run\nerror[E0382]: borrow of moved value: `s1`']]);
  assert.deepStrictEqual(Core.highlight('', 'rust'), []);
});

test('highlight keeps every character, in order, whatever the input', () => {
  const samples = ['fn f<\'a>(x: &\'a str) -> &\'a str { x }', 'r##"a"# b"##', '/* open', '"open', 'b"bytes"', '\'', '#[open',
    'x = 1e', '0xffu8 0b1010 0o17', 'a\tb\r\nc', '`', '@', '$', '[', 'émoji 😀 \'😀\''];
  const langs = ['rust', 'python', 'js', 'go', 'c', 'java', 'bash', 'toml', 'yaml', 'json', 'sql', '', 'nim', 'text'];
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const chars = 'abfnrsx019_ \n\t"\'`#/*[]{}()!@$:=.-<>\\😀';
  for (let k = 0; k < 300; k++) {
    let s = '';
    for (let j = 0; j < 40; j++) s += chars[Math.floor(rnd() * chars.length)];
    samples.push(s);
  }
  samples.forEach((s) => langs.forEach((lang) => {
    const parts = Core.highlight(s, lang);
    assert.strictEqual(parts.map((p) => p[1]).join(''), s, lang + ': ' + JSON.stringify(s));
    parts.forEach(([c, t]) => assert.ok(t && (c === '' || Core.CODE_CLASSES.includes(c)), lang + ': ' + JSON.stringify(s)));
  }));
});

// ---------------------------------------------------------------- Right-hand tree, Org chart, Timeline, Fishbone

const top = (n) => n.ty - n.h / 2, bottom = (n) => n.ty + n.h / 2;

test('Right-hand tree: every branch on the right, no overlaps, on many maps', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const t = randomTree(seed, 1 + (seed % 12));
    const { shown } = Core.layout(t, false, { mode: 'tree' });
    assert.deepStrictEqual(overlaps(shown), [], 'seed ' + seed);
    assert.ok(shown.every((n) => n.depth === 0 || (n.dir === 'right' && n.tx >= n.parent.tx + n.parent.w)), 'seed ' + seed);
  }
});

test('Org chart: no overlaps; rows below their parent, lists of leaves under it', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const t = randomTree(seed, 1 + (seed % 12));
    const { shown } = Core.layout(t, false, { mode: 'org' });
    assert.deepStrictEqual(overlaps(shown), [], 'seed ' + seed);
    shown.filter((n) => n.depth > 0).forEach((n) => {
      assert.ok(top(n) >= bottom(n.parent) + (n.listed ? 0 : 20), 'seed ' + seed + ': ' + n.id + ' is below its parent');
      if (n.listed) assert.strictEqual(n.tx, n.parent.tx + Core.INDENT, n.id + ' is indented under its parent');
      else assert.ok(n.parent.kids.every((c) => !c.listed), 'a row is all rows');
    });
    // One level, one row: row items of the same depth share their middle line.
    const byDepth = new Map();
    shown.filter((n) => !n.listed).forEach((n) => {
      if (!byDepth.has(n.depth)) byDepth.set(n.depth, new Set());
      byDepth.get(n.depth).add(n.ty);
    });
    byDepth.forEach((ys, d) => assert.strictEqual(ys.size, 1, 'seed ' + seed + ': level ' + d + ' is one row'));
  }
});

test('Timeline: branches in order along the line, above and below in turn, nothing across it', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const t = randomTree(seed, 1 + (seed % 12));
    const { shown } = Core.layout(t, false, { mode: 'timeline' });
    assert.deepStrictEqual(overlaps(shown), [], 'seed ' + seed);
    t.root.kids.forEach((b, i) => {
      const above = i % 2 === 0;
      shownOf(b).forEach((n) => assert.ok(above ? bottom(n) <= -20 : top(n) >= 20, 'seed ' + seed + ': ' + n.id + ' stays on its side'));
      if (i) assert.ok(b.tx > t.root.kids[i - 1].tx, 'seed ' + seed + ': ' + b.id + ' comes after the one before');
    });
    assert.ok(t.root.kids.every((b) => b.tx >= t.root.tx + t.root.w), 'the line starts at the root');
  }
});

test('Fishbone: the head on the right, bones leftward in order, nothing on a bone or across the spine', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const t = randomTree(seed, 1 + (seed % 12));
    const { shown } = Core.layout(t, false, { mode: 'fishbone' });
    assert.deepStrictEqual(overlaps(shown), [], 'seed ' + seed);
    const root = t.root;
    const spine = (b) => b.tx + b.w / 2 + b.run;
    root.kids.forEach((b, i) => {
      const above = i % 2 === 0;
      shownOf(b).forEach((n) => {
        assert.ok(n.tx + n.w <= root.tx, 'seed ' + seed + ': ' + n.id + ' is left of the head');
        assert.ok(above ? bottom(n) <= 0 : top(n) >= 0, 'seed ' + seed + ': ' + n.id + ' stays on its side');
      });
      if (i) assert.ok(spine(b) < spine(root.kids[i - 1]), 'seed ' + seed + ': ' + b.id + ' is further along the spine');
      // The bone, from the spine to the branch: no other node on it.
      const ex = b.tx + b.w / 2, ey = above ? bottom(b) : top(b);
      for (let k = 1; k < 40; k++) {
        const x = spine(b) + (ex - spine(b)) * k / 40, y = ey * k / 40;
        shown.forEach((n) => {
          if (n === b || n === root) return;
          assert.ok(!(x > n.tx && x < n.tx + n.w && y > top(n) && y < bottom(n)), 'seed ' + seed + ': the bone of ' + b.id + ' crosses ' + n.id);
        });
      }
    });
  }
});

test('every layout keeps a dragged node with its subtree', () => {
  ['tree', 'org', 'timeline', 'fishbone'].forEach((mode) => {
    const t = sized(Core.buildTree(SAMPLE));
    Core.layout(t, false, { mode });
    const before = ['a2', 'a2x'].map((id) => [t.byId.get(id).tx, t.byId.get(id).ty]);
    t.byId.get('a2').ox = 30;
    t.byId.get('a2').oy = -10;
    Core.layout(t, false, { mode });
    const after = ['a2', 'a2x'].map((id) => [t.byId.get(id).tx, t.byId.get(id).ty]);
    assert.deepStrictEqual(after, before.map(([x, y]) => [x + 30, y - 10]), mode);
  });
});

test('layoutOptions and offsetsOf read the view of the layout in use', () => {
  assert.deepStrictEqual(Core.layoutOptions(undefined), { mode: 'sides' });
  assert.deepStrictEqual(Core.layoutOptions({ layout: 'around', around: { angles: { a: 90 } } }), { mode: 'around', angles: { a: 90 } });
  assert.deepStrictEqual(Core.layoutOptions({ layout: 'nonsense' }), { mode: 'sides' });
  const view = { layout: 'org', positions: { a: [1, 1] }, org: { positions: { b: [2, 2] } } };
  assert.deepStrictEqual(Core.offsetsOf(view), { b: [2, 2] });
  assert.deepStrictEqual(Core.offsetsOf(Object.assign({}, view, { layout: 'sides' })), { a: [1, 1] });
  assert.deepStrictEqual(Core.offsetsOf({ layout: 'timeline' }), {});
});

function shownOf(n, out) {
  out = out || [];
  out.push(n);
  if (Core.showsKids(n)) n.kids.forEach((c) => shownOf(c, out));
  return out;
}

test('formulas: splitMath follows the shared cases; paras keeps a $$ formula whole', () => {
  const fs = require('node:fs'), path = require('node:path');
  const cases = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'math.json'), 'utf8'));
  cases.forEach(([s, want]) => assert.deepStrictEqual(Core.splitMath(s), want, JSON.stringify(s)));
  assert.strictEqual(Core.hasMath('Area $\\pi r^2$'), true);
  assert.strictEqual(Core.hasMath('From $20 to $30'), false);
  assert.strictEqual(Core.hasMath(null), false);
  assert.deepStrictEqual(Core.paras('a\n$$\nx\n$$\nb\n\nc $$ open\nd'), ['a', '$$\nx\n$$', 'b', 'c $$ open', 'd']);
});

test('webLink: a web source page, at its heading; nothing for files or other schemes', () => {
  const sources = [{ id: 's1', name: 'https://doc.rust-lang.org/book/', type: 'web' },
    { id: 's2', name: 'notes.pdf', type: 'pdf' }, { id: 's3', name: 'javascript:alert(1)//', type: 'web' }];
  assert.strictEqual(Core.webLink(sources, null), 'https://doc.rust-lang.org/book/');
  assert.strictEqual(Core.webLink(sources, { s: 's1', url: 'ch04-01.html' }), 'https://doc.rust-lang.org/book/ch04-01.html');
  assert.strictEqual(Core.webLink(sources, { url: 'ch04-01.html', heading: 'Stack-only data: Copy' }),
    'https://doc.rust-lang.org/book/ch04-01.html#:~:text=Stack%2Donly%20data%3A%20Copy');
  assert.strictEqual(Core.webLink(sources, { s: 's2', page: 3 }), null);
  assert.strictEqual(Core.webLink(sources, { s: 's3' }), null);
  assert.strictEqual(Core.webLink([], null), null);
  assert.strictEqual(Core.webLink([{ id: 's1', name: 'https://x.org/a.html', type: '' }], null), 'https://x.org/a.html');
});

// Semantic zoom names. Sizes per step like the page's: 15px, 13px, 12px, then 12px cut short.
const NAME_STEPS = [[15, 30], [13, 24], [12, 16], [12, 10]];
const nameSizes = (label, root) => (root ? [[label.length * 10 + 28, 31]] :
  NAME_STEPS.map(([px, ch]) => [Math.min(label.length, ch) * px * 0.6 + 20, Math.round(px * 1.3) + 6]));
const nameOverlap = (a, b) => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];
function nameBoxes(names, plan, z) {
  return names.filter((n) => plan.get(n.id)).map((n) => {
    const p = plan.get(n.id), [w, h] = n.sizes[p.size];
    return [n.ax * z + p.dx, n.ay * z + p.dy, w, h, n.id];
  });
}
// The names the page asks for: the root and the shown branches, each with its block.
function namesOf(t) {
  const blocks = new Map();
  t.shown.forEach((m) => {
    if (!m.branch) return;
    const b = blocks.get(m.branch) || [Infinity, Infinity, -Infinity, -Infinity];
    blocks.set(m.branch, [Math.min(b[0], m.tx), Math.min(b[1], m.ty - m.h / 2), Math.max(b[2], m.tx + m.w), Math.max(b[3], m.ty + m.h / 2)]);
  });
  return t.shown.filter((n) => n.depth <= 1).map((n) => ({
    id: n.id, root: !n.depth, ax: n.tx + n.w / 2, ay: n.ty, block: blocks.get(n) || null, sizes: nameSizes('Name of ' + n.id, !n.depth)
  }));
}

test('far names: with room, each sits centred on its own place at full size', () => {
  const names = [
    { id: 'r', root: true, ax: 0, ay: 0, sizes: [[120, 31]] },
    { id: 'a', ax: 1000, ay: -400, block: [900, -500, 1400, -300], sizes: nameSizes('Alpha') },
    { id: 'b', ax: -1000, ay: 400, block: [-1400, 300, -900, 500], sizes: nameSizes('Beta') }
  ];
  const plan = Core.farNames(names, 0.3);
  names.forEach((n) => {
    const p = plan.get(n.id), [w, h] = n.sizes[0];
    assert.deepStrictEqual(p, { size: 0, dx: -w / 2, dy: -h / 2 }, n.id);
  });
});

test('far names: a crowded name slides inside its own block, then gets smaller, and is left out last', () => {
  const r = { id: 'r', root: true, ax: -4000, ay: 0, sizes: [[120, 31]] };
  // b sits right on a's place: it moves to the free part of its block (to the right).
  const a = { id: 'a', ax: 400, ay: 0, block: [380, -20, 420, 20], sizes: nameSizes('Alpha branch') };
  const b = { id: 'b', ax: 400, ay: 0, block: [380, -20, 1400, 20], sizes: nameSizes('Beta branch') };
  let plan = Core.farNames([r, a, b], 0.25);
  let boxes = nameBoxes([r, a, b], plan, 0.25);
  assert.strictEqual(boxes.length, 3);
  assert.ok(plan.get('b').dx > plan.get('a').dx, JSON.stringify([...plan]));
  boxes.forEach((p, i) => boxes.slice(i + 1).forEach((q) => assert.ok(!nameOverlap(p, q), p[4] + ' covers ' + q[4])));
  // A block with just room for the short form: the name takes a smaller step.
  const c = { id: 'c', ax: 0, ay: 60, block: [-10, 50, 10, 70], sizes: nameSizes('A rather long branch name') };
  const wall = (id, x, y) => ({ id, ax: x, ay: y, block: [x, y, x, y], sizes: [[200, 200]] });
  const walls = [wall('w1', -700, 60), wall('w2', 700, 60)]; // 150px apart on screen
  plan = Core.farNames([{ id: 'r', root: true, ax: 0, ay: -4000, sizes: [[120, 31]] }, ...walls, c], 0.25);
  assert.ok(plan.get('c') && plan.get('c').size > 0, JSON.stringify(plan.get('c')));
  // No room at all: left out, and the same every time.
  const d = { id: 'd', ax: 0, ay: 0, block: [-1, -1, 1, 1], sizes: [[500, 400]] };
  const big = { id: 'big', root: true, ax: 0, ay: 0, sizes: [[2000, 2000]] };
  plan = Core.farNames([big, d], 0.25);
  assert.strictEqual(plan.get('d'), null);
  assert.deepStrictEqual([...Core.farNames([big, d], 0.25)], [...plan]);
});

test('far names: every layout at 10–45% zoom, open or folded: every name shows, none overlap, the root keeps its centre', () => {
  const spec = (folded) => {
    const list = [['r', null]];
    for (let b = 1; b <= 9; b++) {
      list.push(['b' + b, 'r', folded ? { closed: true } : {}]);
      for (let i = 1; i <= 4 + (b * 5) % 9; i++) list.push(['b' + b + 'i' + i, 'b' + b]);
    }
    return list;
  };
  [false, true].forEach((folded) => Core.LAYOUTS.forEach((mode) => {
    const t = sized(Core.buildTree(data(spec(folded))));
    const res = Core.layout(t, false, { mode });
    const names = namesOf(Object.assign({}, t, { shown: res.shown }));
    [0.45, 0.3, 0.2, 0.15, 0.1].forEach((z) => {
      const plan = Core.farNames(names, z);
      const boxes = nameBoxes(names, plan, z);
      boxes.forEach((p, i) => boxes.slice(i + 1).forEach((q) => assert.ok(!nameOverlap(p, q), mode + (folded ? ' folded' : '') + ' at ' + z + ': ' + p[4] + ' covers ' + q[4])));
      const root = names.find((n) => n.root);
      assert.deepStrictEqual(plan.get(root.id), { size: 0, dx: -root.sizes[0][0] / 2, dy: -root.sizes[0][1] / 2 }, mode);
      assert.ok(boxes.length === names.length, mode + (folded ? ' folded' : '') + ' at ' + z + ': ' + (names.length - boxes.length) + ' left out');
      assert.deepStrictEqual([...Core.farNames(names, z)], [...plan], mode + ': the same plan twice');
    });
  }));
});
