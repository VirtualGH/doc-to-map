/* doc-to-map exports: the map as Markdown, OPML, JSON Canvas, Mermaid or JSON. Pure functions,
   no DOM: the page passes what only it knows (the words in the map's language, the colours, the
   layout in use). Tested with node --test. */
const Export = (() => {
  'use strict';
  const CoreRef = typeof Core !== 'undefined' ? Core : require('./core.js');
  const StudyRef = typeof Study !== 'undefined' ? Study : require('./study.js');
  const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

  const WORDS = {
    notes: 'Your notes',
    question: 'Q',
    answer: 'A',
    whatsInside: (label) => 'What’s inside “' + label + '”?',
    linkOut: { relates: 'relates to', 'depends-on': 'depends on', blocks: 'blocks', contradicts: 'contradicts', 'example-of': 'is an example of', supports: 'supports' }
  };
  const UNDIRECTED = ['relates', 'contradicts'];

  // The tree in document order: root, byId, kids.
  function index(data) {
    const byId = new Map(), kids = new Map();
    let root = null;
    data.nodes.forEach((n) => { byId.set(n.id, n); kids.set(n.id, []); });
    data.nodes.forEach((n) => {
      if (n.parent == null) { if (!root) root = n; } else if (kids.has(n.parent)) kids.get(n.parent).push(n);
    });
    return { root, byId, kids };
  }

  const typeOf = (l) => l.type || 'relates';
  const words = (opts) => Object.assign({}, WORDS, (opts && opts.words) || {});
  // Paragraphs, one line each: a $$ formula over several lines stays whole, on one line.
  const paras = (text) => CoreRef.paras(text).map((p) => p.replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean);

  // A code block as a Markdown fenced block (one entry, over several lines): the fence is longer
  // than any run of backticks in the code. code_fence in dtm.py.
  function fence(b) {
    const runs = String(b.text).match(/`+/g) || [];
    const f = '`'.repeat(Math.max(3, ...runs.map((r) => r.length + 1)));
    return f + (b.lang || '') + '\n' + b.text + '\n' + f;
  }
  const codeOf = (n) => (n.code || []).filter((b) => b && b.text);

  // A node's details as lines of text: text, code, facts, list, notes and the links that go out
  // of it. A code block is one entry over several lines: fenced in Markdown, as it is otherwise.
  function details(n, t, data, w, md, noLinks) {
    const out = [];
    if (n.text) out.push(...paras(n.text));
    codeOf(n).forEach((b) => out.push(md ? fence(b) : b.text));
    (n.facts || []).forEach(([k, v]) => out.push(md ? '**' + k + ':** ' + v : k + ': ' + v));
    (n.list || []).forEach((x) => out.push('- ' + x));
    if (n.notes) out.push((md ? '*' + w.notes + ':* ' : w.notes + ': ') + paras(n.notes).join(' '));
    if (!noLinks) (data.links || []).filter((l) => l.from === n.id && t.byId.has(l.to)).forEach((l) => {
      const to = t.byId.get(l.to).label;
      const phrase = (w.linkOut && w.linkOut[typeOf(l)]) || typeOf(l);
      out.push('→ ' + (l.suggested ? '? ' : '') + phrase + ' ' + (md ? '*' + to + '*' : to) + (l.label ? ' · ' + l.label : ''));
    });
    return out;
  }

  // Lines as Markdown blocks: a blank line between paragraphs, none between list items.
  function blocks(lines) {
    const out = [];
    let inList = false;
    lines.forEach((l) => {
      const item = l.startsWith('- ');
      if (out.length && !(item && inList)) out.push('');
      out.push(l);
      inList = item;
    });
    return out;
  }

  // ---------------------------------------------------------------- Markdown

  // A document to read: headings down to level 6, then nested bullets. Under each node its text,
  // facts, list, notes, links and Claude's questions. Markmap and Obsidian show it.
  function markdown(data, opts) {
    const w = words(opts), t = index(data), meta = data.meta || {};
    const out = [];
    const walk = (n, depth) => {
      const lines = details(n, t, data, w, true)
        .concat((n.quiz || []).map(([q, a]) => '**' + w.question + ':** ' + q + ' **' + w.answer + ':** ' + a));
      if (depth < 6) {
        if (out.length) out.push('');
        out.push('#'.repeat(depth + 1) + ' ' + n.label);
        if (depth === 0 && meta.subtitle) out.push('', '*' + meta.subtitle + '*');
        if (lines.length) out.push('', ...blocks(lines));
      } else {
        const pad = '  '.repeat(depth - 6);
        if (depth === 6 && out[out.length - 1] !== '' && !/^\s*- /.test(out[out.length - 1])) out.push('');
        out.push(pad + '- **' + n.label + '**');
        lines.forEach((l) => out.push(pad + '  ' + (l.startsWith('- ') ? l : '- ' + l).split('\n').join('\n' + pad + '    ')));
      }
      t.kids.get(n.id).forEach((c) => walk(c, depth + 1));
    };
    walk(t.root, 0);
    return out.join('\n') + '\n';
  }

  // An item and what's below it as a map of its own, with the links inside it and without the
  // user's notes: what a quiz may see.
  function branch(data, id) {
    const t = index(data), nodes = [], ids = new Set();
    const walk = (n, parent) => {
      const { notes, ...rest } = n;
      nodes.push(Object.assign(rest, { parent }));
      ids.add(n.id);
      t.kids.get(n.id).forEach((c) => walk(c, n.id));
    };
    walk(t.byId.get(id), null);
    return { meta: {}, nodes, links: (data.links || []).filter((l) => ids.has(l.from) && ids.has(l.to)) };
  }

  // ---------------------------------------------------------------- OPML

  const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/\r?\n/g, '&#10;').replace(/\t/g, '&#9;');

  // OPML 2.0: outliners and most mind-map apps open it. The note holds the details.
  function opml(data, opts) {
    opts = opts || {};
    const w = words(opts), t = index(data), meta = data.meta || {};
    const now = opts.now || new Date();
    const out = ['<?xml version="1.0" encoding="UTF-8"?>', '<opml version="2.0">', '  <head>',
      '    <title>' + xml(meta.title || t.root.label) + '</title>',
      '    <dateModified>' + now.toUTCString() + '</dateModified>', '  </head>', '  <body>'];
    const walk = (n, depth) => {
      const pad = '  '.repeat(depth + 2);
      const note = details(n, t, data, w, false).join('\n');
      const attrs = 'text="' + xml(n.label) + '"' + (note ? ' _note="' + xml(note) + '"' : '');
      const kids = t.kids.get(n.id);
      if (!kids.length) { out.push(pad + '<outline ' + attrs + '/>'); return; }
      out.push(pad + '<outline ' + attrs + '>');
      kids.forEach((c) => walk(c, depth + 1));
      out.push(pad + '</outline>');
    };
    walk(t.root, 0);
    out.push('  </body>', '</opml>');
    return out.join('\n') + '\n';
  }

  // ---------------------------------------------------------------- Mermaid

  // The same text as to_mermaid in dtm.py (tests/fixtures/mermaid.md checks both).
  const TONE_MARK = { done: '✅', partial: '🟡', todo: '⬜', open: '❓', parked: '⏸️', closed: '☑️', risk: '⚠️', blocked: '⛔' };

  function mermaidLabel(s) {
    s = String(s).replace(/[()[\]{}]/g, ' ').replace(/:{2,}/g, ':').replace(/\s+/g, ' ').trim().replace(/^-+/, '').trim();
    return s || '·';
  }

  function mermaid(data) {
    const meta = data.meta || {}, statuses = (data.preset && data.preset.statuses) || {};
    const t = index(data);
    const names = (meta.sources || []).map((s) => s.name).join(', ') || 'Claude\'s own knowledge, no source document';
    const out = ['Source: ' + names + ' · ' + (meta.built || '')];
    if (meta.focus) out.push(meta.focus);
    out.push('', '```mermaid', 'mindmap');
    const walk = (n, depth) => {
      const label = mermaidLabel(n.label);
      if (depth === 0) out.push('  root((' + label + '))');
      else {
        const tone = (statuses[n.status] || {}).tone;
        const mark = n.status ? (TONE_MARK[tone] || '') + ' ' : '';
        out.push('  '.repeat(depth + 1) + mark + label);
      }
      t.kids.get(n.id).forEach((c) => walk(c, depth + 1));
    };
    walk(t.root, 0);
    out.push('```');
    return out.join('\n') + '\n';
  }

  // ---------------------------------------------------------------- JSON Canvas

  // A card's text and size in Obsidian: the label in bold (a heading for the root), then the
  // details (not the links: they're edges). The size is an estimate from the text (Obsidian
  // scrolls a card that's too small).
  function card(n, t, data, w, depth) {
    const lines = details(n, t, data, w, true, true);
    const head = depth === 0 ? '## ' + n.label : '**' + n.label + '**';
    const text = blocks([head].concat(lines)).join('\n');
    const width = lines.length ? (depth === 0 ? 400 : 320) : Math.max(140, Math.min(320, Math.round(n.label.length * 9.5 + 48)));
    const per = (width - 40) / 8.5;
    const rows = (s, h) => Math.max(1, Math.ceil(s.length / per)) * h;
    let height = 30 + rows(n.label, depth === 0 ? 34 : 26);
    lines.forEach((l) => { height += l.split('\n').reduce((h, x) => h + rows(x, 24), 0) + (l.startsWith('- ') ? 0 : 8); });
    return { text, width, height: Math.round(height / 10) * 10 };
  }

  const SIDE_BACK = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' };

  // The side of box a that faces box b.
  function facing(a, b) {
    const dx = (b.x + b.width / 2) - (a.x + a.width / 2), dy = (b.y + b.height / 2) - (a.y + a.height / 2);
    if (Math.abs(dx) * 0.6 >= Math.abs(dy)) return dx >= 0 ? 'right' : 'left';
    return dy >= 0 ? 'bottom' : 'top';
  }

  // JSON Canvas 1.0 (Obsidian): every item as a text card, laid out by the map's own layout
  // (Two sides or All around, with the branches' pinned angles) with every item open, the tree
  // as edges, and the links as labelled edges. opts.colours: the 9 branch colours as #rrggbb.
  function canvas(data, opts) {
    opts = opts || {};
    const w = words(opts), t = index(data);
    const tree = CoreRef.buildTree(data);
    const cards = new Map();
    tree.nodes.forEach((n) => {
      n.open = true;
      n.ox = 0;
      n.oy = 0;
      const c = card(n.raw, t, data, w, n.depth);
      cards.set(n.id, c);
      n.w = c.width;
      n.h = c.height;
    });
    CoreRef.layout(tree, false, CoreRef.layoutOptions(data.view));
    const colours = opts.colours || [];
    const box = new Map();
    const nodes = tree.nodes.map((n) => {
      const c = cards.get(n.id);
      const b = { id: n.id, type: 'text', text: c.text, x: Math.round(n.tx), y: Math.round(n.ty - n.h / 2), width: c.width, height: c.height };
      if (n.depth > 0 && colours[n.color - 1]) b.color = colours[n.color - 1];
      box.set(n.id, b);
      return b;
    });
    const edges = [];
    tree.nodes.forEach((n) => {
      if (!n.parent) return;
      const p = box.get(n.parent.id), c = box.get(n.id);
      let fromSide, toSide;
      if (n.depth === 1) { fromSide = facing(p, c); toSide = facing(c, p); }
      else if (n.parent.grow === 'up' || n.parent.grow === 'down') {
        fromSide = n.parent.grow === 'down' ? 'bottom' : 'top';
        // An org chart's row: into the child's top. A list: into its side.
        toSide = n.listed === false ? SIDE_BACK[fromSide] : n.dir === 'left' ? 'right' : 'left';
      } else {
        fromSide = n.parent.grow === 'left' ? 'left' : 'right';
        toSide = SIDE_BACK[fromSide];
      }
      const e = { id: 'e-' + n.id, fromNode: n.parent.id, fromSide, toNode: n.id, toSide, toEnd: 'none' };
      if (c.color) e.color = c.color;
      edges.push(e);
    });
    (data.links || []).forEach((l) => {
      const a = box.get(l.from), b = box.get(l.to);
      if (!a || !b) return;
      const phrase = (w.linkOut && w.linkOut[typeOf(l)]) || typeOf(l);
      const e = { id: 'l-' + l.id, fromNode: l.from, fromSide: facing(a, b), toNode: l.to, toSide: facing(b, a),
        label: (l.suggested ? '? ' : '') + phrase + (l.label ? ' · ' + l.label : '') };
      if (UNDIRECTED.includes(typeOf(l))) e.toEnd = 'none';
      if (typeOf(l) === 'contradicts') e.color = '1';
      edges.push(e);
    });
    return JSON.stringify({ nodes, edges }, null, '\t') + '\n';
  }

  // ---------------------------------------------------------------- Anki

  // Flashcards for Anki (File > Import): tab-separated, with Anki's own header lines. Every card of
  // every item (study mode shows one per item and session; Anki schedules them all). Front: the
  // path in small type, then the question. Tags: the map's title and the item's branch, plus its
  // own tags. The guid stays the same for the same card, so importing again updates the notes.
  function anki(data, opts) {
    const w = words(opts), t = StudyRef.index(data), meta = data.meta || {};
    const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    // Formulas in Anki's own delimiters, \(...\) and \[...\], which its MathJax shows.
    const html = (s) => CoreRef.splitMath(s).map((p) => (p.code !== undefined ? '<code>' + esc(p.code) + '</code>'
      : p.tex === undefined ? esc(p.text) : p.display ? '\\[' + esc(p.tex) + '\\]' : '\\(' + esc(p.tex) + '\\)')).join('');
    // A code block keeps its lines and tabs inside the one-line field.
    const pre = (b) => '<pre><code>' + esc(b.text).replace(/\t/g, '&#9;').replace(/\r?\n/g, '<br>') + '</code></pre>';
    const field = (s) => s.replace(/[\t\r\n]+/g, ' ');
    const tag = (s) => String(s).trim().replace(/\s+/g, '_').replace(/"/g, '');
    const title = meta.title || t.root.label;
    const out = ['#separator:tab', '#html:true', '#notetype:Basic', '#deck:' + field(title),
      '#tags column:3', '#guid column:4'];
    StudyRef.items(data, null).forEach((id) => {
      const n = t.byId.get(id), path = StudyRef.path(t, n);
      const branch = path.length > 1 ? path[1] : n.label;
      const tags = [tag(title), tag(branch)].concat((n.tags || []).map(tag)).filter((x, i, a) => x && a.indexOf(x) === i);
      StudyRef.cards(t, n).forEach((c) => {
        const front = (path.length ? '<small>' + path.map(html).join(' › ') + '</small><br>' : '') +
          html(c.kind === 'kids' ? w.whatsInside(c.front) : c.front);
        const b = c.back, parts = [];
        if (b.text) parts.push(paras(b.text).map(html).join('<br><br>'));
        if (b.code) parts.push(...codeOf(b).map(pre));
        if (b.facts && b.facts.length) parts.push(b.facts.map(([k, v]) => '<b>' + html(k) + ':</b> ' + html(v)).join('<br>'));
        if (b.list && b.list.length) parts.push('<ul>' + b.list.map((x) => '<li>' + html(x) + '</li>').join('') + '</ul>');
        if (b.kids) parts.push('<ul>' + b.kids.map((x) => '<li>' + html(x) + '</li>').join('') + '</ul>');
        out.push([front, parts.join('<br>'), tags.join(' '), 'dtm-' + (meta.id || 'map') + '-' + id + '-' + c.key].map(field).join('\t'));
      });
    });
    return out.join('\n') + '\n';
  }

  // ---------------------------------------------------------------- JSON

  const json = (data) => JSON.stringify(data, null, 1) + '\n';

  // The formats, in menu order: [id, file extension, media type, function].
  const FORMATS = [
    ['markdown', '.md', 'text/markdown', markdown],
    ['opml', '.opml', 'text/x-opml', opml],
    ['canvas', '.canvas', 'application/json', canvas],
    ['mermaid', '.mermaid.md', 'text/markdown', mermaid],
    ['anki', '.anki.txt', 'text/plain', anki],
    ['json', '.json', 'application/json', json]
  ];

  return { markdown, branch, opml, mermaid, canvas, anki, json, FORMATS, own };
})();

if (typeof module === 'object' && module.exports) module.exports = Export;
