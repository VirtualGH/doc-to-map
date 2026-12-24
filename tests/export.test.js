// Tests for the exports (export.js). Run from the repo root: node --test "tests/*.test.js"
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const Export = require('../plugins/doc-to-map/skills/doc-to-map/page/export.js');

const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');

function map(extra) {
  return Object.assign({
    format: 'doc-to-map', version: 1,
    meta: { id: 'm1', title: 'Map', subtitle: 'Notes · week 1', lang: 'en', sources: [{ id: 's1', name: 'a.md', type: 'md' }], built: '2026-12-09' },
    preset: { id: 'generic', name: 'Generic', kinds: { topic: {} }, statuses: { todo: { label: 'To do', tone: 'todo' } } },
    nodes: [
      { id: 'r', parent: null, label: 'Root', text: 'The whole thing.' },
      { id: 'a', parent: 'r', label: 'A & <b>', side: 'right', color: 1, text: 'First line.\nSecond "line".', facts: [['Rate', '5 %']], list: ['one', 'two'], notes: 'Mine.' },
      { id: 'a1', parent: 'a', label: 'A1' },
      { id: 'b', parent: 'r', label: 'B', side: 'left', color: 2 },
      { id: 'b1', parent: 'b', label: 'B1', closed: true },
      { id: 'b1x', parent: 'b1', label: 'B1x' }
    ],
    links: [
      { id: 'l1', from: 'a1', to: 'b1', type: 'depends-on', label: 'needs it' },
      { id: 'l2', from: 'b', to: 'a', type: 'contradicts', suggested: true }
    ]
  }, extra || {});
}

test('Mermaid gives the same text as build.py --mermaid', () => {
  const data = JSON.parse(fixture('mermaid.json'));
  assert.strictEqual(Export.mermaid(data), fixture('mermaid.md'));
});

test('Markdown: headings, the details under each, links going out, folded items too', () => {
  const md = Export.markdown(map());
  assert.strictEqual(md, [
    '# Root', '', '*Notes · week 1*', '', 'The whole thing.', '',
    '## A & <b>', '', 'First line.', '', 'Second "line".', '', '**Rate:** 5 %', '', '- one', '- two', '', '*Your notes:* Mine.', '',
    '### A1', '', '→ depends on *B1* · needs it', '',
    '## B', '', '→ ? contradicts *A & <b>*', '',
    '### B1', '',
    '#### B1x', ''
  ].join('\n'));
});

test('Markdown: below level 6, nested bullets with their details', () => {
  const nodes = [{ id: 'n0', parent: null, label: 'L0' }];
  for (let i = 1; i <= 7; i++) nodes.push({ id: 'n' + i, parent: 'n' + (i - 1), label: 'L' + i, text: i === 7 ? 'Deep.' : undefined });
  const md = Export.markdown(map({ nodes, links: [] }));
  assert.match(md, /###### L5\n\n- \*\*L6\*\*\n  - \*\*L7\*\*\n    - Deep\.\n$/);
});

test('OPML: escaped attributes, the details in the note, the words in the map’s language', () => {
  const out = Export.opml(map(), { now: new Date(Date.UTC(2026, 11, 9, 10)), words: { notes: 'Le tue note', linkOut: { 'depends-on': 'dipende da', contradicts: 'contraddice' } } });
  assert.match(out, /^<\?xml version="1.0" encoding="UTF-8"\?>\n<opml version="2.0">/);
  assert.match(out, /<dateModified>Wed, 09 Dec 2026 10:00:00 GMT<\/dateModified>/);
  assert.match(out, /<outline text="A &amp; &lt;b&gt;" _note="First line\.&#10;Second &quot;line&quot;\.&#10;Rate: 5 %&#10;- one&#10;- two&#10;Le tue note: Mine\.">/);
  assert.match(out, /<outline text="A1" _note="→ dipende da B1 · needs it"\/>/);
  assert.match(out, /<outline text="B1">\n\s+<outline text="B1x"\/>\n\s+<\/outline>/, 'folded items are exported too');
  const opened = out.split('\n').filter((l) => /<outline [^/]*>$/.test(l)).length, closed = out.split('\n').filter((l) => /<\/outline>/.test(l)).length;
  assert.strictEqual(opened, closed);
});

test('JSON Canvas: every item as a card, no overlaps, tree and link edges, colours', () => {
  const colours = ['#111111', '#222222', '#333333', '#444444', '#555555', '#666666', '#777777', '#888888', '#999999'];
  for (const layout of ['sides', 'around']) {
    const data = map({ view: { layout } });
    const c = JSON.parse(Export.canvas(data, { colours }));
    assert.deepStrictEqual(c.nodes.map((n) => n.id), ['r', 'a', 'a1', 'b', 'b1', 'b1x'], layout + ': every item, folded ones too');
    c.nodes.forEach((n) => {
      assert.strictEqual(n.type, 'text');
      ['x', 'y', 'width', 'height'].forEach((k) => assert.ok(Number.isInteger(n[k]), layout + ' ' + n.id + '.' + k));
    });
    for (let i = 0; i < c.nodes.length; i++) {
      for (let j = i + 1; j < c.nodes.length; j++) {
        const p = c.nodes[i], q = c.nodes[j];
        const apart = p.x + p.width <= q.x || q.x + q.width <= p.x || p.y + p.height <= q.y || q.y + q.height <= p.y;
        assert.ok(apart, layout + ': ' + p.id + ' and ' + q.id + ' overlap');
      }
    }
    const node = (id) => c.nodes.find((n) => n.id === id);
    assert.strictEqual(node('r').text, '## Root\n\nThe whole thing.');
    assert.strictEqual(node('a').text, '**A & <b>**\n\nFirst line.\n\nSecond "line".\n\n**Rate:** 5 %\n\n- one\n- two\n\n*Your notes:* Mine.');
    assert.ok(!node('a1').text.includes('→'), 'links are edges, not text');
    assert.strictEqual(node('r').color, undefined);
    assert.strictEqual(node('a1').color, '#111111', 'an item takes its branch’s colour');
    assert.strictEqual(node('b').color, '#222222');
    const edge = (id) => c.edges.find((e) => e.id === id);
    const sides = ['left', 'right', 'top', 'bottom'];
    c.edges.forEach((e) => assert.ok(sides.includes(e.fromSide) && sides.includes(e.toSide), layout + ' ' + e.id));
    assert.deepStrictEqual([edge('e-a1').fromNode, edge('e-a1').toNode, edge('e-a1').toEnd], ['a', 'a1', 'none']);
    assert.strictEqual(edge('l-l1').label, 'depends on · needs it');
    assert.strictEqual(edge('l-l1').toEnd, undefined, 'a directed link keeps the arrow');
    assert.deepStrictEqual([edge('l-l2').label, edge('l-l2').color, edge('l-l2').toEnd], ['? contradicts', '1', 'none']);
    if (layout === 'sides') {
      assert.deepStrictEqual([edge('e-a1').fromSide, edge('e-a1').toSide], ['right', 'left']);
      assert.deepStrictEqual([edge('e-b1').fromSide, edge('e-b1').toSide], ['left', 'right']);
      assert.deepStrictEqual([edge('e-a').fromSide, edge('e-b').fromSide], ['right', 'left']);
    }
  }
});

test('JSON is the data as it is; FORMATS lists every export once', () => {
  const data = map();
  assert.deepStrictEqual(JSON.parse(Export.json(data)), data);
  assert.deepStrictEqual(Export.FORMATS.map((f) => f[0]), ['markdown', 'opml', 'canvas', 'mermaid', 'anki', 'json']);
  assert.ok(Export.FORMATS.every((f) => typeof f[3] === 'function' && f[1].startsWith('.')));
});

test('formulas: Anki gets its own \\( \\) and \\[ \\]; Markdown keeps a $$ formula whole, on one line', () => {
  const d = map({
    nodes: [
      { id: 'r', parent: null, label: 'Root' },
      { id: 'a', parent: 'r', label: 'Area $\\pi r^2$', text: 'From $5 to $10.\n$$\n\\int_0^1 x\\,dx\n$$', quiz: [['Is $a<b$?', '$$a^2$$']] }
    ],
    links: []
  });
  const anki = Export.anki(d, {});
  assert.ok(anki.includes('Is \\(a&lt;b\\)?\t\\[a^2\\]'), anki);
  assert.ok(anki.includes('Area \\(\\pi r^2\\)'), anki);
  assert.ok(anki.includes('From $5 to $10.<br><br>\\[\\int_0^1 x\\,dx\\]'), anki);
  const md = Export.markdown(d, {});
  assert.ok(md.includes('## Area $\\pi r^2$'), md);
  assert.ok(md.includes('\n$$ \\int_0^1 x\\,dx $$\n'), md);
});

test('code: fenced in Markdown and Canvas, as it is in OPML, <pre> in Anki; `inline code` too', () => {
  const block = { lang: 'rust', text: 'fn main() {\n\tprintln!("<hi> ```");\n}' };
  const d = map({
    nodes: [
      { id: 'r', parent: null, label: 'Root' },
      { id: 'a', parent: 'r', label: 'Main', text: 'Starts at `main`.', code: [block] }
    ],
    links: []
  });
  const md = Export.markdown(d, {});
  assert.ok(md.includes('Starts at `main`.\n\n````rust\nfn main() {\n\tprintln!("<hi> ```");\n}\n````\n'), md);
  const deep = [{ id: 'n0', parent: null, label: 'L0' }];
  for (let i = 1; i <= 6; i++) deep.push({ id: 'n' + i, parent: 'n' + (i - 1), label: 'L' + i, code: i === 6 ? [{ lang: '', text: 'a\nb' }] : undefined });
  assert.match(Export.markdown(map({ nodes: deep, links: [] })), /- \*\*L6\*\*\n  - ```\n    a\n    b\n    ```\n$/, 'inside a bullet, indented');
  assert.match(Export.opml(d, {}), /_note="Starts at `main`\.&#10;fn main\(\) \{&#10;&#9;println!\(&quot;&lt;hi&gt; ```&quot;\);&#10;\}"/);
  const canvas = JSON.parse(Export.canvas(d, {}));
  assert.ok(canvas.nodes.find((n) => n.id === 'a').text.includes('````rust\nfn main()'));
  const anki = Export.anki(d, {});
  assert.ok(anki.includes('Starts at <code>main</code>.<br><pre><code>fn main() {<br>&#9;println!(&quot;&lt;hi&gt; ```&quot;);<br>}</code></pre>'), anki);
  assert.strictEqual(anki.trim().split('\n').length, 7, 'one line per card, after the 6 header lines');
});

test('a branch on its own: its items and the links inside it, never the notes', () => {
  const d = map(), before = JSON.stringify(d);
  d.links.push({ id: 'l3', from: 'b', to: 'b1x', type: 'supports' });
  const b = Export.branch(d, 'b');
  assert.deepStrictEqual(b.nodes.map((n) => [n.id, n.parent]), [['b', null], ['b1', 'b'], ['b1x', 'b1']]);
  assert.deepStrictEqual(b.links.map((l) => l.id), ['l3']);
  const md = Export.markdown(Export.branch(d, 'a'));
  assert.match(md, /^# A & <b>\n\nFirst line\./);
  assert.match(md, /\n## A1\n/);
  assert.doesNotMatch(md, /Mine|Notes|Root|B1/);
  d.links.pop();
  assert.strictEqual(JSON.stringify(d), before, 'the map is unchanged');
});
