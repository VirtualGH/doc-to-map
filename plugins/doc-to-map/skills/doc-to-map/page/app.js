/* doc-to-map page: draws the map from its data (#dtm-data), lets the user edit it, and saves the
   page with the new data. Every edit goes through Edit (edit.js), so it's checked and undoable. */
(() => {
  'use strict';
  // A clean copy of the page's static parts, taken before anything below changes the page.
  // Saving joins them with the new data, so nothing drawn here (or injected by a browser
  // extension) ends up in the file.
  const PARTS = (() => {
    const script = document.currentScript, style = document.getElementById('dtm-style');
    const app = document.querySelector('.app'), charset = document.querySelector('meta[charset]');
    const presets = document.getElementById('dtm-presets');
    if (!script || !style || !app) return null;
    const html = document.documentElement;
    const comment = Array.from(html.childNodes).concat(Array.from(document.head ? document.head.childNodes : []))
      .find((x) => x.nodeType === 8 && x.data.indexOf('doc-to-map') >= 0);
    return {
      lang: html.getAttribute('lang') || 'en',
      charset: charset ? charset.outerHTML : '<meta charset="utf-8">',
      comment: comment ? comment.data : '',
      metas: ['viewport', 'generator'].map((name) => document.querySelector('meta[name="' + name + '"]'))
        .filter(Boolean).map((m) => m.outerHTML),
      style: style.outerHTML,
      body: app.outerHTML,
      presets: presets ? presets.outerHTML : '',
      script: script.outerHTML
    };
  })();

  // Study mode is off for now (the user is rethinking how to use it, 2026-12-15): no Study
  // button, no Study this or Your answers in the panel, no graded message, no help entry.
  // `?study` at the end of the page's address turns it on. Its code and tests stay as they are.
  const STUDY_ON = /(?:^|[?&])study(?:[=&]|$)/.test(location.search);

  // The theme: kept by this browser for every map, never in the file, so switching it doesn't
  // make unsaved changes. Auto follows the system (more contrast, then dark or light).
  const THEMES = ['auto', 'light', 'dark', 'contrast', 'blueprint'];
  const THEME_KEY = 'doc-to-map:theme';
  const query = (q) => (window.matchMedia ? window.matchMedia(q) : null);
  let themeChoice = 'auto';
  let popWin = null; // the panel's own window, when it is popped out (popOut below)
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (THEMES.includes(saved)) themeChoice = saved;
  } catch (e) { /* no storage: Auto */ }
  function applyTheme() {
    const on = (q) => { const m = query(q); return !!(m && m.matches); };
    const theme = themeChoice !== 'auto' ? themeChoice
      : on('(prefers-contrast: more)') ? 'contrast' : on('(prefers-color-scheme: dark)') ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', theme);
    if (popWin && !popWin.closed) popWin.document.documentElement.setAttribute('data-theme', theme);
  }
  applyTheme();
  ['(prefers-contrast: more)', '(prefers-color-scheme: dark)'].forEach((q) => {
    const m = query(q);
    if (m && m.addEventListener) m.addEventListener('change', () => { if (themeChoice === 'auto') applyTheme(); });
  });

  const FILE = JSON.parse(document.getElementById('dtm-data').textContent);
  const META = FILE.meta || {};
  // The map's preset can change in the page (the Preset menu), so these follow data.preset:
  // render() sets them again. CATALOGUE is every preset, as the page embeds them.
  let PRESET = FILE.preset || {};
  let KINDS = PRESET.kinds || {};
  let STATUSES = PRESET.statuses || {};
  let CATALOGUE = {};
  try { CATALOGUE = JSON.parse((document.getElementById('dtm-presets') || {}).textContent || '{}') || {}; } catch (e) { /* none */ }
  function usePreset(p) {
    PRESET = p || {};
    KINDS = PRESET.kinds || {};
    STATUSES = PRESET.statuses || {};
  }
  const REPO = 'https://github.com/VirtualGH/doc-to-map';
  const T = I18N.strings(META.lang);
  // The template's fixed text, in the page's language. PARTS was taken first, so the saved file
  // keeps the template as it is.
  document.querySelectorAll('[data-t]').forEach((e) => { e.textContent = T[e.dataset.t]; });
  [['data-t-title', 'title'], ['data-t-aria', 'aria-label'], ['data-t-placeholder', 'placeholder']].forEach(([attr, to]) => {
    document.querySelectorAll('[' + attr + ']').forEach((e) => e.setAttribute(to, T[e.getAttribute(attr)]));
  });

  const $ = (id) => document.getElementById(id);
  const stage = $('stage'), mapEl = $('map'), panel = $('panel'), toast = $('toast');
  const treeEdges = $('treeEdges'), linkEdges = $('linkEdges');
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const CORNER = 16, PAD = 20, NARROW = 820;
  const reduced = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
  const HERE = (META.id || META.title || '') + ':' + location.pathname;
  const DRAFT_KEY = 'doc-to-map:draft:' + HERE;
  const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }

  // Formulas ($...$ and $$...$$, split by Core.splitMath) show as math when the map carries
  // KaTeX: build.py embeds it only in maps that have a formula. Without it they show as written.
  // `Code` in backticks shows as code. typeset() does both in the text under an element; form
  // fields and code keep their text.
  const KATEX = typeof katex === 'object' && katex && typeof katex.render === 'function' ? katex : null;
  const NO_MATH = 'input, textarea, select, option, script, style, code, pre, .katex';
  function typeset(root) {
    if (!root) return root;
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const found = [];
    for (let t = walk.nextNode(); t; t = walk.nextNode()) {
      if (/[$`]/.test(t.nodeValue) && !t.parentElement.closest(NO_MATH)) found.push(t);
    }
    found.forEach((t) => {
      const parts = Core.splitMath(t.nodeValue);
      if (parts.length === 1 && parts[0].text === t.nodeValue) return;
      t.replaceWith(...parts.map((p) => (p.code !== undefined ? el('code', 'ic', p.code) : p.tex === undefined ? p.text : mathEl(p))));
    });
    return root;
  }

  // An item's code blocks: each with its language (and "Example" on an example item), a Copy
  // button, and its code coloured by Core.highlight. The code scrolls sideways, never wraps.
  const LANG_NAMES = { rust: 'Rust', rs: 'Rust', python: 'Python', py: 'Python', javascript: 'JavaScript', js: 'JavaScript',
    typescript: 'TypeScript', ts: 'TypeScript', go: 'Go', c: 'C', cpp: 'C++', 'c++': 'C++', java: 'Java', kotlin: 'Kotlin',
    cs: 'C#', csharp: 'C#', swift: 'Swift', sh: 'Shell', bash: 'Bash', shell: 'Shell', console: 'Terminal', toml: 'TOML',
    yaml: 'YAML', yml: 'YAML', json: 'JSON', sql: 'SQL', html: 'HTML', css: 'CSS', text: '', txt: '', plain: '' };
  function codeBlocks(r, print) {
    const example = r.kind === 'example' && kindOf(r);
    return (r.code || []).filter((b) => b && b.text).map((b) => {
      const lang = String(b.lang || '').toLowerCase();
      const fig = el('figure', 'code' + (example ? ' example' : ''));
      fig.dataset.lang = lang;
      const bar = el('figcaption', 'code-bar');
      const name = own(LANG_NAMES, lang) ? LANG_NAMES[lang] : lang;
      const what = [example ? example.label : '', name].filter(Boolean).join(' · ') || T.code;
      bar.append(el('span', 'code-lang', what));
      const pre = el('pre');
      const code = el('code');
      Core.highlight(b.text, lang).forEach(([cls, s]) => code.append(cls ? el('span', 'tk-' + cls, s) : s));
      pre.append(code);
      if (!print) {
        pre.tabIndex = 0; // a wide block scrolls with the keys
        pre.setAttribute('aria-label', what);
        const copy = button('code-copy', T.copyCode, () => copyCode(b.text, copy, pre));
        copy.setAttribute('aria-label', T.copyCode + ': ' + what);
        bar.append(copy);
      }
      fig.append(bar, pre);
      return fig;
    });
  }
  async function copyCode(text, btn, pre) {
    // The window the button is in: the panel can be in its own window (popOut), and only the
    // focused window may write to the clipboard.
    const win = (pre.ownerDocument && pre.ownerDocument.defaultView) || window;
    try {
      await win.navigator.clipboard.writeText(text);
      btn.textContent = T.copiedCode;
    } catch (e) {
      // No clipboard here (an old browser, or no permission): select the code to copy by hand.
      const range = pre.ownerDocument.createRange();
      range.selectNodeContents(pre);
      const s = win.getSelection();
      s.removeAllRanges();
      s.addRange(range);
      btn.textContent = T.selectedCode;
    }
    clearTimeout(btn.dtmTimer);
    btn.dtmTimer = setTimeout(() => { btn.textContent = T.copyCode; }, 1800);
  }
  function mathEl(p) {
    if (!KATEX) return p.src;
    const e = el('span', p.display ? 'math display' : 'math');
    try {
      KATEX.render(p.tex, e, { displayMode: p.display, throwOnError: false, strict: 'ignore', maxSize: 20, maxExpand: 500 });
    } catch (err) {
      e.textContent = p.src;
    }
    return e;
  }
  // A formula typed into a map without KaTeX: say once how to see it as math.
  let mathHinted = false;
  function mathHint(value) {
    if (KATEX || mathHinted || !Core.hasMath([].concat(value == null ? [] : value).flat().join('\n'))) return;
    mathHinted = true;
    message(T.mathLater);
  }
  function svgEl(tag, cls) {
    const e = document.createElementNS(SVG_NS, tag);
    if (cls) e.setAttribute('class', cls);
    return e;
  }
  function button(cls, text, onClick, field) {
    const b = el('button', cls, text);
    b.type = 'button';
    if (onClick) b.addEventListener('click', onClick);
    if (field) b.dataset.field = field;
    return b;
  }

  const statusOf = (r) => (own(STATUSES, r.status || '') ? r.status : null);
  const toneOf = (s) => (STATUSES[s] && STATUSES[s].tone) || 'todo';
  const kindOf = (r) => (r.kind && r.kind !== 'topic' && own(KINDS, r.kind) ? KINDS[r.kind] : null);
  const touched = (r) => r.origin === 'user' || !!(r.edited && r.edited.length);
  const has = (list, id) => Array.isArray(list) && list.includes(id);

  // What the last refresh did to a node, as the word on its tag: added, updated, moved,
  // check (needs the user's eye) or stale (no longer in the source).
  function changeOf(r) {
    if (r.stale) return 'stale';
    if (data.answered && has(data.answered.items, r.id)) return 'answer';
    const rf = data.refresh;
    if (!rf) return null;
    if ((rf.conflicts && rf.conflicts[r.id]) || has(rf.undone, r.id) || has(rf.rehomed, r.id)) return 'check';
    if (has(rf.added, r.id)) return 'added';
    if (rf.updated && rf.updated[r.id]) return 'updated';
    if (rf.moved && own(rf.moved, r.id)) return 'moved';
    return null;
  }

  // The map data. Edits never change it in place: each one makes new data and commits it.
  let data = FILE;
  let savedText = JSON.stringify(FILE); // the data the file holds, as opened or last saved
  let base = Edit.hash(savedText);
  let downloadedText = null;
  const history = new Edit.History(savedText, null);

  // Header, notice and title block
  const title = META.title || (FILE.nodes[0] && FILE.nodes[0].label) || '';
  $('heading').textContent = title;
  const sourceNames = (META.sources || []).map((s) => s.name);
  $('eyebrow').textContent = META.subtitle || [sourceNames.join(', '), META.built].filter(Boolean).join(' · ');
  if (META.topic) $('notice').textContent = T.topicNotice;
  const block = $('titleblock');
  [[T.blockMap, title], [T.blockSource, sourceNames.length ? sourceNames.join(', ') : T.claude], [T.blockBuilt, META.built || '']]
    .forEach(([k, v]) => block.append(el('span', '', k), el('b', '', v)));
  [$('heading'), $('eyebrow'), block].forEach(typeset);
  const keyLines = [];
  if (!META.topic && FILE.nodes.some((n) => n.origin === 'claude')) keyLines.push(el('span', '', T.claudeKey));
  const userKey = el('span', '', T.userKey);
  keyLines.push(userKey, el('span', '', T.hint));
  keyLines.forEach((line, i) => { line.className = i ? 'key' : 'hint'; block.append(line); });

  // ---------------------------------------------------------------- drawing

  let tree = null, root = null, nodes = [], items = [], links = [], shown = [];
  const recs = new Map();      // node id -> its elements, reused across edits
  const openState = new Map(); // node id -> open; the fold state isn't saved
  let selectedId = null, editing = false, copyText = null, helpOpen = false, changesOpen = false, askDelete = null;
  let asking = null;             // the id of the item whose Ask Claude form is open
  let quiz = null;               // the quiz in the panel (quiz.js), null when there is none
  let quizDrawn = null;          // what the panel shows of it: { of: the quiz, el }
  let quizSaved = null;          // the results saved for its item: { node, missed, known, all, file }
  let quizAsks = null;           // open under them: 'place' (the folder box), 'forget' (are you sure) or null
  let linking = null;            // the "+ Link" form: { from, to, type, label }
  let focusId = null, focusSet = null; // focus mode: the item in focus, and the nodes it keeps lit
  const byId = (id) => (tree && tree.byId.get(id)) || null;
  const layoutMode = () => Core.layoutName(data.view);
  const aroundMode = () => layoutMode() === 'around';
  const layoutPick = $('layoutPick');

  if (window.innerWidth < NARROW) {
    const rootId = (FILE.nodes.find((n) => n.parent == null) || {}).id;
    FILE.nodes.forEach((n) => { if (n.parent === rootId) openState.set(n.id, false); });
  }

  // Rebuilds the tree from the data. Elements are reused by node id, so focus, the fold state
  // and positions in flight carry over, and new nodes grow out of their parent.
  function render(animate, panelToo) {
    usePreset(data.preset);
    const prev = new Map(nodes.map((n) => [n.id, n]));
    tree = Core.buildTree(data);
    root = tree.root;
    nodes = tree.nodes;
    items = nodes.filter((n) => n.depth > 0);
    const v = data.view || {};
    const positions = Core.offsetsOf(v);
    layoutPick.value = layoutMode();
    nodes.forEach((n) => {
      if (n.depth > 0 && openState.has(n.id)) n.open = openState.get(n.id);
      const p = positions[n.id];
      if (Array.isArray(p)) { n.ox = Number(p[0]) || 0; n.oy = Number(p[1]) || 0; }
      const old = prev.get(n.id);
      if (old) { n.cx = old.cx; n.cy = old.cy; n.seen = old.seen; }
      drawNode(n);
    });
    recs.forEach((rec, id) => {
      if (tree.byId.has(id)) return;
      rec.wrap.remove();
      if (rec.path) rec.path.remove();
      recs.delete(id);
    });
    drawLinks();
    userKey.hidden = !nodes.some((n) => touched(n.raw));
    measure();
    buildChips();
    filter(animate);
    select(byId(selectedId) || root, false, panelToo);
    updateChangesButton();
  }

  function drawNode(n) {
    const r = n.raw;
    let rec = recs.get(n.id);
    if (!rec) {
      const wrap = el('div', 'node');
      const sel = button('sel');
      sel.tabIndex = -1;
      sel.addEventListener('click', () => {
        if (presenting) { presentTo(presenting.steps.indexOf(wrap.node.id)); return; }
        if (!pickTarget(wrap.node)) select(wrap.node, true);
      });
      // While the link form is open, a click picks the other end instead of selecting.
      sel.addEventListener('focus', () => { if (!linking && selectedId !== wrap.node.id) select(wrap.node, false); });
      sel.addEventListener('dblclick', () => { if (!presenting) startRename(wrap.node, false); });
      wrap.append(sel);
      stage.append(wrap);
      rec = { wrap, sel, tog: null, path: null };
      recs.set(n.id, rec);
    }
    const wrap = rec.wrap, sel = rec.sel;
    const cls = n.depth === 0 ? 'd0' : n.depth === 1 ? 'd1' : 'item' + (n.depth > 2 ? ' deep' : '');
    wrap.className = 'node ' + cls + (r.origin === 'claude' ? ' by-claude' : '') + (touched(r) ? ' touched' : '') +
      (r.stale ? ' stale' : '');
    if (n.depth) wrap.style.setProperty('--c', 'var(--b' + n.color + ')');
    else wrap.style.removeProperty('--c');
    const st = statusOf(r), kind = kindOf(r), change = changeOf(r);
    const tag = change ? el('span', 'ctag ' + change, T.tag[change]) : null;
    const asked = asksOn(n.id).length;
    const mark = asked ? el('span', 'ctag askmark', T.askTag) : null;
    if (n.depth === 0) {
      sel.replaceChildren(el('b', '', r.label));
      if (mark) sel.append(mark);
      if (tag) sel.append(tag);
    } else {
      const parts = [];
      if (st) parts.push(el('span', 'dot ' + toneOf(st)));
      if (kind && kind.badge) parts.push(el('span', 'badge', kind.badge));
      parts.push(el('span', '', r.label));
      if (r.code && r.code.length) parts.push(el('span', 'codemark', '</>'));
      if (mark) parts.push(mark);
      if (tag) parts.push(tag);
      sel.replaceChildren(...parts);
    }
    typeset(sel);
    sel.setAttribute('aria-label', [r.label, kind && kind.label, st && STATUSES[st].label, change && T.tag[change],
      asked && T.askMark, n.depth && r.code && r.code.length && T.hasCode].filter(Boolean).join(', '));
    const needTog = n.depth > 0 && n.kids.length > 0;
    if (needTog && !rec.tog) {
      rec.tog = button('tog', '', () => toggle(wrap.node));
      rec.tog.tabIndex = -1;
      wrap.append(rec.tog);
    } else if (!needTog && rec.tog) {
      rec.tog.remove();
      rec.tog = null;
    }
    if (n.parent && !rec.path) {
      rec.path = svgEl('path', 'tree');
      treeEdges.append(rec.path);
    } else if (!n.parent && rec.path) {
      rec.path.remove();
      rec.path = null;
    }
    if (rec.path) {
      rec.path.style.stroke = 'var(--b' + n.color + ')';
      rec.path.style.strokeWidth = n.depth === 1 ? '2' : n.depth === 2 ? '1.4' : '1';
    }
    n.el = wrap;
    n.sel = sel;
    n.tog = rec.tog;
    n.path = rec.path;
    n.hay = Core.hay(r);
    if (far) sel.title = r.label; else sel.removeAttribute('title');
    wrap.node = n;
  }

  // Each link: its line, a wider invisible line for the pointer, and its label.
  function drawLinks() {
    linkEdges.replaceChildren();
    links = (data.links || [])
      .filter((l) => tree.byId.has(l.from) && tree.byId.has(l.to) && l.from !== l.to)
      .map((l) => {
        const type = T.linkOut[l.type] ? l.type : 'relates';
        const o = { raw: l, id: l.id, type, from: tree.byId.get(l.from), to: tree.byId.get(l.to), hover: false };
        const kind = type + (l.suggested ? ' suggested' : '');
        o.path = svgEl('path', 'xlink ' + kind);
        if (!Edit.UNDIRECTED.includes(type)) o.path.setAttribute('marker-end', 'url(#arrow)');
        o.hit = svgEl('path', 'xhit');
        o.hit.addEventListener('pointerenter', () => { o.hover = true; linkState(o); });
        o.hit.addEventListener('pointerleave', () => { o.hover = false; linkState(o); });
        o.text = svgEl('text', 'xlabel ' + kind);
        o.text.setAttribute('text-anchor', 'middle');
        o.text.setAttribute('dominant-baseline', 'middle');
        linkEdges.append(o.path, o.hit, o.text);
        return o;
      });
  }

  // A link's label shows when either end is selected, when the link is in focus, or while the
  // pointer is on it. A contradiction always shows its ≠ mark; a suggestion's label starts with ?.
  function linkState(o) {
    const sel = byId(selectedId);
    const on = !!sel && (o.from === sel || o.to === sel);
    const lit = !!focusSet && focusSet.has(o.from) && focusSet.has(o.to);
    const show = on || lit || o.hover;
    o.path.classList.toggle('on', on);
    o.path.classList.toggle('hover', o.hover);
    o.text.classList.toggle('on', on || o.hover);
    const mark = o.type === 'contradicts' ? '≠' : o.raw.suggested && show ? '?' : '';
    o.text.textContent = [mark, show ? o.raw.label || '' : ''].filter(Boolean).join(' ');
  }

  function measure() {
    nodes.forEach((n) => { n.el.hidden = false; });
    nodes.forEach((n) => { n.w = n.el.offsetWidth; n.h = n.el.offsetHeight; });
    farSizes.clear(); // a font may have come in since: the names are measured again too
  }

  const view = { x: 0, y: 0, z: 1 };
  let bounds = { minX: 0, minY: 0, W: 1, H: 1 }, autoFit = true, raf = 0;

  function layout(animate) {
    updateLevels();
    nodes.forEach((n) => {
      if (n.tog) {
        n.tog.textContent = n.open ? '−' : String(n.kids.length);
        n.tog.setAttribute('aria-expanded', String(n.open));
        n.tog.setAttribute('aria-label', (n.open ? T.collapse : T.expand) + ' ' + n.raw.label + ', ' + T.items(n.kids.length));
      }
      const vis = Core.visible(n);
      if (vis && !n.seen && n.parent) { n.cx = n.parent.cx; n.cy = n.parent.cy; }
      n.seen = vis;
      n.el.hidden = !vis;
      if (n.path) n.path.style.display = vis ? '' : 'none';
    });
    const res = Core.layout(tree, window.innerWidth < NARROW, Core.layoutOptions(data.view));
    shown = res.shown;
    bounds = res.bounds;
    layoutStamp++;
    shown.forEach((n) => n.el.classList.toggle('left', n.depth > 0 && n.dir === 'left'));
    planLinks();
    if (autoFit) fit(); else applyView();
    renderOutline();

    cancelAnimationFrame(raf);
    if (!animate || reduced) {
      shown.forEach((n) => { n.cx = n.tx; n.cy = n.ty; });
      draw();
      return;
    }
    const from = shown.map((n) => [n.cx, n.cy]);
    const start = performance.now();
    const tick = (now) => {
      const t = Math.min(1, (now - start) / 240);
      const e = 1 - Math.pow(1 - t, 3);
      shown.forEach((n, i) => {
        n.cx = from[i][0] + (n.tx - from[i][0]) * e;
        n.cy = from[i][1] + (n.ty - from[i][1]) * e;
      });
      draw();
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
  }

  // All around: the middle of a branch's side that faces the root, where it is now.
  function facing(n) {
    if (n.grow === 'left') return [n.cx + n.w, n.cy];
    if (n.grow === 'down') return [n.cx + n.w / 2, n.cy - n.h / 2];
    if (n.grow === 'up') return [n.cx + n.w / 2, n.cy + n.h / 2];
    return [n.cx, n.cy];
  }
  const GROW = { right: [1, 0], left: [-1, 0], down: [0, 1], up: [0, -1] };

  // All around: a curve from the root's edge into the branch's facing side.
  function drawSpoke(n) {
    const p = n.parent;
    const [x2, y2] = facing(n);
    const px = p.cx + p.w / 2, py = p.cy;
    const len = Math.hypot(x2 - px, y2 - py) || 1;
    const ux = (x2 - px) / len, uy = (y2 - py) / len;
    const out = Math.min(Math.abs(ux) > 1e-6 ? p.w / 2 / Math.abs(ux) : Infinity, Math.abs(uy) > 1e-6 ? p.h / 2 / Math.abs(uy) : Infinity);
    const x1 = px + ux * out, y1 = py + uy * out;
    const k = Math.hypot(x2 - x1, y2 - y1) * 0.45;
    const g = GROW[n.grow] || GROW.right;
    n.path.setAttribute('d', 'M' + x1 + ' ' + y1 + ' C' + (x1 + ux * k) + ' ' + (y1 + uy * k) + ' ' +
      (x2 - g[0] * k) + ' ' + (y2 - g[1] * k) + ' ' + x2 + ' ' + y2);
  }

  // A list going up or down: a spine from the parent, then a short tick into the item.
  function drawSpine(n) {
    const p = n.parent, mirror = n.dir === 'left', down = n.grow === 'down';
    const sx = mirror ? p.cx + p.w - Core.INDENT / 2 : p.cx + Core.INDENT / 2;
    const sy = down ? p.cy + p.h / 2 : p.cy - p.h / 2;
    const ex = mirror ? n.cx + n.w : n.cx, ey = n.cy;
    const r = Math.min(CORNER / 2, Math.abs(ey - sy), Math.abs(ex - sx));
    const vy = Math.sign(ey - sy), hx = Math.sign(ex - sx);
    n.path.setAttribute('d', 'M' + sx + ' ' + sy + ' V' + (ey - vy * r) +
      ' Q' + sx + ' ' + ey + ' ' + (sx + hx * r) + ' ' + ey + ' H' + ex);
  }

  // Org chart: down from the parent's bottom, across, and down into the child's top.
  function drawElbow(n) {
    const p = n.parent;
    const x1 = p.cx + p.w / 2, y1 = p.cy + p.h / 2, x2 = n.cx + n.w / 2, y2 = n.cy - n.h / 2;
    const my = (y1 + y2) / 2;
    const r = Math.min(CORNER, Math.abs(x2 - x1) / 2, Math.abs(my - y1), Math.abs(y2 - my));
    if (r < 0.5) {
      n.path.setAttribute('d', 'M' + x1 + ' ' + y1 + ' V' + my + ' H' + x2 + ' V' + y2);
      return;
    }
    const sx = Math.sign(x2 - x1), sy = Math.sign(y2 - y1) || 1;
    n.path.setAttribute('d', 'M' + x1 + ' ' + y1 + ' V' + (my - sy * r) + ' Q' + x1 + ' ' + my + ' ' + (x1 + sx * r) + ' ' + my +
      ' H' + (x2 - sx * r) + ' Q' + x2 + ' ' + my + ' ' + x2 + ' ' + (my + sy * r) + ' V' + y2);
  }

  // Timeline: the line from the previous branch (or the root) to this one, and a tick up or
  // down into it. Together the branches' paths make the whole line.
  function drawAxis(n) {
    const p = n.parent, prev = p.kids[p.kids.indexOf(n) - 1];
    const y = p.cy, x0 = prev ? prev.cx + Core.INDENT / 2 : p.cx + p.w;
    const tx = n.cx + Core.INDENT / 2, ty = n.grow === 'up' ? n.cy + n.h / 2 : n.cy - n.h / 2;
    n.path.setAttribute('d', 'M' + x0 + ' ' + y + ' H' + tx + ' V' + ty);
  }

  // Fishbone: a bone's end on the spine and its end at the branch, where they are now.
  function boneEnds(b) {
    const above = b.grow === 'down';
    const ex = b.cx + b.w / 2, ey = above ? b.cy + b.h / 2 : b.cy - b.h / 2;
    return { sx: ex + (b.run || 0), sy: b.parent.cy, ex, ey };
  }

  // The spine from the previous bone (or the head) to this one, then the bone up or down.
  function drawBone(n) {
    const p = n.parent, prev = p.kids[p.kids.indexOf(n) - 1], e = boneEnds(n);
    const x0 = prev ? boneEnds(prev).sx : p.cx;
    n.path.setAttribute('d', 'M' + x0 + ' ' + e.sy + ' H' + e.sx + ' L' + e.ex + ' ' + e.ey);
  }

  // A cause: a short rib from its bone to its end.
  function drawRib(n) {
    const e = boneEnds(n.parent);
    const t = (n.cy - e.sy) / ((e.ey - e.sy) || 1);
    n.path.setAttribute('d', 'M' + (e.sx + t * (e.ex - e.sx)) + ' ' + n.cy + ' H' + (n.cx + n.w));
  }

  function drawEdge(n) {
    const mode = layoutMode();
    if (mode === 'around') {
      if (n.depth === 1) { drawSpoke(n); return; }
      if (n.grow === 'down' || n.grow === 'up') { drawSpine(n); return; }
    } else if (mode === 'org') {
      if (n.listed) drawSpine(n); else drawElbow(n);
      return;
    } else if (mode === 'timeline') {
      if (n.depth === 1) drawAxis(n); else drawSpine(n);
      return;
    } else if (mode === 'fishbone') {
      if (n.depth === 1) drawBone(n); else if (n.depth === 2) drawRib(n); else drawSpine(n);
      return;
    }
    const p = n.parent;
    const toRight = n.cx + n.w / 2 >= p.cx + p.w / 2;
    const x1 = toRight ? p.cx + p.w : p.cx;
    const x2 = toRight ? n.cx : n.cx + n.w;
    const mx = (x1 + x2) / 2;
    const rise = n.cy - p.cy;
    const r = Math.min(CORNER, Math.abs(rise) / 2, Math.abs(x2 - x1) / 2);
    if (r < 0.5) {
      n.path.setAttribute('d', 'M' + x1 + ' ' + p.cy + ' L' + x2 + ' ' + n.cy);
      return;
    }
    const sx = toRight ? 1 : -1, sy = Math.sign(rise);
    n.path.setAttribute('d',
      'M' + x1 + ' ' + p.cy +
      ' H' + (mx - sx * r) +
      ' Q' + mx + ' ' + p.cy + ' ' + mx + ' ' + (p.cy + sy * r) +
      ' V' + (n.cy - sy * r) +
      ' Q' + mx + ' ' + n.cy + ' ' + (mx + sx * r) + ' ' + n.cy +
      ' H' + x2);
  }

  // ---------------------------------------------------------------- link routes

  // A link's curve between two boxes (x: left edge, y: middle, w: width). Boxes side by side
  // are joined from the sides that face each other; the curve bends up or down by plan.bend.
  // Boxes above each other (the same column, or a list) are joined by a loop on the side away
  // from the centre (mid), reaching plan.reach past the nearer end.
  function curve(A, B, plan, mid) {
    const ac = A.x + A.w / 2, bc = B.x + B.w / 2, y1 = A.y, y2 = B.y;
    if (Math.abs(ac - bc) < (A.w + B.w) / 2) {
      const out = (ac + bc) / 2 >= mid ? 1 : -1;
      const x1 = out > 0 ? A.x + A.w : A.x, x2 = out > 0 ? B.x + B.w : B.x;
      const reach = plan && plan.loop ? plan.reach : 0;
      const peak = (out > 0 ? Math.max(x1, x2) : Math.min(x1, x2)) + out * (18 + reach);
      // The curve's farthest point is (x1 + x2) / 8 + 0.75 * c, so this puts it at `peak`.
      const c = (peak - (x1 + x2) / 8) / 0.75;
      return { loop: true, out, x1, y1, c1x: c, c1y: y1, c2x: c, c2y: y2, x2, y2 };
    }
    const right = bc > ac;
    const x1 = right ? A.x + A.w : A.x, x2 = right ? B.x : B.x + B.w;
    const dx = (x2 - x1) / 2, bend = plan && !plan.loop ? plan.bend : 0;
    return { loop: false, x1, y1, c1x: x1 + dx, c1y: y1 + bend, c2x: x2 - dx, c2y: y2 + bend, x2, y2 };
  }

  const bez = (p0, p1, p2, p3, t) => {
    const u = 1 - t;
    return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
  };

  // How many points along the curve fall inside other items' boxes.
  function hits(c, boxes) {
    const xs = [c.x1, c.c1x, c.c2x, c.x2], ys = [c.y1, c.c1y, c.c2y, c.y2];
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const near = boxes.filter((q) => q.x1 > x0 && q.x0 < x1 && q.y1 > y0 && q.y0 < y1);
    if (!near.length) return 0;
    let k = 0;
    for (let i = 1; i < 16; i++) {
      const t = i / 16, x = bez(c.x1, c.c1x, c.c2x, c.x2, t), y = bez(c.y1, c.c1y, c.c2y, c.y2, t);
      if (near.some((q) => x > q.x0 && x < q.x1 && y > q.y0 && y < q.y1)) k++;
    }
    return k;
  }

  // How far out a loop must go (from x0, on side `out`) to pass every box between two heights
  // that would be in its way.
  function clearOut(x0, y1, y2, out, boxes) {
    const top = Math.min(y1, y2), bottom = Math.max(y1, y2);
    const list = boxes.filter((q) => q.y1 > top && q.y0 < bottom).sort((p, q) => (out > 0 ? p.x0 - q.x0 : q.x1 - p.x1));
    let edge = x0;
    list.forEach((q) => {
      if (out > 0 && q.x0 < edge + 24) edge = Math.max(edge, q.x1);
      if (out < 0 && q.x1 > edge - 24) edge = Math.min(edge, q.x0);
    });
    return edge;
  }

  // Where each link goes, worked out once per layout from where the items are going: how far a
  // loop reaches, or how much a curve across bends to miss the items in its way.
  function planLinks() {
    if (!links.length) return;
    const boxes = shown.filter((m) => !m.el.hidden)
      .map((m) => ({ m, x0: m.tx - 3, x1: m.tx + m.w + 3, y0: m.ty - m.h / 2 - 3, y1: m.ty + m.h / 2 + 3 }));
    const mid = root.tx + root.w / 2;
    links.forEach((o) => {
      const a = o.from, b = o.to;
      o.plan = null;
      if (a.el.hidden || b.el.hidden) return;
      const A = { x: a.tx, y: a.ty, w: a.w }, B = { x: b.tx, y: b.ty, w: b.w };
      const others = boxes.filter((q) => q.m !== a && q.m !== b);
      const c0 = curve(A, B, null, mid);
      if (c0.loop) {
        const from = c0.out > 0 ? Math.max(c0.x1, c0.x2) : Math.min(c0.x1, c0.x2);
        o.plan = { loop: true, reach: Math.abs(clearOut(from, c0.y1, c0.y2, c0.out, others) - from) };
        return;
      }
      // Each 30px of bend costs about as much as one point inside a box, so a link bends only
      // when that clearly pays, and never more than 120px: a long detour reads worse than a
      // crossing. Away from the centre first: up when the link is above it, else down.
      let best = { loop: false, bend: 0 }, cost = hits(c0, others);
      const first = (c0.y1 + c0.y2) / 2 < root.ty ? -1 : 1;
      for (let k = 1; k <= 4 && cost > 0; k++) {
        for (const s of [first, -first]) {
          const plan = { loop: false, bend: s * k * 30 / 0.75 };
          const c = hits(curve(A, B, plan, mid), others) + k * 0.75;
          if (c < cost) { best = plan; cost = c; }
        }
      }
      o.plan = best;
    });
  }

  function drawLink(o) {
    const a = o.from, b = o.to;
    const show = !a.el.hidden && !b.el.hidden;
    [o.path, o.hit, o.text].forEach((e) => { e.style.display = show ? '' : 'none'; });
    if (!show) return;
    const c = curve({ x: a.cx, y: a.cy, w: a.w }, { x: b.cx, y: b.cy, w: b.w }, o.plan, root.cx + root.w / 2);
    const d = 'M' + c.x1 + ' ' + c.y1 + ' C' + c.c1x + ' ' + c.c1y + ' ' + c.c2x + ' ' + c.c2y + ' ' + c.x2 + ' ' + c.y2;
    o.path.setAttribute('d', d);
    o.hit.setAttribute('d', d);
    o.text.setAttribute('x', bez(c.x1, c.c1x, c.c2x, c.x2, 0.5));
    o.text.setAttribute('y', bez(c.y1, c.c1y, c.c2y, c.y2, 0.5));
  }

  function draw() {
    nodes.forEach((n) => {
      if (n.el.hidden) return;
      n.el.style.transform = 'translate(' + n.cx + 'px,' + (n.cy - n.h / 2) + 'px)';
      if (n.path) drawEdge(n);
    });
    links.forEach(drawLink);
    placeFarLabels();
  }

  function applyView() {
    stage.style.transform = 'translate(' + view.x + 'px,' + view.y + 'px) scale(' + view.z + ')';
    mapEl.style.setProperty('--z', view.z);
    mapEl.style.setProperty('--gx', view.x + 'px');
    mapEl.style.setProperty('--gy', view.y + 'px');
    setFar(view.z < FAR && !printing);
    placeFarLabels();
  }

  // ---------------------------------------------------------------- print

  // Print gives the map as shown (folds, layout, positions) on one landscape page, in the light
  // theme and with every label, then the whole outline with every item open on portrait pages.
  // The map is fitted to the space that A4 and Letter landscape share after the margins: the
  // size .map has in @media print (style.css).
  const PRINT_MAP = { w: 259 * 96 / 25.4, h: 160 * 96 / 25.4 };
  let printOut = null, viewBeforePrint = null, worksheet = false;

  function printAs(sheet) {
    worksheet = sheet;
    window.print();
  }

  function beforePrint() {
    if (printing) return;
    finishTyping();
    printing = true;
    viewBeforePrint = Object.assign({}, view);
    const pad = 12;
    const z = Math.min(1.25, (PRINT_MAP.w - pad * 2) / bounds.W, (PRINT_MAP.h - pad * 2) / bounds.H);
    view.z = z;
    view.x = (PRINT_MAP.w - bounds.W * z) / 2 - bounds.minX * z;
    view.y = (PRINT_MAP.h - bounds.H * z) / 2 - bounds.minY * z;
    applyView();
    if (worksheet) {
      // The leaves' labels blank and numbered (the boxes keep their width); the answers after.
      const blanks = worksheetBlanks();
      blanks.forEach((n, i) => { n.el.classList.add('blank'); n.el.dataset.blank = String(i + 1); });
      document.body.classList.add('worksheet');
      printOut = el('div', 'print-answers');
      const ol = el('ol');
      blanks.forEach((n) => ol.append(el('li', '', n.raw.label)));
      printOut.append(el('h2', '', T.answers), ol);
    } else {
      printOut = el('div', 'print-outline');
      printOut.append(outlineTree(root, { all: true, print: true }));
    }
    document.body.append(typeset(printOut));
  }

  // The worksheet's blanks: the items shown with nothing inside them, below the branches (the
  // branches themselves when the map has no deeper items), in outline order.
  function worksheetBlanks() {
    const order = [];
    (function walk(n) { order.push(n); n.kids.forEach(walk); })(root);
    const leaves = order.filter((n) => n.depth > 0 && !n.kids.length && !n.el.hidden);
    const deep = leaves.filter((n) => n.depth >= 2);
    return deep.length ? deep : leaves;
  }

  function afterPrint() {
    if (!printing) return;
    printing = false;
    if (printOut) printOut.remove();
    printOut = null;
    worksheet = false;
    document.body.classList.remove('worksheet');
    nodes.forEach((n) => { n.el.classList.remove('blank'); delete n.el.dataset.blank; });
    Object.assign(view, viewBeforePrint);
    applyView();
  }
  window.addEventListener('beforeprint', beforePrint);
  window.addEventListener('afterprint', afterPrint);

  // ---------------------------------------------------------------- semantic zoom

  // Below this zoom an item's text would be under about 7px on screen. Items then turn into bars
  // in their branch's colour (the label stays as a tooltip, and a click still selects), and the
  // root's and branches' names show at screen size over their place, like the names on a city map.
  const FAR = 0.45;
  const FAR_STEPS = 4; // a branch name's sizes: .farlabel, then .s1 to .s3 (style.css); the root has one
  const farLayer = $('farLabels');
  const farRecs = new Map(); // node id -> its name on the overlay
  const farSizes = new Map(); // root or branch, size step, label -> [w, h] on screen, measured once
  let far = false, printing = false, farPlan = null, farKey = '', layoutStamp = 0;

  function setFar(on) {
    if (on === far) return;
    far = on;
    mapEl.classList.toggle('far', far);
    nodes.forEach((n) => { if (far) n.sel.title = n.raw.label; else n.sel.removeAttribute('title'); });
    if (!far) { farLayer.replaceChildren(); farRecs.clear(); farPlan = null; }
  }

  const farClass = (n, s) => 'farlabel' + (n.depth ? '' : ' root') + (s ? ' s' + s : '') + (n.el.classList.contains('dim') ? ' dim' : '');

  // A name's size at each step, measured on the name itself the first time it's needed.
  function farMeasure(n, e) {
    const out = [];
    for (let s = 0; s < (n.depth ? FAR_STEPS : 1); s++) {
      const key = (n.depth ? 'b' : 'r') + s + '|' + n.raw.label;
      let r = farSizes.get(key);
      if (!r) {
        e.hidden = false;
        e.className = farClass(n, s);
        r = [e.offsetWidth, e.offsetHeight];
        if (r[0]) farSizes.set(key, r); // nothing to measure while the map is hidden (Study)
      }
      out.push(r);
    }
    return out;
  }

  // The names go where Core.farNames puts them for this layout and zoom. The plan holds while
  // those and the names stay the same: panning and an animation's frames only slide the names
  // along with their branches.
  function placeFarLabels() {
    if (!far) return;
    const z = view.z;
    const want = nodes.filter((n) => n.depth <= 1 && !n.el.hidden);
    const keep = new Set(want.map((n) => n.id));
    farRecs.forEach((e, id) => { if (!keep.has(id)) { e.remove(); farRecs.delete(id); } });
    want.forEach((n) => {
      let e = farRecs.get(n.id);
      if (!e) {
        e = el('div', 'farlabel');
        farLayer.append(e);
        farRecs.set(n.id, e);
      }
      if (e.dataset.label !== n.raw.label) {
        e.dataset.label = n.raw.label;
        e.textContent = n.raw.label;
        typeset(e);
      }
      if (n.depth) e.style.setProperty('--c', 'var(--b' + n.color + ')');
    });
    const key = z + '|' + layoutStamp + '|' + want.map((n) => n.id + '\u0001' + n.raw.label).join('\u0002');
    if (!farPlan || key !== farKey) {
      // Each branch's block: the branch and the items it shows, where the layout puts them.
      const blocks = new Map();
      shown.forEach((m) => {
        if (!m.branch) return;
        const b = blocks.get(m.branch) || [Infinity, Infinity, -Infinity, -Infinity];
        blocks.set(m.branch, [Math.min(b[0], m.tx), Math.min(b[1], m.ty - m.h / 2), Math.max(b[2], m.tx + m.w), Math.max(b[3], m.ty + m.h / 2)]);
      });
      const names = want.map((n) => ({
        id: n.id, root: !n.depth, ax: n.tx + n.w / 2, ay: n.ty, block: blocks.get(n) || null, sizes: farMeasure(n, farRecs.get(n.id))
      }));
      farPlan = Core.farNames(names, z);
      farKey = names.every((m) => m.sizes.every((r) => r[0])) ? key : '';
    }
    want.forEach((n) => {
      const e = farRecs.get(n.id), p = farPlan.get(n.id);
      e.hidden = !p;
      if (!p) return;
      e.className = farClass(n, p.size);
      e.style.transform = 'translate(' + Math.round(view.x + (n.cx + n.w / 2) * z + p.dx) + 'px,' +
        Math.round(view.y + n.cy * z + p.dy) + 'px)';
    });
  }

  function fit() {
    if (printing) return;
    const vw = mapEl.clientWidth || 1, vh = mapEl.clientHeight || 1;
    const z = Math.max(0.45, Math.min(1, (vw - PAD * 2) / bounds.W, (vh - PAD * 2) / bounds.H));
    view.z = z;
    view.x = bounds.W * z <= vw ? (vw - bounds.W * z) / 2 - bounds.minX * z : PAD - bounds.minX * z;
    view.y = bounds.H * z <= vh ? (vh - bounds.H * z) / 2 - bounds.minY * z : PAD - bounds.minY * z;
    autoFit = true;
    applyView();
  }

  function zoomAt(cx, cy, factor) {
    const z = Math.min(2, Math.max(0.1, view.z * factor));
    view.x = cx - (cx - view.x) * z / view.z;
    view.y = cy - (cy - view.y) * z / view.z;
    view.z = z;
    autoFit = false;
    applyView();
  }
  const zoomCentre = (factor) => zoomAt(mapEl.clientWidth / 2, mapEl.clientHeight / 2, factor);

  function panBy(dx, dy) {
    view.x += dx;
    view.y += dy;
    autoFit = false;
    applyView();
  }

  // Brings a node into view without changing the zoom.
  function showNode(n) {
    const vw = mapEl.clientWidth, vh = mapEl.clientHeight;
    const left = n.tx * view.z + view.x, top = (n.ty - n.h / 2) * view.z + view.y;
    if (left >= 0 && top >= 0 && left + n.w * view.z <= vw && top + n.h * view.z <= vh) return;
    view.x = vw / 2 - (n.tx + n.w / 2) * view.z;
    view.y = vh / 2 - n.ty * view.z;
    autoFit = false;
    applyView();
  }

  function settle() {
    cancelAnimationFrame(raf);
    shown.forEach((n) => { n.cx = n.tx; n.cy = n.ty; });
    draw();
  }

  function moveNode(n, dx, dy) {
    n.ox += dx;
    n.oy += dy;
    const move = (m) => {
      m.tx += dx; m.ty += dy; m.cx += dx; m.cy += dy;
      if (Core.showsKids(m)) m.kids.forEach(move);
    };
    move(n);
    layoutStamp++;
    draw();
  }

  function toggle(n) {
    if (!n || !n.kids.length || n.depth === 0) return;
    n.open = !n.open;
    openState.set(n.id, n.open);
    layout(true);
  }

  function focusNode(id) {
    const n = byId(id);
    if (!n || n.el.hidden) return;
    n.sel.focus({ preventScroll: true });
    showNode(n);
  }

  // ---------------------------------------------------------------- edits

  // Why an edit was refused, in the page's language when it has that message (else English).
  function refusal(code, ...args) {
    const say = T.errors && T.errors[code];
    return say ? say(...args) : Edit.MESSAGES[code](...args);
  }
  const errorText = (e) => (e.code && Edit.MESSAGES[e.code] ? refusal(e.code, ...e.args) : e.message);

  function attempt(fn) {
    try {
      return fn();
    } catch (e) {
      if (!(e instanceof Edit.EditError)) throw e;
      message(errorText(e), { error: true });
      return null;
    }
  }

  // Makes `next` the current data: one undo step (or part of the last one, with merge).
  // Returns false when nothing changed.
  function commit(next, opts) {
    opts = opts || {};
    const text = JSON.stringify(next);
    if (text === history.now().text) return false;
    const before = selectedId;
    if (opts.select) selectedId = opts.select;
    history.push(text, selectedId, { merge: !!opts.merge, before });
    data = next;
    changed(opts.panel);
    return true;
  }

  function changed(panelToo) {
    if (toastTag === 'draft' || toastTag === 'undo') hideMessage();
    pendingDraft = null;
    autoFit = false;
    const inMap = mapEl.contains(document.activeElement);
    render(true, panelToo);
    if (inMap && !mapEl.contains(document.activeElement)) focusNode(selectedId);
    updateSaveState();
    scheduleDraft();
  }

  function restoreStep(step) {
    data = JSON.parse(step.text);
    if (step.sel && JSON.parse(step.text).nodes.some((n) => n.id === step.sel)) selectedId = step.sel;
    changed(true);
  }

  function undo() {
    if (studying || presenting) return;
    finishTyping();
    const s = history.undo();
    if (s) restoreStep(s);
  }

  function redo() {
    if (studying || presenting) return;
    finishTyping();
    const s = history.redo();
    if (s) restoreStep(s);
  }

  function addChild(n) {
    if (!n) return;
    const res = attempt(() => Edit.addChild(data, n.id, { label: T.newItem }));
    if (!res) return;
    openState.set(n.id, true);
    commit(res.data, { select: res.id });
    named(res.id);
  }

  function addSibling(n) {
    if (!n) return;
    if (n.depth === 0) { addChild(n); return; }
    const res = attempt(() => Edit.addSibling(data, n.id, { label: T.newItem }));
    if (!res) return;
    commit(res.data, { select: res.id });
    named(res.id);
  }

  // A new node is named in place at once; Esc takes it back.
  function named(id) {
    const n = byId(id);
    if (!n) return;
    showNode(n);
    startRename(n, true);
  }

  // A node with items inside asks first: delete them too, or keep them under another node.
  // how: 'all' deletes everything; 'keep' keeps what's inside (under intoId, default the parent).
  function removeNode(n, how, intoId) {
    if (!n) return;
    if (n.depth === 0) { message(refusal('rootNoDelete'), { error: true }); return; }
    if (!how && n.kids.length) { askToDelete(n); return; }
    finishTyping();
    const label = n.raw.label;
    const inMap = mapEl.contains(document.activeElement);
    askDelete = null;
    if (how === 'keep') {
      const into = byId(intoId || n.parent.id);
      const res = into && attempt(() => Edit.dissolve(data, n.id, into.id));
      if (!res) return;
      const intoLabel = into.raw.label;
      commit(res.data, { select: res.next, panel: true });
      message(res.count ? T.dissolved(label, res.count, intoLabel) : T.removed(label, 0),
        { actions: [[T.undo, undo]], tag: 'undo' });
      if (inMap) focusNode(res.next);
      return;
    }
    const res = attempt(() => Edit.remove(data, n.id));
    if (!res) return;
    commit(res.data, { select: res.next, panel: true });
    message(T.removed(label, res.count - 1), { actions: [[T.undo, undo]], tag: 'undo' });
    if (inMap) focusNode(res.next);
  }

  function askToDelete(n) {
    finishTyping();
    askDelete = n.id;
    helpOpen = false;
    changesOpen = false;
    copyText = null;
    if (selectedId !== n.id) select(n, false, false);
    renderPanel();
    const first = panel.querySelector('[data-field="keep-inside"]');
    if (first) first.focus({ preventScroll: true });
    scrollToPanel();
  }

  function moveTo(n, parentId, at) {
    if (parentId !== n.parent.id) openState.set(parentId, true);
    const next = attempt(() => Edit.move(data, n.id, parentId, at));
    if (!next || !commit(next)) render(true);
  }

  // Alt+arrows: up and down reorder; left and right go toward or away from the root.
  // A branch moved toward the root goes to the root's other side.
  function moveByKey(n, key) {
    if (n.depth === 0) return;
    if (aroundMode() && n.depth === 1 && (key === 'ArrowLeft' || key === 'ArrowRight')) {
      // All around: a branch turns around the root, 15° at a time.
      const next = attempt(() => Edit.setAngle(data, n.id, n.angle + (key === 'ArrowRight' ? 15 : -15)));
      if (next) commit(next);
      focusNode(n.id);
      return;
    }
    const p = n.parent, i = p.kids.indexOf(n);
    if (key === 'ArrowUp' || key === 'ArrowDown') {
      const j = key === 'ArrowUp' ? i - 1 : i + 1;
      if (j >= 0 && j < p.kids.length) moveTo(n, p.id, j);
    } else if ((key === 'ArrowLeft') === (n.dir === 'right')) {
      if (n.depth === 1) {
        // Only Two sides has sides to switch; in the other layouts a branch stays where it is.
        const next = layoutMode() === 'sides' && attempt(() => Edit.setSide(data, n.id, n.dir === 'right' ? 'left' : 'right'));
        if (next) commit(next);
      } else {
        moveTo(n, p.parent.id, p.parent.kids.indexOf(p) + 1);
      }
    } else if (i > 0) {
      moveTo(n, p.kids[i - 1].id);
    }
    focusNode(n.id);
  }

  function dropOn(n, target) {
    let next;
    if (target && target !== n.parent) {
      moveTo(n, target.id);
      return;
    }
    if (aroundMode() && n.depth === 1) {
      // All around: a branch dropped on the board turns to where it was dropped; on the root,
      // it goes back to where the layout puts it.
      const angle = target ? null : Core.angleOf(n.cx + n.w / 2 - (root.cx + root.w / 2), n.cy - root.cy);
      next = attempt(() => Edit.setAngle(data, n.id, angle));
      if (!next || !commit(next)) render(true);
      return;
    }
    // Dropped on its own parent: back in place. Dropped on the board: it stays where it is.
    next = attempt(() => Edit.setPosition(data, n.id, target ? [0, 0] : [n.ox, n.oy]));
    if (!next || !commit(next)) render(true);
  }

  // Inline rename on the board.
  let renaming = null;

  function startRename(n, fresh) {
    if (!n || renaming || n.el.hidden) return;
    const sel = n.sel, cs = getComputedStyle(sel);
    const input = el('input', 'rename');
    input.value = n.raw.label;
    input.maxLength = Edit.MAX_LABEL;
    input.setAttribute('aria-label', T.label);
    input.style.font = cs.font;
    input.style.left = sel.offsetLeft + 'px';
    input.style.height = sel.offsetHeight + 'px';
    input.style.minWidth = Math.max(sel.offsetWidth, 120) + 'px';
    const grow = () => { input.style.width = (input.value.length + 4) + 'ch'; };
    grow();
    const id = n.id;
    const finish = (save) => {
      if (!renaming || renaming.input !== input) return;
      renaming = null;
      const value = input.value.trim();
      input.remove();
      const cur = byId(id);
      if (save && value && cur && value !== cur.raw.label) {
        const next = attempt(() => Edit.update(data, id, { label: value }));
        if (next) commit(next, { merge: fresh });
        if (next) mathHint(value);
      } else if (fresh && (!save || !value)) {
        const step = history.drop();
        if (step) restoreStep(step);
      }
      focusNode(selectedId);
    };
    renaming = { input, finish };
    input.addEventListener('keydown', (e) => {
      if (!e.ctrlKey && !e.metaKey) e.stopPropagation();
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    input.addEventListener('input', grow);
    input.addEventListener('blur', () => finish(true));
    n.el.append(input);
    input.focus({ preventScroll: true });
    input.select();
  }

  // Saves what is being typed (a rename, or a field in the panel) before another action.
  function finishTyping() {
    if (renaming) renaming.finish(true);
    const a = panel.ownerDocument.activeElement;
    if (a && a.dataset && a.dataset.field && panel.contains(a) && a.dataset.id && 'value' in a && a.tagName !== 'BUTTON' && a.tagName !== 'SELECT') {
      const n = byId(a.dataset.id);
      if (n && a.value !== fieldValue(n.raw, a.dataset.field)) fieldChange(a.dataset.id, a.dataset.field, a.value, a);
    }
  }

  // ---------------------------------------------------------------- the board: pointer and keys

  // Dragging the board pans; dragging an item moves it with its subtree, and dropping it on
  // another item moves it there; two fingers zoom.
  const pointers = new Map();
  let gesture = null, pinch = null, suppressClick = false, dropTarget = null;

  function pinchState() {
    const pts = Array.from(pointers.values());
    const rect = mapEl.getBoundingClientRect();
    return {
      dist: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1,
      cx: (pts[0].x + pts[1].x) / 2 - rect.left,
      cy: (pts[0].y + pts[1].y) / 2 - rect.top
    };
  }

  function nodeAt(x, y, dragged) {
    const hits = document.elementsFromPoint ? document.elementsFromPoint(x, y) : [];
    for (const e of hits) {
      const box = e.closest ? e.closest('.node') : null;
      if (!box || !box.node) continue;
      let inside = false;
      for (let p = box.node; p; p = p.parent) if (p === dragged) { inside = true; break; }
      if (!inside) return box.node;
    }
    return null;
  }

  function setDrop(n) {
    if (dropTarget === n) return;
    if (dropTarget) dropTarget.el.classList.remove('drop');
    dropTarget = n;
    if (n) n.el.classList.add('drop');
  }

  mapEl.addEventListener('pointerdown', (e) => {
    if (e.button || (e.target.closest && e.target.closest('.rename, .toast, .caption'))) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      gesture = null;
      pinch = pinchState();
      return;
    }
    const box = e.target.closest ? e.target.closest('.node') : null;
    const n = box ? box.node : null;
    gesture = { node: n && n.depth > 0 && !presenting ? n : null, id: e.pointerId, sx: e.clientX, sy: e.clientY, lx: e.clientX, ly: e.clientY, moved: false };
  });

  window.addEventListener('pointermove', (e) => {
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && pointers.size === 2) {
      const next = pinchState();
      zoomAt(next.cx, next.cy, next.dist / pinch.dist);
      panBy(next.cx - pinch.cx, next.cy - pinch.cy);
      pinch = next;
      return;
    }
    if (!gesture || e.pointerId !== gesture.id) return;
    if (!gesture.moved) {
      if (Math.hypot(e.clientX - gesture.sx, e.clientY - gesture.sy) < 4) return;
      gesture.moved = true;
      mapEl.classList.add('dragging');
      if (renaming) renaming.finish(true);
      settle();
    }
    const dx = e.clientX - gesture.lx, dy = e.clientY - gesture.ly;
    gesture.lx = e.clientX;
    gesture.ly = e.clientY;
    if (gesture.node) {
      autoFit = false;
      moveNode(gesture.node, dx / view.z, dy / view.z);
      setDrop(nodeAt(e.clientX, e.clientY, gesture.node));
    } else {
      panBy(dx, dy);
    }
  });

  function endPointer(e) {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch = null;
    if (!gesture || e.pointerId !== gesture.id) return;
    const g = gesture;
    gesture = null;
    if (!g.moved) return;
    suppressClick = true;
    setTimeout(() => { suppressClick = false; }, 0);
    mapEl.classList.remove('dragging');
    if (g.node) {
      const target = e.type === 'pointercancel' ? null : dropTarget;
      setDrop(null);
      dropOn(g.node, target);
    }
  }
  window.addEventListener('pointerup', endPointer);
  window.addEventListener('pointercancel', endPointer);

  mapEl.addEventListener('click', (e) => {
    if (suppressClick) { e.stopPropagation(); e.preventDefault(); }
  }, true);

  mapEl.addEventListener('wheel', (e) => {
    // Over Present's caption the wheel scrolls its text (and its code), never the map.
    if (e.target.closest && e.target.closest('.caption')) return;
    e.preventDefault();
    const rect = mapEl.getBoundingClientRect();
    zoomAt(e.clientX - rect.left, e.clientY - rect.top, Math.exp(-e.deltaY * 0.0015));
  }, { passive: false });

  const KEY_VEC = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
  const GROW_KEY = { right: 'ArrowRight', left: 'ArrowLeft', down: 'ArrowDown', up: 'ArrowUp' };
  const BACK = { ArrowUp: 'ArrowDown', ArrowDown: 'ArrowUp', ArrowLeft: 'ArrowRight', ArrowRight: 'ArrowLeft' };

  // The shown node among `list` nearest to n in the key's direction.
  function nearest(n, list, key) {
    const [vx, vy] = KEY_VEC[key];
    let best = null, score = Infinity;
    list.forEach((m) => {
      if (m === n || m.el.hidden) return;
      const dx = m.cx + m.w / 2 - (n.cx + n.w / 2), dy = m.cy - n.cy;
      const along = dx * vx + dy * vy;
      if (along <= 1) return;
      const s = along + 2 * Math.abs(dx * vy - dy * vx);
      if (s < score) { best = m; score = s; }
    });
    return best;
  }

  // All around: from the root, an arrow goes to the branch that way. On a node, the way its
  // items grow goes in, the opposite way goes back, and the other two go to the nearest node
  // (a branch, or one at the same depth in the same branch).
  function navigateAround(n, key) {
    if (n.depth === 0) {
      const b = nearest(n, n.kids, key);
      if (b) focusNode(b.id);
      return;
    }
    const list = n.listed !== undefined ? n.listed : n.grow === 'down' || n.grow === 'up';
    const into = n.depth === 1 || !list ? GROW_KEY[n.grow] : n.dir === 'left' ? 'ArrowLeft' : 'ArrowRight';
    if (key === into) {
      if (!n.kids.length) return;
      if (!n.open) toggle(n);
      focusNode(n.kids[0].id);
    } else if (key === BACK[into]) {
      focusNode(n.parent.id);
    } else {
      const m = nearest(n, n.depth === 1 ? root.kids : shown.filter((x) => x.depth === n.depth && x.branch === n.branch), key);
      // Nothing that way: going back up a list (against the way it grows) reaches its parent.
      if (m) focusNode(m.id);
      else if (list && key === BACK[GROW_KEY[n.grow]]) focusNode(n.parent.id);
    }
  }

  function navigate(n, key) {
    if (layoutMode() !== 'sides' && layoutMode() !== 'tree') { navigateAround(n, key); return; }
    if (key === 'ArrowUp' || key === 'ArrowDown') {
      if (n.depth === 0) return;
      const down = key === 'ArrowDown';
      let best = null;
      shown.forEach((m) => {
        if (m === n || m.depth !== n.depth || m.dir !== n.dir) return;
        const d = m.ty - n.ty;
        if ((down ? d > 0 : d < 0) && (!best || Math.abs(d) < Math.abs(best.ty - n.ty))) best = m;
      });
      if (best) focusNode(best.id);
      return;
    }
    const right = key === 'ArrowRight';
    if (n.depth === 0) {
      const side = n.kids.filter((b) => b.dir === (right ? 'right' : 'left'));
      if (side.length) focusNode(side[0].id);
      return;
    }
    if (right !== (n.dir === 'right')) { focusNode(n.parent.id); return; }
    if (!n.kids.length) return;
    if (!n.open) toggle(n);
    focusNode(n.kids[0].id);
  }

  mapEl.addEventListener('keydown', (e) => {
    if (e.target === mapEl) {
      const step = 60;
      const moves = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
      if (moves[e.key]) { e.preventDefault(); panBy(moves[e.key][0], moves[e.key][1]); }
      else if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomCentre(1.15); }
      else if (e.key === '-') { e.preventDefault(); zoomCentre(1 / 1.15); }
      else if (e.key === '0') { e.preventDefault(); fit(); }
      else if (/^[1-4]$/.test(e.key)) { e.preventDefault(); setLevel(Number(e.key)); }
      else if (e.key === 'Enter') { e.preventDefault(); focusNode(selectedId || root.id); }
      else if (e.key === 'p' || e.key === 'P') { e.preventDefault(); startPresent(); }
      else if (e.key === 'Escape' && linking) { e.preventDefault(); stopLink(); }
      else if (e.key === 'Escape' && focusId) { e.preventDefault(); setFocus(null); }
      return;
    }
    if (!e.target.classList || !e.target.classList.contains('sel') || e.ctrlKey || e.metaKey) return;
    const n = e.target.closest('.node').node;
    if (e.altKey) {
      if (e.key.indexOf('Arrow') === 0) { e.preventDefault(); moveByKey(n, e.key); }
      return;
    }
    switch (e.key) {
      case 'Tab': if (e.shiftKey) return; addChild(n); break;
      case 'Enter': addSibling(n); break;
      case 'F2': startRename(n, false); break;
      case 'Delete': case 'Backspace': removeNode(n, e.shiftKey ? 'keep' : null); break;
      case ' ': toggle(n); break;
      case 'l': case 'L': startLink(n); break;
      case 'f': case 'F': setFocus(focusId ? null : n.id); break;
      case 'p': case 'P': startPresent(); break;
      case 'a': case 'A': openAsk(n.id); break;
      case '1': case '2': case '3': case '4': setLevel(Number(e.key)); break;
      case 'Escape': if (linking) { stopLink(); focusNode(n.id); } else mapEl.focus(); break;
      case 'ArrowUp': case 'ArrowDown': case 'ArrowLeft': case 'ArrowRight': navigate(n, e.key); break;
      default: return;
    }
    e.preventDefault();
  });

  const typingIn = (t) => !!t && (t.tagName === 'TEXTAREA' || t.isContentEditable ||
    (t.tagName === 'INPUT' && !/^(button|checkbox|radio|range|color|file|submit|reset)$/i.test(t.type)));

  // The page's keys: also listened to in the panel's own window (popOut).
  function pageKeys(e) {
    if (e.key === '?' && !e.ctrlKey && !e.metaKey && !e.altKey && !typingIn(e.target)) { e.preventDefault(); toggleHelp(); return; }
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 's') { e.preventDefault(); save(false); return; }
    if (typingIn(e.target)) return;
    if (k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
    else if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); redo(); }
  }
  document.addEventListener('keydown', pageKeys);

  // ---------------------------------------------------------------- the panel's width and window

  // Drag the bar between the map and the panel to make the panel wider (the map gets narrower),
  // or focus it and use ← and →. A double click puts it back to 350px. The width is kept by this
  // browser, for every map, like the theme.
  const WIDTH_KEY = 'doc-to-map:panel-width', PANEL_W = 350, PANEL_MIN = 260, MAP_MIN = 240;
  const work = document.querySelector('.work'), splitter = $('splitter'), appEl = document.querySelector('.app');
  // wantWidth: the width the user chose; panelWidth: what fits the window now.
  let wantWidth = PANEL_W, panelWidth = PANEL_W;
  try { wantWidth = Number(localStorage.getItem(WIDTH_KEY)) || PANEL_W; } catch (e) { /* 350px */ }

  function panelMax() { return Math.max(PANEL_MIN, work.clientWidth - MAP_MIN - 14); }
  function setPanelWidth(w, keep) {
    panelWidth = Math.round(Math.min(Math.max(w, PANEL_MIN), panelMax()));
    work.style.setProperty('--panel-w', panelWidth + 'px');
    splitter.setAttribute('aria-valuenow', String(panelWidth));
    splitter.setAttribute('aria-valuemin', String(PANEL_MIN));
    splitter.setAttribute('aria-valuemax', String(panelMax()));
    if (!keep) return;
    wantWidth = panelWidth;
    try {
      if (panelWidth === PANEL_W) localStorage.removeItem(WIDTH_KEY); else localStorage.setItem(WIDTH_KEY, String(panelWidth));
    } catch (e) { /* kept for this visit only */ }
  }

  splitter.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    splitter.setPointerCapture(e.pointerId);
    appEl.classList.add('resizing');
    const right = work.getBoundingClientRect().right;
    const move = (ev) => setPanelWidth(right - ev.clientX - 7, false);
    const end = () => {
      splitter.removeEventListener('pointermove', move);
      splitter.removeEventListener('pointerup', end);
      splitter.removeEventListener('pointercancel', end);
      appEl.classList.remove('resizing');
      setPanelWidth(panelWidth, true);
    };
    splitter.addEventListener('pointermove', move);
    splitter.addEventListener('pointerup', end);
    splitter.addEventListener('pointercancel', end);
  });
  splitter.addEventListener('dblclick', () => setPanelWidth(PANEL_W, true));
  splitter.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 100 : 30;
    const to = { ArrowLeft: panelWidth + step, ArrowRight: panelWidth - step, Home: panelMax(), End: PANEL_MIN, Enter: PANEL_W }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    setPanelWidth(to, true);
  });
  // A smaller window keeps room for the map.
  window.addEventListener('resize', () => setPanelWidth(wantWidth, false));

  // Pop out: the panel moves to a window of its own, like a browser's inspector, so it can be as
  // big as a screen while the map takes the whole page. It is the same panel, not a copy: it
  // follows the selection and edits as before. Closing that window, or Put back, docks it again.
  const popBtn = $('popOut');

  function scrollToPanel() {
    if (popWin || window.innerWidth >= NARROW) return;
    panel.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'nearest' });
  }

  function popOut() {
    if (popWin && !popWin.closed) { popWin.focus(); return; }
    const w = Math.max(420, panelWidth + 60), h = Math.max(500, Math.round(window.outerHeight * 0.85));
    const left = Math.max(0, (window.screenX || 0) + window.outerWidth - w);
    const win = window.open('', '', 'popup,width=' + w + ',height=' + h + ',left=' + left + ',top=' + (window.screenY || 0));
    if (!win) { message(T.popBlocked); return; }
    let d;
    try { d = win.document; if (!d.body) throw new Error('no body'); } catch (e) { win.close(); message(T.popBlocked); return; }
    d.title = T.details + ' · ' + document.title;
    d.documentElement.lang = document.documentElement.lang;
    d.documentElement.setAttribute('data-theme', document.documentElement.getAttribute('data-theme') || 'light');
    const head = d.head || d.documentElement.appendChild(d.createElement('head'));
    const meta = d.createElement('meta');
    meta.setAttribute('charset', 'utf-8');
    head.append(meta);
    document.querySelectorAll('style, link[rel="stylesheet"]').forEach((s) => head.append(d.importNode(s, true)));
    d.body.className = 'popout';
    const bar = d.createElement('div');
    bar.className = 'popbar';
    const name = d.createElement('span');
    name.textContent = document.title;
    const back = d.createElement('button');
    back.type = 'button';
    back.className = 'btn small';
    back.textContent = T.popBack;
    back.title = T.popBackTip;
    back.addEventListener('click', () => dock(true));
    bar.append(name, back);
    d.body.append(bar, d.adoptNode(panel));
    d.addEventListener('keydown', pageKeys);
    win.addEventListener('pagehide', () => { if (popWin === win) dock(false); });
    popWin = win;
    appEl.classList.add('panel-out');
    popBtn.setAttribute('aria-pressed', 'true');
    popBtn.title = T.popBackTip;
    renderPanel();
    win.focus();
  }

  function dock(focusMap) {
    const win = popWin;
    popWin = null;
    work.append(document.adoptNode(panel));
    appEl.classList.remove('panel-out');
    popBtn.setAttribute('aria-pressed', 'false');
    popBtn.title = T.popOutTip;
    if (win && !win.closed) win.close();
    renderPanel();
    if (focusMap) { window.focus(); focusNode(selectedId || root.id); }
  }

  popBtn.addEventListener('click', () => (popWin ? dock(true) : popOut()));
  // The panel's window goes with the page.
  window.addEventListener('pagehide', () => { if (popWin && !popWin.closed) popWin.close(); });

  // ---------------------------------------------------------------- the panel

  function anchorText(src) {
    const sources = META.sources || [];
    const s = sources.find((x) => x.id === ((src && src.s) || 's1'));
    const parts = s ? [s.name] : [];
    if (src) {
      if (src.page != null) parts.push(T.page + ' ' + src.page);
      if (src.heading) parts.push('“' + src.heading + '”');
      if (src.line) parts.push(T.line + ' ' + src.line);
      if (src.url) parts.push(src.url);
      if (src.cell) parts.push(T.cell + ' ' + src.cell);
      if (src.region) parts.push(T.region + ': ' + src.region);
    }
    return parts.join(' · ');
  }

  function navButton(target, prefix, note) {
    const b = el('button', 'navlink');
    b.type = 'button';
    if (prefix) b.append(el('small', '', prefix + ' '));
    b.append(document.createTextNode(target.raw.label));
    if (note) b.append(el('small', '', ' · ' + note));
    const id = target.id;
    b.addEventListener('click', () => reveal(id));
    return b;
  }

  function reveal(id) {
    const n = byId(id);
    if (!n) return;
    let opened = false;
    for (let p = n.parent; p; p = p.parent) {
      if (!p.open) { p.open = true; openState.set(p.id, true); opened = true; }
    }
    if (opened) layout(false);
    select(n, false);
    if (outlineOn) { focusOutline(); return; }
    showNode(n);
    n.sel.focus({ preventScroll: true });
  }

  function select(n, scroll, panelToo) {
    const old = byId(selectedId);
    if (old) old.el.classList.remove('selected');
    if (n.id !== selectedId) {
      helpOpen = false; copyText = null; changesOpen = false; askDelete = null; asking = null;
    }
    selectedId = n.id;
    n.el.classList.add('selected');
    recs.forEach((rec, id) => { rec.sel.tabIndex = id === n.id ? 0 : -1; });
    // Neighbour highlight: the items this one links to get a ring.
    const linked = new Set();
    links.forEach((o) => {
      if (o.from === n) linked.add(o.to);
      if (o.to === n) linked.add(o.from);
    });
    nodes.forEach((m) => m.el.classList.toggle('linked', linked.has(m)));
    outlineEl.querySelectorAll('.o-sel').forEach((b) => {
      const on = b.dataset.id === n.id;
      b.tabIndex = on ? 0 : -1;
      b.closest('.o-node').classList.toggle('selected', on);
    });
    // Focus mode follows the selection.
    if (focusId && focusId !== n.id) {
      focusId = n.id;
      filter(true);
      fitTo(Array.from(focusSet));
    }
    links.forEach(linkState);
    if (panelToo !== false) renderPanel();
    if (scroll && window.innerWidth < NARROW && n.depth > 0) {
      scrollToPanel();
    }
  }

  function renderPanel() {
    const n = byId(selectedId) || root;
    const a = panel.ownerDocument.activeElement;
    const refocus = a && panel.contains(a) && a.dataset ? a.dataset.field : null;
    if (askDelete !== null && askDelete !== n.id) askDelete = null;
    if (linking && !byId(linking.from)) stopLink(false);
    // A quiz already on screen isn't drawn again: its box keeps the focus, the cursor and the scroll.
    if (quizFirst() && quizDrawn && quizDrawn.of === quiz && panel.contains(quizDrawn.el)) return;
    panel.replaceChildren();
    if (copyText !== null) renderCopyBox();
    else if (helpOpen) renderHelp();
    else if (changesOpen) renderChanges();
    else if (askDelete !== null) renderAskDelete(n);
    else if (linking) renderLinkForm();
    else if (quiz) renderQuiz();
    else if (asking === n.id && !editing) renderAskForm(n);
    else if (editing) renderForm(n);
    else renderRead(n);
    typeset(panel);
    $('changes').setAttribute('aria-pressed', String(changesOpen));
    const again = refocus ? panel.querySelector('[data-field="' + refocus + '"]') : null;
    if (again && !again.disabled) again.focus({ preventScroll: true });
    else {
      panel.scrollTop = 0;
      if (refocus && quizFirst()) focusQuiz(); // back from Help and the others
    }
  }

  function heading(n) {
    const crumbs = [];
    for (let p = n.parent; p; p = p.parent) if (p.depth > 0 || n.depth === 1) crumbs.unshift(p.raw.label);
    const kicker = el('div', 'kicker', n.depth === 0 ? T.overview : null);
    crumbs.forEach((c, i) => kicker.append(i ? ' › ' : '', c));
    if (n.depth) {
      kicker.classList.add('branch');
      kicker.style.setProperty('--c', 'var(--b' + n.color + ')');
    }
    return kicker;
  }

  function actions(n) {
    const bar = el('div', 'actions');
    bar.append(editing
      ? button('btn small', T.done, () => setEditing(false), 'done')
      : button('btn small', T.edit, () => setEditing(true), 'edit'));
    bar.append(button('btn small', T.addChild, () => addChild(byId(n.id)), 'add-child'));
    if (n.depth > 0) {
      bar.append(button('btn small', T.addSibling, () => addSibling(byId(n.id)), 'add-sibling'));
    }
    bar.append(button('btn small', T.addLink, () => startLink(byId(n.id)), 'add-link'));
    const focus = button('btn small', T.focusMode, () => setFocus(focusId ? null : n.id), 'focus');
    focus.setAttribute('aria-pressed', String(!!focusId));
    bar.append(focus);
    if (STUDY_ON && Study.items(data, n.id).length) bar.append(button('btn small', T.studyThis, () => startStudy(n.id), 'study'));
    const askBtn = button('btn small', T.askClaude, () => openAsk(asking === n.id ? null : n.id), 'ask');
    askBtn.setAttribute('aria-pressed', String(asking === n.id));
    bar.append(askBtn, button('btn small', T.quizMe, () => quizMe(n.id), 'quiz-me'));
    if (n.depth > 0) bar.append(button('btn small danger', T.remove, () => removeNode(byId(n.id)), 'remove'));
    return bar;
  }

  // ---------------------------------------------------------------- Ask Claude

  const asksOn = (id) => (data.inbox || []).filter((x) => x.node === id);

  function openAsk(id) {
    if (quiz) { if (quizFirst()) focusQuiz(); return; } // the quiz keeps the panel until it ends
    finishTyping();
    editing = false;
    helpOpen = false;
    copyText = null;
    changesOpen = false;
    asking = id;
    renderPanel();
    const box = panel.querySelector('[data-field="ask-text"]');
    if (box) box.focus({ preventScroll: true });
  }

  function renderAskForm(n) {
    panel.append(heading(n), el('h2', '', n.raw.label), actions(n));
    const form = el('div', 'askform');
    form.append(el('h3', '', T.askClaude), el('p', 'origin', T.askIntro));
    const box = el('textarea');
    box.dataset.field = 'ask-text';
    box.rows = 3;
    box.maxLength = Edit.ASK_MAX;
    box.placeholder = T.askPlaceholder;
    box.setAttribute('aria-label', T.askClaude);
    const quick = el('div', 'chips askquick');
    T.askQuick.forEach(([key, name, sentence]) => {
      if (key === 'check' && META.topic) return; // a topic map has no source to check
      quick.append(button('btn small', name, () => { box.value = sentence; box.focus(); }, 'ask-' + key));
    });
    const add = () => addAsk(n.id, box.value);
    box.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); add(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); openAsk(null); focusNode(n.id); }
    });
    const bar = el('div', 'actions');
    bar.append(button('btn small primary', T.askAdd, add, 'ask-add'),
      button('btn small', T.cancel, () => { openAsk(null); focusNode(n.id); }, 'ask-cancel'));
    form.append(quick, box, bar);
    panel.append(form);
    askList(n);
  }

  // The item's requests waiting for Claude, each with a button to take it back.
  function askList(n) {
    const asks = asksOn(n.id);
    if (!asks.length) return;
    const box = el('div', 'asks');
    box.append(el('h3', '', T.askedClaude));
    const ul = el('ul');
    asks.forEach((x) => {
      const li = el('li', '', x.ask);
      const del = button('x', '×', () => removeAsk(x.id), 'ask-remove');
      del.title = T.askRemove;
      del.setAttribute('aria-label', T.askRemove + ': ' + x.ask);
      li.append(del);
      ul.append(li);
    });
    box.append(ul, el('p', 'origin', T.askWaiting));
    panel.append(box);
  }

  function addAsk(id, text) {
    const next = attempt(() => Edit.ask(data, id, text, todayIso()));
    if (!next) return;
    asking = null;
    if (commit(next, { panel: true })) message(T.askAdded(fileName()), { actions: [[T.undo, undo]], tag: 'undo' });
  }

  function removeAsk(askId) {
    const next = attempt(() => Edit.unask(data, askId));
    if (next && commit(next, { panel: true })) message(T.askRemoved, { actions: [[T.undo, undo]], tag: 'undo' });
  }

  // ---------------------------------------------------------------- Quiz me

  // Claude asks about the item and what's inside it, and judges the answers. The steps are in
  // quiz.js; here they are drawn and sent to quiz.py, which serves the page and says so in a meta
  // tag. The quiz stays in the panel, in place of any item's text, until the user ends it.
  // Nothing of it goes into the map: quiz.py saves the results in a file of their own. A page opened
  // as a file offers to start it (offerQuiz), and then talks to quiz.py from where it is.
  const QUIZ_SERVED = !!document.querySelector('meta[name="doc-to-map-quiz"]');
  let quizApi = QUIZ_SERVED ? document.querySelector('meta[name="doc-to-map-quiz"]').content : '';
  const QUIZ_TAB_KEY = 'doc-to-map:quiz:' + HERE; // this tab's port and key, also after a reload

  // Whether the quiz is what the panel shows: nothing that comes before it (renderPanel) is open.
  function quizFirst() {
    return !!quiz && copyText === null && !helpOpen && !changesOpen && askDelete === null && !linking;
  }

  // The picked item and everything below it: what the number of questions follows.
  const quizItems = (n) => n.kids.reduce((sum, k) => sum + quizItems(k), 1);

  // Asks quiz.py whether it's there for this tab: true, false when the quiz is in another tab (this
  // one came late, or its page is from another version), null when nothing answers.
  async function quizHello(tab) {
    const stop = new AbortController(), late = setTimeout(() => stop.abort(), 3000);
    try {
      const res = await fetch(Quiz.tabApi(tab) + '/hello', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version: Quiz.VERSION }), signal: stop.signal });
      return res.ok && (await res.json()).here === true;
    } catch (e) {
      return null;
    } finally {
      clearTimeout(late);
    }
  }
  function joinQuiz(tab) {
    quizApi = Quiz.tabApi(tab);
    try { sessionStorage.setItem(QUIZ_TAB_KEY, tab); } catch (e) { /* until the page is loaded again */ }
  }
  // Whether the quiz.py that this tab used before is still there.
  async function rejoinQuiz() {
    let tab = null;
    try { tab = sessionStorage.getItem(QUIZ_TAB_KEY); } catch (e) { /* never joined */ }
    quizApi = '';
    if (!Quiz.tabApi(tab)) return;
    if (await quizHello(tab)) joinQuiz(tab);
    else sessionStorage.removeItem(QUIZ_TAB_KEY);
  }

  let quizLooking = false; // a click on Quiz me is being looked into
  async function quizMe(id) {
    if (quizLooking) return;
    if (!QUIZ_SERVED) {
      quizLooking = true;
      await rejoinQuiz();
      quizLooking = false;
      if (quiz) return;
    }
    startQuiz(id);
  }

  // With a level the quiz starts by itself; without, the panel asks for it first.
  function startQuiz(id, level) {
    finishTyping();
    const n = byId(id);
    if (!n) return;
    if (!n.kids.length && !['text', 'code', 'list', 'facts', 'quiz'].some((k) => (n.raw[k] || '').length)) {
      message(T.quizMeErrors.empty, { error: true });
      return;
    }
    if (!quizApi) { offerQuiz(n); return; }
    editing = false;
    asking = null;
    const items = quizItems(n);
    setQuiz(level ? Quiz.start(n.id, n.raw.label, items, level) : Quiz.open(n.id, n.raw.label, items));
  }

  // The three levels, each with its number of questions, and a line on what the chosen one covers.
  function levelPick(items, level, onPick) {
    const set = el('fieldset', 'qlevels'), row = el('div', 'qrow'), n = Quiz.counts(items);
    const covers = el('p', 'qkeys', T.quizMeCovers[Quiz.covers(items, level)]);
    covers.id = 'quizCovers';
    set.setAttribute('aria-describedby', covers.id);
    Quiz.LEVELS.forEach((l) => {
      const label = el('label', 'qlevel'), input = el('input');
      input.type = 'radio';
      input.name = 'quiz-level';
      input.value = l;
      input.checked = l === level;
      input.dataset.field = 'quiz-' + l;
      input.addEventListener('change', () => {
        covers.textContent = T.quizMeCovers[Quiz.covers(items, l)];
        onPick(l);
      });
      label.append(input, el('span', '', T.quizMeLevels[l] + ' · ' + n[l]));
      row.append(label);
    });
    set.append(el('legend', '', T.quizMeLevel), row, covers);
    return set;
  }

  // A box with two ways to take the quiz. Claude Code opens from a link, runs quiz.py on this file,
  // and the quiz starts here as soon as that answers; or the item's text and the instructions are
  // copied for any AI chat, and the quiz happens there.
  let openingApp = false; // the link to Claude Code was just clicked: the page stays (beforeunload)
  function offerQuiz(n) {
    const box = el('dialog', 'offer'), inside = el('div'), title = el('h2', '', T.quizMeOn(n.raw.label));
    const path = Quiz.filePath(location), items = quizItems(n);
    const tab = Quiz.newTab(crypto.getRandomValues(new Uint8Array(Quiz.TAB_BYTES)));
    let level = 'medium', look = null; // look: asks quiz.py again, while it's waited for
    const way = (control, how) => {
      const row = el('div', 'way'), said = el('p', 'qkeys', how);
      row.append(control, said);
      inside.append(row);
      return said;
    };
    title.id = 'offerTitle';
    box.setAttribute('aria-labelledby', title.id);
    const about = el('p', '', T.quizMeHow(Quiz.counts(items)[level]));
    inside.append(title, about);
    if (Quiz.differ(items)) {
      inside.append(levelPick(items, level, (l) => {
        level = l;
        about.textContent = T.quizMeHow(Quiz.counts(items)[l]);
        if (path) open.href = Quiz.claudeLink(path, n.id, l, tab);
        said.textContent = T.quizMeCopyHow; // what was copied asks for another level
      }));
    }
    const open = el('a', 'btn primary', T.quizMeOpen);
    if (path) {
      if (isDirty()) inside.append(el('p', 'qhint', T.quizMeUnsaved));
      open.href = Quiz.claudeLink(path, n.id, level, tab);
      open.dataset.field = 'quiz-open';
      open.addEventListener('click', () => {
        openingApp = true;
        setTimeout(() => { openingApp = false; }, 1000);
        if (!look) waitForQuiz();
      });
      const how = way(open, T.quizMeOpenHow);
      how.setAttribute('role', 'status');
      // Looks for quiz.py about once a second, and at once when the user comes back to this tab
      // (a browser slows down the timers of a hidden one). Closing the box stops it.
      const waitForQuiz = () => {
        let busy = false;
        const every = setInterval(() => look(), 1000), back = () => { if (!document.hidden) look(); };
        const stop = () => {
          clearInterval(every);
          document.removeEventListener('visibilitychange', back);
          look = null;
        };
        look = async () => {
          if (busy) return;
          busy = true;
          const here = await quizHello(tab);
          busy = false;
          if (!look || here === null) return;
          stop();
          if (!here) { how.textContent = T.quizMeElsewhere; return; }
          joinQuiz(tab);
          box.close();
          quizCall = !document.hasFocus();
          startQuiz(n.id, level);
          updateSaveState(); // the tab's title
        };
        document.addEventListener('visibilitychange', back);
        box.addEventListener('close', stop);
        how.textContent = T.quizMeWaiting;
        how.classList.add('waiting');
        end.textContent = T.cancel;
      };
    } else inside.append(el('p', 'qhint', T.quizMeNoFile));
    const copy = button(path ? 'btn' : 'btn primary', T.quizMeCopy, async () => {
      const text = T.quizMeForAI(Quiz.counts(items)[level], T.quizMeCopyCovers[Quiz.covers(items, level)]) + '\n\n' + Export.markdown(Export.branch(data, n.id));
      try {
        await box.ownerDocument.defaultView.navigator.clipboard.writeText(text);
        said.textContent = T.quizMeCopied;
      } catch (e) {
        box.close();
        copyText = text;
        renderPanel();
      }
    }, 'quiz-copy');
    const said = way(copy, T.quizMeCopyHow);
    said.setAttribute('role', 'status');
    const end = button('btn small', T.close, () => box.close(), 'offer-close');
    inside.append(end);
    box.append(inside);
    box.addEventListener('click', (e) => { if (e.target === box) box.close(); }); // outside the box
    box.addEventListener('keydown', (e) => e.stopPropagation()); // the page's keys rest
    box.addEventListener('close', () => box.remove());
    panel.ownerDocument.body.append(box);
    box.showModal();
    (path ? open : copy).focus(); // not the levels, which come first
  }

  // Shows the quiz's new step, and sends what it asks for.
  function setQuiz(next) {
    if (next === quiz) return;
    quiz = next;
    quizAsks = null;
    // The focus follows the quiz, unless the user is somewhere else on the page.
    const d = panel.ownerDocument, a = d.activeElement;
    const here = !a || a === d.body || panel.contains(a);
    renderPanel();
    if (quizFirst()) {
      panel.scrollTop = 0;
      if (here) { focusQuiz(); scrollToPanel(); }
    }
    // The saved results: shown while choosing, and where they are is said if saving fails.
    if (quiz.step === 'choose' || (quiz.wait === 'quiz' && quiz.step === 'asking' && !(quizSaved && quizSaved.node === quiz.node))) askSaved();
    if (Quiz.waiting(quiz)) sendQuiz(quiz);
  }

  // One request to quiz.py: { r: its reply }, or { error: its code }.
  async function quizPost(path, body) {
    try {
      const res = await fetch(quizApi + path, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body) });
      const r = await res.json().catch(() => null);
      return res.ok ? { r } : { error: Quiz.errorCode(r && r.error) };
    } catch (e) {
      return { error: 'offline' };
    }
  }

  // A reply counts only while the quiz still waits for it: not after End quiz, nor in a new quiz.
  async function sendQuiz(waiting) {
    const req = Quiz.request(waiting), got = await quizPost(req.path, req.body);
    const next = got.error ? Quiz.fail(waiting, got.error) : Quiz.reply(waiting, got.r);
    if (quiz === waiting) setQuiz(next);
  }

  // End quiz shows the results so far, when there are any; from there, or without any, it closes.
  function endQuiz() {
    const results = Quiz.end(quiz);
    if (results) { setQuiz(results); return; }
    quiz = null;
    quizDrawn = null;
    quizSaved = null;
    quizAsks = null;
    renderPanel();
    const b = panel.querySelector('[data-field="quiz-me"]');
    if (b) b.focus({ preventScroll: true });
  }

  // The step's box or main button. While Claude works it's the quiz itself, so a second Enter does
  // nothing.
  function focusQuiz() {
    const field = { choose: 'quiz-start', answer: 'quiz-answer' }[quiz.step];
    const to = quizDrawn.el.querySelector(field ? '[data-field="' + field + '"]' : '.actions .primary') || quizDrawn.el;
    to.focus({ preventScroll: true });
    if (to.tagName === 'TEXTAREA') to.setSelectionRange(to.value.length, to.value.length);
  }

  // The quiz is drawn once per step: after Help and the others the panel gets the same box back.
  function renderQuiz() {
    if (!quizDrawn || quizDrawn.of !== quiz) quizDrawn = { of: quiz, el: drawQuiz(quiz) };
    panel.append(quizDrawn.el);
  }

  // Claude's text: paragraphs, and code blocks where it has them. Always as text, never as HTML.
  function quizText(text) {
    return [].concat(...Quiz.parts(text).map((p) => (p.code ? codeBlocks({ code: [p] }) : paragraphs(p.text))));
  }
  function quizPart(title, text, cls) {
    const box = el('div', cls || 'qpart');
    box.append(el('h3', '', title), ...quizText(text));
    return box;
  }
  function quizMark(result) {
    const [mark, word] = T.quizMeResults[result];
    const s = el('span', 'qmark'), sign = el('span', '', mark);
    sign.setAttribute('aria-hidden', 'true');
    s.append(sign, ' ' + word);
    return s;
  }

  function drawQuiz(q) {
    const box = el('div', 'quiz'), bar = el('div', 'actions'), head = el('div', 'qhead');
    box.dataset.step = q.step;
    box.tabIndex = -1;
    head.append(el('span', '', T.quizMeOn(q.label)));
    box.append(head);
    if (q.total && q.step !== 'done') head.append(el('span', 'qcount', T.quizMeOf(q.at + 1, q.total)));
    if (q.questions[q.at] && q.step !== 'done') {
      const why = T.quizMeKinds[Quiz.kind(q)];
      if (why) box.append(el('p', 'qkind', why));
      const ask = el('div', 'qquestion');
      ask.append(...quizText(Quiz.question(q)));
      box.append(ask);
    }
    if (q.wait === 'answer' && ['judging', 'verdict', 'error'].includes(q.step)) {
      const mine = el('div', 'qpart');
      mine.append(el('h3', '', T.quizMeBox), el('p', 'qyours', q.typed.trim()));
      box.append(mine);
    }
    const main = (text, step, field) => button('btn small primary', text, () => setQuiz(step(quiz)), field);
    if (q.step === 'choose') {
      const pick = levelPick(q.items, q.level, (l) => {
        quiz = Quiz.pick(quiz, l);
        quizDrawn.of = quiz; // the buttons show it already
      });
      pick.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' || e.repeat) return;
        e.preventDefault();
        setQuiz(Quiz.begin(quiz));
      });
      box.append(pick);
      bar.append(main(T.quizMeStart, Quiz.begin, 'quiz-start'));
    } else if (q.step === 'asking' || q.step === 'judging') {
      const what = { quiz: T.quizMeAsking, next: T.quizMeAskingNext, skip: T.quizMeExplaining, answer: T.quizMeJudging }[q.wait];
      box.append(el('p', 'origin' + (q.wait === 'next' ? ' qsoon' : ''), what));
    } else if (q.step === 'answer') {
      if (q.hint) box.append(quizPart(T.quizMeHint, q.hint, 'qhint'), el('p', 'qkeys', T.quizMeAgainTry));
      const { input, send } = quizBox(q);
      box.append(input, el('p', 'qkeys', T.quizMeKeys));
      bar.append(button('btn small primary', T.quizMeSend, send, 'quiz-send'),
        button('btn small', T.quizMeSkip, () => setQuiz(Quiz.skip(quiz)), 'quiz-skip'));
    } else if (q.step === 'verdict') {
      const r = Quiz.result(q), line = el('p', 'qverdict');
      line.dataset.result = r.learned ? 'learned' : r.result;
      if (r.learned) line.append(quizMark('learned'), ': ' + T.quizMeLearned);
      else line.append(quizMark(r.result), r.verdict ? '. ' + r.verdict : '');
      box.append(line);
      if (r.learned && r.verdict) box.append(...quizText(r.verdict));
      if (r.right) box.append(quizPart(T.quizMeRight, r.right));
      if (r.fix) box.append(quizPart(T.quizMeFix, r.fix));
      if (r.answer) box.append(quizPart(r.result === 'skipped' ? T.quizMeExplained : T.quizMeAnswer, r.answer));
      if (r.remember) box.append(quizPart(T.quizMeRemember, r.remember, 'qpart remember'));
      if (r.again) box.append(el('p', 'qback', T.quizMeComesBack));
      if (q.unsaved === q.at) box.append(notSaved());
      bar.append(main(Quiz.last(q) ? T.quizMeFinish : T.quizMeNext, Quiz.next, 'quiz-next'));
    } else if (q.step === 'done') {
      const list = el('ul', 'qresults'), keep = Quiz.toRemember(q), more = Quiz.deeperCount(q), tally = el('p', 'qtally');
      Quiz.tally(q).forEach(([mark, n]) => {
        const one = quizMark(mark);
        one.append(' · ' + n);
        tally.append(one);
      });
      Quiz.summary(q).forEach((x) => {
        const li = el('li');
        li.append(quizMark(x.result), ...quizText(x.question));
        list.append(li);
      });
      box.append(el('h2', '', Quiz.early(q) ? T.quizMeSoFar : T.quizMeDone), tally, el('p', '', T.quizMeCovered(q.covered, q.items)));
      if (q.unsaved !== null) box.append(notSaved());
      box.append(list);
      if (keep.length) {
        const part = el('div', 'qpart remember'), ul = el('ul');
        keep.forEach((s) => ul.append(el('li', '', s)));
        part.append(el('h3', '', T.quizMeRemember), ul);
        box.append(part);
      }
      if (more) bar.append(main(T.quizMeDeeper(more), Quiz.deeper, 'quiz-deeper'));
      bar.append(more ? button('btn small', T.quizMeAgain, () => setQuiz(Quiz.again(quiz)), 'quiz-again')
        : main(T.quizMeAgain, Quiz.again, 'quiz-again'));
    } else {
      const noMore = q.error === 'empty' && q.deeper;
      box.append(el('p', '', T.quizMeErrors[noMore ? 'noMore' : q.error === 'gone' && q.wait === 'quiz' ? 'goneItem'
        : q.error === 'offline' && !QUIZ_SERVED ? 'offlineHere' : q.error]));
      bar.append(noMore ? main(T.quizMeAgain, Quiz.again, 'quiz-again') : main(T.quizMeRetry, Quiz.retry, 'quiz-retry'));
    }
    bar.append(button('btn small', q.step === 'done' ? T.close : q.step === 'choose' ? T.cancel : T.quizMeEnd, endQuiz, 'quiz-end'));
    box.append(bar);
    // Last, so that nothing above moves when the saved results arrive.
    if (q.step === 'choose') box.append(el('div', 'qsaved'));
    return box;
  }

  // A file's path is shown as code: typeset() leaves what's in it as it is.
  function notSaved() {
    const file = quizSaved && quizSaved.file, p = el('p', 'qerror', T.quizMeNotSaved(file));
    if (file) p.append(' ', el('code', 'qpath', file));
    return p;
  }

  // Asks quiz.py what is saved of the quiz's item. A reply that comes late, or fails, shows nothing.
  let savedTurn = 0;
  async function askSaved() {
    const node = quiz.node, turn = ++savedTurn;
    if (quizSaved && quizSaved.node !== node) quizSaved = null;
    const got = Quiz.about((await quizPost('/about', { node })).r);
    if (!got || turn !== savedTurn || !quiz || quiz.node !== node) return;
    quizSaved = Object.assign({ node }, got);
    if (!quizAsks) drawSaved();
  }

  // Under the levels: what is left from last time, where the results are, and the ways to move them
  // or forget them. Only this part is drawn again, so the level and the focus stay as they are.
  function drawSaved(focus) {
    const box = quizDrawn && quizDrawn.el.querySelector('.qsaved');
    if (!box) return;
    const now = box.ownerDocument.activeElement;
    if (!focus && now && box.contains(now)) focus = now.dataset.field;
    if (!quizSaved) { box.replaceChildren(); return; }
    const { missed, known, all, file } = quizSaved, bar = el('div', 'actions'), where = el('p', 'qkeys', T.quizMeSavedIn);
    const ask = (what, then) => { quizAsks = what; drawSaved(then); };
    where.append(' ', el('code', 'qpath', file));
    const place = button('btn small', T.quizMePlace, () => (quizAsks === 'place' ? ask(null, 'quiz-place') : ask('place', 'quiz-place-folder')), 'quiz-place');
    place.setAttribute('aria-expanded', String(quizAsks === 'place'));
    bar.append(place);
    if (all) {
      const forget = button('btn small', T.quizMeForget, () => (quizAsks === 'forget' ? ask(null, 'quiz-forget') : ask('forget', 'quiz-forget-no')), 'quiz-forget');
      forget.setAttribute('aria-expanded', String(quizAsks === 'forget'));
      bar.append(forget);
    }
    box.replaceChildren(...(missed || known ? [el('p', '', T.quizMeLast(missed, known))] : []), where, bar);
    if (quizAsks === 'place') box.append(placeBox(file));
    if (quizAsks === 'forget') box.append(forgetBox());
    const to = focus && box.querySelector('[data-field="' + focus + '"]');
    if (to) to.focus({ preventScroll: true });
    if (to && to.tagName === 'INPUT') to.select();
  }

  // The line for what went wrong in one of the two boxes.
  function quizProblem() {
    const p = el('p', 'qerror');
    p.setAttribute('role', 'alert');
    return p;
  }

  function placeBox(file) {
    const box = el('div', 'qask'), label = el('label', 'field', T.quizMeFolder), input = el('input'), problem = quizProblem();
    const how = el('p', 'qkeys', T.quizMeFolderHow), mine = quiz.node;
    let busy = false;
    input.type = 'text';
    input.value = Quiz.folderOf(file);
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.dataset.field = 'quiz-place-folder';
    how.id = 'quizFolderHow';
    problem.id = 'quizFolderProblem';
    input.setAttribute('aria-describedby', how.id + ' ' + problem.id);
    label.append(input);
    const save = async () => {
      if (busy) return;
      busy = true;
      const got = await quizPost('/place', { folder: input.value.trim() }), moved = !got.error && got.r && got.r.file;
      busy = false;
      if (typeof moved === 'string' && moved && quizSaved) quizSaved = Object.assign({}, quizSaved, { file: moved });
      if (!quiz || quiz.node !== mine || !box.isConnected) return; // the quiz went on meanwhile
      if (!moved) {
        input.setAttribute('aria-invalid', 'true');
        problem.textContent = T.quizMeErrors[got.error || 'model'];
        input.focus({ preventScroll: true });
        return;
      }
      quizAsks = null;
      drawSaved('quiz-place');
      askSaved(); // the folder may have held results of this map: they are joined
    };
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.isComposing) return;
      e.preventDefault();
      if (!e.repeat) save();
    });
    box.append(label, how, problem, button('btn small', T.save, save, 'quiz-place-save'));
    return box;
  }

  function forgetBox() {
    const box = el('div', 'qask'), bar = el('div', 'actions'), problem = quizProblem();
    let busy = false;
    bar.append(button('btn small', T.quizMeForgetNo, () => { quizAsks = null; drawSaved('quiz-forget'); }, 'quiz-forget-no'),
      button('btn small danger', T.quizMeForgetYes, async () => {
        if (busy) return;
        busy = true;
        const got = await quizPost('/forget', {});
        busy = false;
        if (got.error) { problem.textContent = got.error === 'folder' ? T.quizMeForgetFailed : T.quizMeErrors[got.error]; return; }
        savedTurn++; // a reply still on its way counts them
        if (quizSaved) quizSaved = Object.assign({}, quizSaved, { missed: 0, known: 0, all: 0 });
        message(T.quizMeForgot);
        if (!box.isConnected) return;
        quizAsks = null;
        drawSaved('quiz-place');
      }, 'quiz-forget-yes'));
    box.append(el('p', '', T.quizMeForgetSure), bar, problem);
    return box;
  }

  function quizBox(q) {
    const input = el('textarea', 'qbox');
    input.dataset.field = 'quiz-answer';
    input.rows = 4;
    input.maxLength = Quiz.ANSWER_MAX;
    input.value = q.typed;
    input.placeholder = T.quizMeBox;
    input.setAttribute('aria-label', T.quizMeBox);
    input.addEventListener('input', () => {
      quiz = Quiz.type(quiz, input.value);
      quizDrawn.of = quiz; // the box shows it already
    });
    const send = () => {
      const next = Quiz.send(quiz);
      if (next === quiz) input.focus(); else setQuiz(next);
    };
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
      e.preventDefault();
      if (!e.repeat) send();
    });
    return { input, send };
  }

  // The Preset menu (in the root's panel): the kinds and statuses the map uses. Shown when the
  // page embeds the presets (maps built before Phase 5 have only their own, until rebuilt).
  function presetPick() {
    const ids = Object.keys(CATALOGUE);
    if (ids.length < 2) return null;
    const row = el('label', 'preset-pick');
    row.title = T.presetTip;
    const sel = el('select', 'btn small');
    sel.dataset.field = 'preset';
    const current = PRESET.id || 'generic';
    if (!own(CATALOGUE, current)) ids.unshift(current);
    ids.forEach((id) => {
      const o = el('option', '', (own(CATALOGUE, id) ? CATALOGUE[id].name : PRESET.name) || id);
      o.value = id;
      sel.append(o);
    });
    sel.value = current;
    sel.addEventListener('change', () => {
      if (!own(CATALOGUE, sel.value)) { sel.value = current; return; }
      const res = attempt(() => Edit.setPreset(data, CATALOGUE[sel.value]));
      if (!res) { sel.value = current; return; }
      if (commit(res.data, { panel: true })) {
        message(T.presetChanged(res.data.preset.name || res.data.preset.id, res.cleared), { actions: [[T.undo, undo]], tag: 'undo' });
      }
    });
    row.append(el('span', '', T.preset), sel);
    return row;
  }

  function setEditing(on) {
    finishTyping();
    editing = on;
    renderPanel();
    const target = panel.querySelector(on ? '[data-field="label"]' : '[data-field="edit"]');
    if (target) target.focus({ preventScroll: true });
  }

  function sourceLine(n) {
    const src = n.depth === 0 ? null : n.raw.src;
    const where = META.topic ? T.noSource : anchorText(src);
    if (!where) return null;
    const p = el('p', 'source', (META.topic ? '' : T.source + ': ') + where);
    const href = !META.topic && Core.webLink(META.sources, src);
    if (href) {
      const a = el('a', 'open-page', T.openPage);
      a.href = href;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      p.append(' · ', a);
    }
    return p;
  }

  function paragraphs(text) {
    return Core.paras(text).map((para) => el('p', '', para));
  }

  function renderRead(n) {
    const r = n.raw;
    panel.append(heading(n), el('h2', '', r.label), actions(n));
    const st = statusOf(r), kind = kindOf(r);
    if (st || kind) {
      const s = el('div', 'state');
      if (st) s.append(el('span', 'dot ' + toneOf(st)), el('span', '', STATUSES[st].label));
      if (kind) s.append(el('span', 'badge', kind.label));
      panel.append(s);
    }
    if (r.asked) panel.append(el('p', 'origin', (META.topic ? T.answerToTopic : T.answerTo)(r.asked)));
    else if (r.origin === 'claude' && !META.topic) panel.append(el('p', 'origin', T.byClaude));
    if (r.origin === 'user') panel.append(el('p', 'origin', T.byUser));
    if (r.origin !== 'user' && r.edited && r.edited.length) {
      const names = r.edited.map((f) => T.fieldNames[f] || f);
      panel.append(el('p', 'origin', T.youChanged(T.list(names))));
    }
    const box = refreshBox(n);
    if (box) panel.append(box);
    if (r.text) panel.append(...paragraphs(r.text));
    panel.append(...codeBlocks(r));

    if (r.list && r.list.length) {
      const ul = el('ul');
      r.list.forEach((item) => ul.append(el('li', '', item)));
      panel.append(ul);
    }
    const facts = (r.facts || []).slice();
    if (n.depth === 0) {
      if (META.focus) facts.push([T.focus, META.focus]);
      if (META.built) facts.push([T.built, META.built]);
    }
    if (facts.length) {
      const dl = el('dl');
      facts.forEach((f) => dl.append(el('dt', '', f[0]), el('dd', '', f[1])));
      panel.append(dl);
    }
    if (r.quiz && r.quiz.length) {
      // Claude's questions: the answer opens on a click, so the panel doubles as a self-test.
      const box = el('div', 'quiz');
      box.append(el('h3', '', T.quiz));
      r.quiz.forEach(([q, a]) => {
        const d = el('details');
        d.append(el('summary', '', q), el('p', '', a));
        box.append(d);
      });
      panel.append(box);
    }
    const typed = STUDY_ON ? Study.answersOf(data, n.id) : [];
    if (typed.length) panel.append(answersBox(typed));
    if (n.depth === 0) { const pick = presetPick(); if (pick) panel.append(pick); }
    if (r.tags && r.tags.length) {
      const tags = el('div', 'tags');
      r.tags.forEach((t) => tags.append(el('span', 'badge', t)));
      panel.append(tags);
    }
    if (r.notes) {
      const box = el('div', 'notes');
      box.append(el('h3', '', T.notes), ...paragraphs(r.notes));
      panel.append(box);
    }
    askList(n);

    linkList(n, false);
    if (n.kids.length) {
      panel.append(el('h3', '', T.inside));
      const ul = el('ul', 'nav');
      n.kids.forEach((c) => {
        const li = el('li');
        li.append(navButton(c, '', c.kids.length ? T.items(c.kids.length) : ''));
        ul.append(li);
      });
      panel.append(ul);
    }

    const where = sourceLine(n);
    if (where) panel.append(where);
    if (META.credit !== false) {
      const credit = el('p', 'credit');
      const a = el('a', '', T.credit);
      a.href = REPO;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      credit.append(a);
      panel.append(credit);
    }
  }

  // What a form field shows for a node.
  function fieldValue(r, field) {
    if (field === 'tags') return (r.tags || []).join(', ');
    if (field === 'kind') return r.kind && r.kind !== 'topic' ? r.kind : '';
    return r[field] == null ? '' : String(r[field]);
  }

  // A field edited in the form. The form stays as it is (the focus may be moving to the next
  // field); the map and the rest of the page update.
  function fieldChange(id, field, value, control) {
    const n = byId(id);
    if (!n) return;
    const next = attempt(() => Edit.update(data, id, { [field]: value }));
    if (next) commit(next, { panel: false });
    if (next) mathHint(value);
    const now = byId(id);
    if (control && now && control.value !== fieldValue(now.raw, field)) control.value = fieldValue(now.raw, field);
  }

  function renderForm(n) {
    const r = n.raw, id = n.id;
    panel.append(heading(n), actions(n));
    const field = (labelText, control, hint) => {
      const wrap = el('label', 'field');
      wrap.append(el('span', '', labelText), control);
      if (hint) wrap.append(el('small', '', hint));
      panel.append(wrap);
    };
    const textControl = (name, tag, rows) => {
      const c = el(tag);
      c.dataset.field = name;
      c.dataset.id = id;
      c.value = fieldValue(r, name);
      if (rows) c.rows = rows;
      c.addEventListener('change', () => fieldChange(id, name, c.value, c));
      return c;
    };

    const label = textControl('label', 'input');
    label.maxLength = Edit.MAX_LABEL;
    label.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); if (label.value !== fieldValue(byId(id).raw, 'label')) fieldChange(id, 'label', label.value, label); }
    });
    field(T.label, label);
    field(T.text, textControl('text', 'textarea', 4), r.origin === 'user' ? '' : T.textHint);
    field(T.notes, textControl('notes', 'textarea', 3));

    const choice = (name, empty, table, skip) => {
      const s = el('select');
      s.dataset.field = name;
      s.append(new Option(empty, ''));
      Object.keys(table).forEach((key) => { if (key !== skip) s.append(new Option(table[key].label || key, key)); });
      s.value = fieldValue(r, name);
      s.addEventListener('change', () => fieldChange(id, name, s.value, s));
      return s;
    };
    if (Object.keys(KINDS).length) field(T.kind, choice('kind', (KINDS.topic && KINDS.topic.label) || T.noKind, KINDS, 'topic'));
    if (Object.keys(STATUSES).length) field(T.status, choice('status', T.noStatus, STATUSES));
    field(T.tags, textControl('tags', 'input'), T.tagsHint);
    if (n.depth > 0) panel.append(colourField(n));

    if (n.depth > 0) {
      const where = placeChoice(n, 'parent', n.parent);
      where.addEventListener('change', () => moveTo(byId(id), where.value));
      const row = el('div', 'moverow');
      const i = n.parent.kids.indexOf(n);
      const up = button('btn small', '↑', () => moveTo(byId(id), n.parent.id, i - 1), 'up');
      const down = button('btn small', '↓', () => moveTo(byId(id), n.parent.id, i + 1), 'down');
      up.setAttribute('aria-label', T.up);
      down.setAttribute('aria-label', T.down);
      up.disabled = i === 0;
      down.disabled = i === n.parent.kids.length - 1;
      row.append(where, up, down);
      field(T.moveUnder, row);
    }
    linkList(n, true);
    const src = sourceLine(n);
    if (src) panel.append(src);
  }

  // The colour swatches: the branch palette, and for an item "Like its parent". A group, not a
  // label, so a click on the heading doesn't press the first swatch.
  function colourField(n) {
    const id = n.id, own = n.raw.color, branch = n.depth === 1;
    const wrap = el('div', 'field');
    wrap.setAttribute('role', 'group');
    wrap.setAttribute('aria-label', T.colour);
    const row = el('div', 'swatches');
    for (let c = 1; c <= Edit.COLORS; c++) {
      const b = button('swatch', '', () => runEdit(() => Edit.setColor(data, id, c)), 'colour-' + c);
      b.style.setProperty('--c', 'var(--b' + c + ')');
      b.title = T.colourNames[c - 1] || String(c);
      b.setAttribute('aria-label', b.title);
      b.setAttribute('aria-pressed', String(branch ? n.color === c : own === c));
      row.append(b);
    }
    if (!branch) {
      const like = button('btn small likeparent', T.likeParent, () => runEdit(() => Edit.setColor(data, id, null)), 'colour-parent');
      like.style.setProperty('--c', 'var(--b' + n.parent.color + ')');
      like.setAttribute('aria-pressed', String(!own));
      row.append(like);
    }
    wrap.append(el('span', '', T.colour), row, el('small', '', T.colourHint));
    return wrap;
  }

  // ---------------------------------------------------------------- links in the panel

  // The node's links, going out first. In Edit mode each can change type, label and direction,
  // or go. A suggestion from Claude can be accepted or rejected either way.
  function linkList(n, edit) {
    const mine = links.filter((o) => o.from === n).concat(links.filter((o) => o.to === n));
    if (!mine.length) return;
    const ul = el('ul', 'nav links');
    mine.forEach((o) => ul.append(linkRow(n, o, edit)));
    panel.append(el('h3', '', T.links), ul);
  }

  const phrase = (out, type) => (out ? '→ ' + T.linkOut[type] : '← ' + T.linkIn[type]);

  function linkRow(n, o, edit) {
    const out = o.from === n, other = out ? o.to : o.from, id = o.id;
    const li = el('li', 'linkrow' + (o.raw.suggested ? ' suggested' : '') + (o.type === 'contradicts' ? ' contradicts' : ''));
    if (!edit) {
      li.append(navButton(other, phrase(out, o.type), [o.raw.label, o.raw.origin === 'user' ? T.yours : ''].filter(Boolean).join(' · ')));
    } else {
      const type = el('select');
      type.dataset.field = 'link-type-' + id;
      type.setAttribute('aria-label', T.linkType);
      Edit.LINK_TYPES.forEach((k) => type.append(new Option(phrase(out, k), k)));
      type.value = o.type;
      type.addEventListener('change', () => runEdit(() => Edit.updateLink(data, id, { type: type.value })));
      const reverse = button('btn small', '⇄', () => runEdit(() => Edit.updateLink(data, id, { reverse: true })), 'link-reverse-' + id);
      reverse.setAttribute('aria-label', T.reverse);
      reverse.title = T.reverse;
      const del = button('btn small danger', '×', () => deleteLink(id, T.unlinked), 'link-delete-' + id);
      del.setAttribute('aria-label', T.deleteLink);
      del.title = T.deleteLink;
      const label = el('input');
      label.dataset.field = 'link-label-' + id;
      label.value = o.raw.label || '';
      label.maxLength = Edit.MAX_LINK_LABEL;
      label.placeholder = T.linkLabel;
      label.setAttribute('aria-label', T.linkLabel);
      label.addEventListener('change', () => runEdit(() => Edit.updateLink(data, id, { label: label.value })));
      label.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); label.blur(); } });
      const row = el('div', 'linkedit');
      row.append(type, reverse, del);
      li.append(navButton(other, '', ''), row, label);
    }
    if (o.raw.suggested) {
      const box = el('div', 'suggest');
      const bar = el('div', 'actions');
      bar.append(button('btn small', T.accept, () => { if (runEdit(() => Edit.acceptLink(data, id))) message(T.accepted); }, 'accept-' + id),
        button('btn small danger', T.reject, () => deleteLink(id, T.rejected), 'reject-' + id));
      box.append(el('small', '', T.suggested), bar);
      li.append(box);
    }
    return li;
  }

  function deleteLink(id, text) {
    if (runEdit(() => Edit.removeLink(data, id))) message(text, { actions: [[T.undo, undo]], tag: 'undo' });
  }

  // The "+ Link" form. While it's open, clicking an item on the map picks it as the other end.
  function startLink(n) {
    if (!n) return;
    finishTyping();
    linking = { from: n.id, to: null, type: 'relates', label: '' };
    helpOpen = false;
    changesOpen = false;
    copyText = null;
    askDelete = null;
    if (selectedId !== n.id) select(n, false, false);
    mapEl.classList.add('picking');
    renderPanel();
    const first = panel.querySelector('[data-field="link-to"]');
    if (first) first.focus({ preventScroll: true });
    scrollToPanel();
  }

  function stopLink(redraw) {
    linking = null;
    mapEl.classList.remove('picking');
    if (redraw !== false) renderPanel();
  }

  function pickTarget(n) {
    if (!linking) return false;
    if (n.id !== linking.from) {
      linking.to = n.id;
      renderPanel();
      const add = panel.querySelector('[data-field="link-add"]');
      if (add) add.focus({ preventScroll: true });
    }
    return true;
  }

  function renderLinkForm() {
    const from = byId(linking.from), state = linking;
    panel.append(heading(from), el('h2', '', T.linkFrom(from.raw.label)));
    const field = (labelText, control, hint) => {
      const wrap = el('label', 'field');
      wrap.append(el('span', '', labelText), control);
      if (hint) wrap.append(el('small', '', hint));
      panel.append(wrap);
    };
    const add = button('btn small', T.add, finishLink, 'link-add');
    add.disabled = !state.to;
    const to = el('select');
    to.dataset.field = 'link-to';
    to.append(new Option(T.linkPick, ''));
    nodes.forEach((m) => { if (m !== from) to.append(new Option('  '.repeat(m.depth) + m.raw.label, m.id)); });
    to.value = state.to || '';
    to.addEventListener('change', () => { state.to = to.value || null; add.disabled = !state.to; });
    field(T.linkTo, to, T.linkPickHint);
    const type = el('select');
    type.dataset.field = 'link-type';
    Edit.LINK_TYPES.forEach((k) => type.append(new Option(phrase(true, k), k)));
    type.value = state.type;
    type.addEventListener('change', () => { state.type = type.value; });
    field(T.linkType, type);
    const label = el('input');
    label.dataset.field = 'link-label';
    label.value = state.label;
    label.maxLength = Edit.MAX_LINK_LABEL;
    label.addEventListener('input', () => { state.label = label.value; });
    label.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); finishLink(); } });
    field(T.linkLabel, label);
    const bar = el('div', 'actions');
    bar.append(add, button('btn small', T.cancel, () => { stopLink(); focusNode(from.id); }, 'link-cancel'));
    panel.append(bar);
  }

  function finishLink() {
    const l = linking;
    if (!l || !l.to) return;
    const res = attempt(() => Edit.addLink(data, l.from, l.to, l.type, l.label));
    if (!res) return;
    const a = byId(l.from).raw.label, b = byId(l.to).raw.label;
    stopLink(false);
    commit(res.data, { panel: true });
    message(T.linked(a, b), { actions: [[T.undo, undo]], tag: 'undo' });
    focusNode(l.from);
  }

  function renderHelp() {
    const dl = el('dl', 'keys');
    T.help.filter(([k]) => STUDY_ON || k !== T.study).forEach(([k, v]) => dl.append(el('dt', '', k), el('dd', '', v)));
    panel.append(el('h2', '', T.helpTitle), dl, button('btn small', T.close, () => toggleHelp(false), 'close-help'));
  }

  function toggleHelp(on) {
    helpOpen = on === undefined ? !helpOpen : on;
    copyText = null;
    renderPanel();
    if (helpOpen) scrollToPanel();
  }

  function renderCopyBox() {
    panel.append(el('h2', '', T.copyTitle), el('p', '', T.copyHere));
    const box = el('textarea', 'copybox');
    box.readOnly = true;
    box.rows = 14;
    box.value = copyText;
    panel.append(box, button('btn small', T.close, () => { copyText = null; renderPanel(); }, 'close-copy'));
    setTimeout(() => { box.focus(); box.select(); }, 0);
  }

  // A list of the places a node (or what's inside it) can go: every node outside it.
  function placeChoice(n, fieldName, current) {
    const banned = new Set();
    (function walk(m) { banned.add(m.id); m.kids.forEach(walk); })(n);
    const where = el('select');
    where.dataset.field = fieldName;
    nodes.forEach((m) => {
      if (banned.has(m.id)) return;
      const o = new Option('  '.repeat(m.depth) + m.raw.label, m.id);
      o.selected = m === current;
      where.append(o);
    });
    return where;
  }

  function renderAskDelete(n) {
    const id = n.id;
    let inside = 0;
    (function walk(m) { m.kids.forEach((c) => { inside++; walk(c); }); })(n);
    panel.append(heading(n), el('h2', '', T.deleteAsk(n.raw.label)), el('p', '', T.deleteHas(inside)));
    const where = placeChoice(n, 'inside-to', n.parent);
    const wrap = el('label', 'field');
    wrap.append(el('span', '', T.moveInsideUnder), where);
    const bar = el('div', 'actions');
    bar.append(
      button('btn small', T.keepInside, () => removeNode(byId(id), 'keep', where.value), 'keep-inside'),
      button('btn small danger', T.deleteAll, () => removeNode(byId(id), 'all'), 'delete-all'),
      button('btn small', T.cancel, () => { askDelete = null; renderPanel(); focusNode(id); }, 'cancel-delete'));
    panel.append(wrap, bar);
  }

  // ---------------------------------------------------------------- after a refresh

  function runEdit(fn) {
    const next = attempt(fn);
    return !!next && commit(next, { panel: true });
  }

  function showValue(v) {
    if (v == null || v === '' || (Array.isArray(v) && !v.length)) return T.noValue;
    if (Array.isArray(v)) {
      return v.map((x) => (Array.isArray(x) ? x.join(': ') : x && typeof x === 'object' ? String(x.text || '') : String(x)))
        .join(Array.isArray(v[0]) || (v[0] && typeof v[0] === 'object') ? '\n' : ', ');
    }
    return String(v);
  }

  // The ids the "What changed" view lists, in map order, with the ones that need a look first.
  function changeGroups() {
    const rf = data.refresh || {};
    const inMap = (ids) => nodes.filter((m) => ids.has(m.id));
    const look = new Set(Object.keys(rf.conflicts || {}).concat(rf.undone || [], rf.rehomed || []));
    nodes.forEach((m) => { if (m.raw.stale) look.add(m.id); });
    return {
      answers: inMap(new Set((data.answered || {}).items || [])),
      look: inMap(look),
      added: inMap(new Set(rf.added || [])),
      updated: inMap(new Set(Object.keys(rf.updated || {}))),
      moved: inMap(new Set(Object.keys(rf.moved || {}))),
      removed: rf.removed || []
    };
  }

  function changeCount() {
    const g = changeGroups(), seen = new Set();
    [g.answers, g.look, g.added, g.updated, g.moved].forEach((list) => list.forEach((m) => seen.add(m.id)));
    return seen.size + g.removed.length;
  }

  function updateChangesButton() {
    const b = $('changes');
    const k = changeCount();
    b.hidden = !k && !(data.refresh && data.refresh.dropped);
    b.textContent = T.changesCount(k);
    b.setAttribute('aria-pressed', String(changesOpen));
    if (b.hidden && changesOpen) { changesOpen = false; renderPanel(); }
  }

  function toggleChanges(on) {
    finishTyping();
    changesOpen = on === undefined ? !changesOpen : on;
    helpOpen = false;
    copyText = null;
    askDelete = null;
    renderPanel();
    updateChangesButton();
    if (changesOpen) scrollToPanel();
  }

  function renderChanges() {
    const rf = data.refresh || {}, g = changeGroups();
    panel.append(el('h2', '', T.changes));
    if (data.answered) panel.append(el('p', '', T.answeredOn(data.answered.at || '')));
    if (data.refresh) panel.append(el('p', '', T.refreshedOn(rf.at || '', rf.since || '')));
    const group = (title, list, note) => {
      if (!list.length) return;
      const ul = el('ul', 'nav');
      list.forEach((m) => {
        const li = el('li'), b = navButton(m, '', note ? note(m) : '');
        // Going to a node leaves this list, even when that node was already selected.
        b.addEventListener('click', () => { if (changesOpen) toggleChanges(false); });
        li.append(b);
        ul.append(li);
      });
      panel.append(el('h3', '', title), ul);
    };
    group(T.groupAnswers, g.answers, (m) => m.raw.asked || '');
    group(T.groupLook, g.look, (m) => T.tag[changeOf(m.raw)] || '');
    group(T.groupAdded, g.added);
    group(T.groupUpdated, g.updated, (m) => Object.keys(rf.updated[m.id]).map((f) => T.fieldNames[f] || f).join(', '));
    group(T.groupMoved, g.moved);
    if (g.removed.length) {
      const ul = el('ul');
      g.removed.forEach((r) => ul.append(el('li', '', r.label || r.id)));
      panel.append(el('h3', '', T.groupRemoved), ul);
    }
    if (rf.dropped) panel.append(el('p', 'origin', T.dropped(rf.dropped)));
    const bar = el('div', 'actions');
    if (data.refresh || data.answered) bar.append(button('btn small', T.markSeen, markSeen, 'mark-seen'));
    bar.append(button('btn small', T.close, () => toggleChanges(false), 'close-changes'));
    panel.append(bar);
  }

  // The answers typed on an item in study mode, newest first: the question, what you typed, your
  // result, and Claude's grade and note once it has graded them.
  const ANSWERS_SHOWN = 6;
  function answersBox(list) {
    const box = el('div', 'answers');
    box.append(el('h3', '', T.yourAnswers));
    const ul = el('ul');
    const words = RESULT_WORD();
    list.slice().reverse().slice(0, ANSWERS_SHOWN).forEach((a) => {
      const li = el('li');
      li.append(el('span', 'a-q', a.front), el('span', 'a-typed', '“' + a.typed + '”'),
        el('span', 'a-meta', a.at + ' · ' + T.youSaid(words[a.said]) + (a.grade ? '' : ' · ' + T.waitingClaude)));
      if (a.grade) li.append(el('span', 'a-grade ' + a.grade.verdict, T.claudeGrade(words[a.grade.verdict], a.grade.note)));
      ul.append(li);
    });
    box.append(ul);
    if (list.length > ANSWERS_SHOWN) box.append(el('p', 'a-more', T.olderAnswers(list.length - ANSWERS_SHOWN)));
    return box;
  }

  function markSeen() {
    const next = attempt(() => Edit.clearRefresh(data));
    if (!next) return;
    changesOpen = false;
    if (commit(next, { panel: true })) message(T.seen, { actions: [[T.undo, undo]], tag: 'undo' });
  }

  // What the last refresh did to this node, with the choices it leaves to the user.
  function refreshBox(n) {
    const r = n.raw, rf = data.refresh || {}, id = n.id, at = rf.at || '';
    const box = el('div', 'refreshbox');
    const choices = (...list) => {
      const bar = el('div', 'actions');
      list.forEach((b) => bar.append(b));
      box.append(bar);
    };
    if (r.stale) {
      box.append(el('p', '', T.stale));
      choices(button('btn small', T.keepAsMine, () => runEdit(() => Edit.adopt(data, id)), 'adopt'),
        button('btn small danger', T.remove, () => removeNode(byId(id)), 'remove-stale'));
    }
    const conflicts = (rf.conflicts || {})[id] || {};
    Object.keys(conflicts).forEach((field) => {
      const orig = r.orig || {};
      const target = field === 'parent' ? byId(orig.parent) : null;
      box.append(el('p', '', field === 'parent'
        ? T.conflictPlace(target ? target.raw.label : String(orig.parent))
        : T.conflict(field, showValue(orig[field]))));
      const useSource = button('btn small', T.useSource, () => runEdit(() => Edit.resolveConflict(data, id, field, 'source')), 'use-source');
      useSource.disabled = !own(orig, field) || (field === 'parent' && !target);
      choices(useSource, button('btn small', T.keepMine, () => runEdit(() => Edit.resolveConflict(data, id, field, 'mine')), 'keep-mine'));
    });
    if (has(rf.undone, id)) box.append(el('p', '', T.undone));
    if (has(rf.rehomed, id)) box.append(el('p', '', T.rehomed));
    if (has(rf.added, id)) box.append(el('p', '', T.newFromSource(at)));
    const updated = (rf.updated || {})[id];
    if (updated) {
      box.append(el('p', '', T.updatedOn(at)));
      Object.keys(updated).forEach((field) => {
        const before = el('div', 'before');
        const was = updated[field];
        before.append(el('h3', '', T.before(field)), ...(field === 'code' && Array.isArray(was) && was.length
          ? codeBlocks({ code: was }) : paragraphs(showValue(was))));
        box.append(before);
      });
    }
    if (rf.moved && own(rf.moved, id)) {
      const from = byId(rf.moved[id]);
      box.append(el('p', '', T.movedBySource(from ? from.raw.label : String(rf.moved[id]))));
    }
    return box.childNodes.length ? box : null;
  }

  // ---------------------------------------------------------------- search and status filter

  let activeStatus = 'all';

  const open = (n) => { if (n.depth > 0 && !n.open && n.kids.length) { n.open = true; openState.set(n.id, true); } };

  // Focus mode lights the item's path to the centre, everything inside it, the items those link
  // to and the paths to them. The paths to linked items are unfolded, so they show.
  function focusLit(n) {
    const lit = new Set(), inside = new Set();
    const up = (m, unfold) => {
      for (let p = m; p; p = p.parent) {
        lit.add(p);
        if (unfold && p !== m) open(p);
      }
    };
    (function walk(m) { inside.add(m); lit.add(m); m.kids.forEach(walk); })(n);
    up(n, false);
    links.forEach((o) => {
      if (inside.has(o.from)) up(o.to, true);
      if (inside.has(o.to)) up(o.from, true);
    });
    return lit;
  }

  function setFocus(id) {
    focusId = id && byId(id) ? id : null;
    filter(true);
    if (focusId) fitTo(Array.from(focusSet));
    links.forEach(linkState);
    renderPanel();
  }

  // Search and the status chips dim what doesn't match; focus mode dims what's outside it. An
  // item is dimmed if either dims it.
  function filter(animate) {
    const q = $('search').value.trim().toLowerCase();
    const on = q !== '' || activeStatus !== 'all';
    const lit = new Set();
    let hits = 0;
    items.forEach((n) => {
      const ok = (activeStatus === 'all' || n.raw.status === activeStatus) && (q === '' || n.hay.includes(q));
      if (!ok) return;
      hits++;
      for (let p = n; p; p = p.parent) {
        lit.add(p);
        if (on && p !== n) open(p);
      }
    });
    const focused = focusId ? byId(focusId) : null;
    if (focusId && !focused) focusId = null;
    focusSet = focused ? focusLit(focused) : null;
    const dims = (n) => (on && !lit.has(n)) || (!!focusSet && !focusSet.has(n)) || (!!presentSet && !presentSet.has(n));
    nodes.forEach((n) => {
      const dim = dims(n);
      n.filtered = on && !lit.has(n); // the outline leaves these out
      n.dimmed = dim;
      n.el.classList.toggle('dim', dim);
      if (n.path) n.path.classList.toggle('dim', dim);
    });
    links.forEach((o) => {
      const dim = dims(o.from) || dims(o.to);
      [o.path, o.text].forEach((e) => e.classList.toggle('dim', dim));
    });
    const says = [];
    if (on) says.push(hits ? T.matches(hits, items.length) : T.noMatch);
    if (focused && !presenting) says.push(T.focusOn(focused.raw.label));
    $('result').textContent = says.join(' ');
    layout(animate);
  }

  // ---------------------------------------------------------------- study mode

  // One card at a time in place of the board, which would show the answers: the question and a box
  // for your answer, then the map's answer, the key terms your answer has and misses, and Not yet,
  // Partly or Knew it, the one the check suggests marked. Each answer goes into the map's study
  // data (and in the study preset, the status), with what you typed, kept for Claude to grade
  // (/doc-to-map study); a whole session is one undo step, and the draft keeps it.
  const studyEl = $('study');
  let studying = null; // { ids, at, shown, typed, result, knew, partly, missed, first, scopeId }
  const RESULT_WORD = () => ({ knew: T.knewIt, partly: T.partly, not: T.notYet });

  const todayIso = () => {
    const d = new Date(), two = (x) => String(x).padStart(2, '0');
    return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate());
  };

  function startStudy(scopeId, only) {
    finishTyping();
    if (linking) stopLink();
    if (presenting) stopPresent();
    const ids = (only || Study.order(Study.items(data, scopeId), data.study)).filter((id) => byId(id));
    if (!ids.length) { message(T.studyNothing); return; }
    studying = { ids, at: 0, shown: false, typed: '', result: null, knew: 0, partly: [], missed: [], first: true, scopeId };
    document.querySelector('.app').classList.add('study-on');
    studyEl.hidden = false;
    mapEl.inert = true;
    outlineEl.inert = true;
    renderStudy();
  }

  function stopStudy() {
    if (!studying) return;
    studying = null;
    document.querySelector('.app').classList.remove('study-on');
    studyEl.hidden = true;
    studyEl.replaceChildren();
    outlineEl.inert = false;
    showView();
    renderPanel();
    if (outlineOn) focusOutline(); else focusNode(selectedId || root.id);
  }

  function studyButton(text, key, onClick, field, cls) {
    const b = button('btn ' + (cls || ''), text, onClick, field);
    if (key) b.append(el('small', '', ' ' + key));
    return b;
  }

  function renderStudy() {
    drawStudy();
    typeset(studyEl);
  }
  const studyFront = (c) => (c.kind === 'kids' ? T.whatsInside(c.front) : c.front);

  function drawStudy() {
    const s = studying;
    const card = el('div', 'scard');
    const head = el('div', 'shead');
    head.append(el('span', 'sprog', s.at < s.ids.length ? T.studyProgress(s.at + 1, s.ids.length) : ''),
      button('btn small', T.endStudy, stopStudy, 'end-study'));
    card.append(head);
    studyEl.replaceChildren(card);
    if (s.at >= s.ids.length) {
      const again = s.missed.concat(s.partly);
      card.append(el('h2', 'sfront', T.studyDone(s.ids.length, s.knew, s.partly.length, s.missed.length)));
      const waiting = Study.ungraded(data).length;
      if (waiting) card.append(el('p', 'skeys', T.studyWaiting(waiting)));
      if (isDirty()) card.append(el('p', 'skeys', T.studySave));
      const row = el('div', 'sbtns');
      const order = Study.order(again, data.study);
      if (again.length) row.append(studyButton(T.studyAgain(again.length), '', () => startStudy(s.scopeId, order), 'study-again', 'primary'));
      row.append(studyButton(T.close, '', stopStudy, 'close-study'));
      card.append(row);
      row.firstChild.focus();
      return;
    }
    const id = s.ids[s.at];
    const c = Study.pick(data, id);
    if (!c) { s.at++; renderStudy(); return; }
    if (c.path.length) {
      const path = el('p', 'spath');
      c.path.forEach((x, i) => path.append(i ? ' › ' : '', x));
      card.append(path);
    }
    card.append(el('h2', 'sfront', studyFront(c)));
    if (c.kind === 'quiz') card.append(el('p', 'sby', T.questionByClaude));
    if (!s.shown) {
      // Enter in the box checks what you typed; with nothing typed it just shows the answer.
      const box = el('textarea', 'sanswer');
      box.rows = 3;
      box.maxLength = Study.TYPED_MAX;
      box.placeholder = T.typeAnswer;
      box.setAttribute('aria-label', T.yourAnswer);
      box.dataset.field = 'typed';
      box.value = s.typed;
      box.addEventListener('input', () => { s.typed = box.value; });
      const row = el('div', 'sbtns');
      row.append(studyButton(T.check, T.keyEnter, () => checkAnswer(box.value), 'check-answer', 'primary'),
        studyButton(T.showAnswer, '', showAnswer, 'show-answer'));
      card.append(box, row, el('p', 'skeys', T.studyKeys));
      box.focus();
      return;
    }
    if (s.typed.trim()) {
      const mine = el('div', 'styped');
      mine.append(el('h3', '', T.yourAnswer), ...paragraphs(s.typed.trim()));
      card.append(mine);
    }
    const back = el('div', 'sback');
    back.setAttribute('aria-live', 'polite');
    if (s.typed.trim()) back.append(el('h3', '', T.mapSays));
    const b = c.back;
    if (b.text) back.append(...paragraphs(b.text));
    if (b.code) back.append(...codeBlocks({ code: b.code, kind: (byId(id) || { raw: {} }).raw.kind }));
    if (b.facts && b.facts.length) {
      const dl = el('dl');
      b.facts.forEach((f) => dl.append(el('dt', '', f[0]), el('dd', '', f[1])));
      back.append(dl);
    }
    [b.list, b.kids].forEach((list) => {
      if (!list || !list.length) return;
      const ul = el('ul');
      list.forEach((x) => ul.append(el('li', '', x)));
      back.append(ul);
    });
    card.append(back);
    const r = s.result;
    if (r && r.of) {
      const terms = el('div', 'sterms');
      terms.append(el('span', 'scount', T.keyTerms(r.found, r.of)));
      r.terms.forEach((t) => {
        const chip = el('span', 'sterm ' + (t.found ? 'found' : 'missed'), (t.found ? '✓ ' : '') + t.term);
        chip.title = t.found ? T.termFound : T.termMissed;
        terms.append(chip);
      });
      card.append(terms);
    }
    const graded = Study.lastGraded(data, id, c.key);
    if (graded) card.append(el('p', 'sclaude', T.claudeOnLast(RESULT_WORD()[graded.grade.verdict], graded.grade.note)));
    const row = el('div', 'sbtns');
    const pick = r && r.suggest;
    [['not', T.notYet, '1', 'not-yet'], ['partly', T.partly, '2', 'partly'], ['knew', T.knewIt, '3', 'knew-it']].forEach(([res, label, key, field]) => {
      row.append(studyButton(label, key, () => answer(res), field, pick === res ? 'primary suggested' : ''));
    });
    if (pick) card.append(el('p', 'ssuggest', T.suggests(RESULT_WORD()[pick])));
    card.append(row, el('p', 'skeys', T.studyKeysBack));
    const first = row.querySelector('.suggested');
    if (first) first.focus(); else studyEl.focus({ preventScroll: true });
  }

  function showAnswer() {
    if (!studying || studying.shown || studying.at >= studying.ids.length) return;
    studying.shown = true;
    studying.result = null;
    studying.typed = '';
    renderStudy();
  }

  function checkAnswer(typed) {
    const s = studying;
    if (!s || s.shown || s.at >= s.ids.length) return;
    if (!String(typed).trim()) { showAnswer(); return; }
    const c = Study.pick(data, s.ids[s.at]);
    s.typed = String(typed);
    s.result = c ? Study.check(s.typed, c) : null;
    s.shown = true;
    renderStudy();
  }

  function answer(result) {
    const s = studying;
    if (!s || !s.shown || s.at >= s.ids.length) return;
    const id = s.ids[s.at];
    const c = Study.pick(data, id);
    const typed = s.typed.trim() && c ? { card: c.key, front: studyFront(c), typed: s.typed, check: s.result && s.result.of ? s.result : null } : null;
    const next = attempt(() => Study.record(data, id, result, todayIso(), typed));
    if (next) {
      commit(next, { merge: !s.first, panel: false });
      s.first = false;
    }
    if (result === 'knew') s.knew++; else if (result === 'partly') s.partly.push(id); else s.missed.push(id);
    s.at++;
    s.shown = false;
    s.typed = '';
    s.result = null;
    renderStudy();
  }

  studyEl.addEventListener('keydown', (e) => {
    if (!studying || e.ctrlKey || e.metaKey || e.altKey) return;
    const inBox = e.target.dataset && e.target.dataset.field === 'typed';
    if (e.key === 'Escape') { e.preventDefault(); stopStudy(); return; }
    if (inBox) {
      // Enter checks (an empty box shows the answer); Shift+Enter starts a new line.
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); checkAnswer(e.target.value); }
      return;
    }
    // Off the box, Space and Enter show the answer; on a button they press it.
    const onButton = e.target.tagName === 'BUTTON';
    if (!studying.shown && !onButton && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); showAnswer(); }
    else if (studying.shown && ['1', '2', '3'].includes(e.key)) { e.preventDefault(); answer(['not', 'partly', 'knew'][Number(e.key) - 1]); }
  });

  // After /doc-to-map study: what Claude graded, with the items to study again.
  function gradedMessage() {
    const g = data.graded;
    if (!g || studying) return;
    const done = (data.answers || []).filter((a) => (g.ids || []).includes(a.id) && a.grade);
    if (!done.length) return;
    const count = (v) => done.filter((a) => a.grade.verdict === v).length;
    const again = [...new Set(done.filter((a) => a.grade.verdict !== 'knew').map((a) => a.node))].filter((x) => byId(x));
    const acts = [];
    if (again.length) acts.push([T.studyThem, () => startStudy(null, Study.order(again, data.study))]);
    acts.push([T.gradedSeen, () => { const next = attempt(() => Edit.clearGraded(data)); if (next) commit(next, { panel: true }); }]);
    message(T.gradedOn(done.length, count('knew'), count('partly'), count('not')), { actions: acts, sticky: true, tag: 'graded' });
  }

  // ---------------------------------------------------------------- present mode

  // Full screen when the browser allows it, without the toolbars and the panel: the items shown
  // now (folds and Levels decide how many), in outline order, one step at a time from the
  // selected item. Each step fits the item and what's shown inside it, dims the rest and shows
  // its label and text in a caption. The first step, the centre, shows the whole map.
  const caption = $('caption');
  let presenting = null; // { steps, at, full }
  let presentSet = null; // the nodes a step keeps lit

  function presentSteps() {
    const out = [];
    (function walk(n) { if (!n.el.hidden) out.push(n.id); n.kids.forEach(walk); })(root);
    return out;
  }

  function startPresent() {
    if (presenting) return;
    finishTyping();
    if (linking) stopLink();
    if (studying) stopStudy();
    if (outlineOn) setView(false);
    const steps = presentSteps();
    presenting = { steps, at: Math.max(0, steps.indexOf(selectedId)), full: false };
    focusId = null;
    const app = document.querySelector('.app');
    app.classList.add('present-on');
    caption.hidden = false;
    if (app.requestFullscreen) {
      const p = app.requestFullscreen();
      if (p && p.then) p.then(() => { if (presenting) presenting.full = true; }, () => {});
    }
    mapEl.focus({ preventScroll: true });
    presentTo(presenting.at);
  }

  function stopPresent() {
    if (!presenting) return;
    const was = presenting;
    presenting = null;
    presentSet = null;
    document.querySelector('.app').classList.remove('present-on');
    caption.hidden = true;
    caption.replaceChildren();
    if (was.full && document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
    filter(false);
    renderPanel();
    const n = byId(selectedId);
    if (n) { showNode(n); n.sel.focus({ preventScroll: true }); } else mapEl.focus({ preventScroll: true });
  }

  // The item, the path to the centre and what's inside it stay lit.
  function presentLit(n) {
    const lit = new Set();
    for (let p = n; p; p = p.parent) lit.add(p);
    (function walk(m) { lit.add(m); m.kids.forEach(walk); })(n);
    return lit;
  }

  function presentTo(i) {
    const p = presenting;
    if (!p || !p.steps.length || i < 0) return;
    p.at = Math.min(p.steps.length - 1, i);
    const n = byId(p.steps[p.at]);
    if (!n) return;
    presentSet = n.depth === 0 ? null : presentLit(n);
    select(n, false);
    renderCaption(n);
    filter(false);
    const inside = [];
    (function walk(m) { inside.push(m); m.kids.forEach(walk); })(n);
    presentFit(inside);
  }

  // Fits the nodes above the caption, at most 1.5×.
  function presentFit(list) {
    const vis = list.filter((m) => !m.el.hidden);
    if (!vis.length) return;
    const vw = mapEl.clientWidth || 1, vh = (mapEl.clientHeight || 1) - (caption.offsetHeight ? caption.offsetHeight + 24 : 0);
    const minX = Math.min(...vis.map((m) => m.tx)), maxX = Math.max(...vis.map((m) => m.tx + m.w));
    const minY = Math.min(...vis.map((m) => m.ty - m.h / 2)), maxY = Math.max(...vis.map((m) => m.ty + m.h / 2));
    const W = Math.max(1, maxX - minX), H = Math.max(1, maxY - minY);
    const z = Math.max(0.25, Math.min(1.5, (vw - PAD * 2) / W, (Math.max(80, vh) - PAD * 2) / H));
    view.z = z;
    view.x = vw / 2 - (minX + W / 2) * z;
    view.y = Math.max(80, vh) / 2 - (minY + H / 2) * z;
    autoFit = false;
    applyView();
  }

  function renderCaption(n) {
    const p = presenting;
    const bar = el('div', 'pbar');
    const prev = button('btn small', '‹', () => presentTo(p.at - 1), 'prev');
    const next = button('btn small', '›', () => presentTo(p.at + 1), 'next');
    prev.setAttribute('aria-label', T.presentBack);
    next.setAttribute('aria-label', T.presentNext);
    prev.disabled = p.at === 0;
    next.disabled = p.at === p.steps.length - 1;
    bar.append(el('span', 'pcount', T.studyProgress(p.at + 1, p.steps.length)), el('span', 'spacer'), prev, next,
      button('btn small', T.endPresent, stopPresent, 'end-present'));
    const body = el('div', 'pbody');
    body.append(el('h2', '', n.raw.label));
    if (n.depth === 0 && META.subtitle) body.append(el('p', 'psub', META.subtitle));
    if (n.raw.text) body.append(...paragraphs(n.raw.text));
    body.append(...codeBlocks(n.raw));
    caption.replaceChildren(bar, typeset(body));
    caption.scrollTop = 0; // each step starts at its top
  }

  // Keys while presenting go to the presentation, never to the map's editing keys.
  document.addEventListener('keydown', (e) => {
    if (!presenting || e.ctrlKey || e.metaKey || e.altKey) return;
    const p = presenting;
    const step = { ArrowRight: 1, ArrowDown: 1, ' ': 1, PageDown: 1, Enter: 1, ArrowLeft: -1, ArrowUp: -1, PageUp: -1, Backspace: -1 }[e.key];
    const onButton = e.target.tagName === 'BUTTON' && e.target.closest('.caption');
    if (e.key === 'Tab' || (onButton && (e.key === ' ' || e.key === 'Enter'))) { e.stopPropagation(); return; }
    e.preventDefault();
    e.stopPropagation();
    if (step) presentTo(p.at + step);
    else if (e.key === 'Home') presentTo(0);
    else if (e.key === 'End') presentTo(p.steps.length - 1);
    else if (e.key === 'Escape') stopPresent();
  }, true);

  document.addEventListener('fullscreenchange', () => {
    if (presenting && presenting.full && !document.fullscreenElement) stopPresent();
  });
  window.addEventListener('resize', () => { if (presenting) presentTo(presenting.at); });

  // ---------------------------------------------------------------- outline view

  // The same tree as nested lists, for reading on a phone or with a screen reader. It shares
  // the selection, the folds, search and the panel with the map, and is drawn again after each
  // layout while it shows. The map stays laid out behind it (hidden and inert), so switching
  // back is instant. The pick is kept by this browser, like the theme.
  const VIEW_KEY = 'doc-to-map:view';
  const outlineEl = $('outline');
  let outlineOn = false;
  try { outlineOn = localStorage.getItem(VIEW_KEY) === 'outline'; } catch (e) { /* the map */ }

  function setView(outline) {
    if (outline === outlineOn) return;
    outlineOn = outline;
    try {
      if (outline) localStorage.setItem(VIEW_KEY, 'outline'); else localStorage.removeItem(VIEW_KEY);
    } catch (e) { /* kept for this visit only */ }
    showView();
    if (outline) {
      renderOutline();
      focusOutline();
    } else {
      layout(false);
      const n = byId(selectedId);
      if (n && !n.el.hidden) { showNode(n); n.sel.focus({ preventScroll: true }); }
    }
  }

  function showView() {
    outlineEl.hidden = !outlineOn;
    mapEl.classList.toggle('behind', outlineOn);
    mapEl.inert = outlineOn;
    document.querySelector('.app').classList.toggle('outline-on', outlineOn);
    $('viewPick').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String((b.dataset.view === 'outline') === outlineOn)));
  }

  function renderOutline() {
    if (!outlineOn) return;
    const hadFocus = outlineEl.contains(document.activeElement);
    const top = outlineEl.scrollTop;
    outlineEl.replaceChildren(typeset(outlineTree(root, {})));
    outlineEl.scrollTop = top;
    if (hadFocus) focusOutline();
  }

  function focusOutline() {
    const b = outlineEl.querySelector('.o-sel[tabindex="0"]') || outlineEl.querySelector('.o-sel');
    if (!b) return;
    b.focus({ preventScroll: true });
    b.scrollIntoView({ block: 'nearest' });
  }

  // One node and what's inside it. opts.all ignores the folds and opts.print leaves out
  // everything you'd click (print uses this too).
  function outlineTree(n, opts) {
    const r = n.raw, change = changeOf(r), st = statusOf(r), kind = kindOf(r);
    const li = el(n.depth ? 'li' : 'div', 'o-node d' + Math.min(n.depth, 2) + (r.origin === 'claude' ? ' by-claude' : '') +
      (touched(r) ? ' touched' : '') + (r.stale ? ' stale' : '') + (!opts.print && n.dimmed ? ' dim' : '') +
      (!opts.print && n.id === selectedId ? ' selected' : ''));
    if (n.depth) li.style.setProperty('--c', 'var(--b' + n.color + ')');
    const row = el('div', 'o-row');
    const showKids = n.kids.length > 0 && (opts.all || n.depth === 0 || n.open);
    if (!opts.print) {
      if (n.depth && n.kids.length) {
        const tog = button('o-tog', n.open ? '▾' : '▸', () => { toggle(n); });
        tog.tabIndex = -1;
        tog.setAttribute('aria-expanded', String(n.open));
        tog.setAttribute('aria-label', (n.open ? T.collapse : T.expand) + ' ' + r.label + ', ' + T.items(n.kids.length));
        row.append(tog);
      } else if (n.depth) {
        row.append(el('span', 'o-tog'));
      }
    }
    const head = el(opts.print ? 'div' : 'button', 'o-sel');
    if (!opts.print) {
      head.type = 'button';
      head.dataset.id = n.id;
      head.tabIndex = n.id === selectedId ? 0 : -1;
      head.addEventListener('click', () => select(n, true));
      head.addEventListener('focus', () => { if (selectedId !== n.id) select(n, false); });
      head.addEventListener('keydown', (e) => outlineKey(e, n));
    }
    if (st) head.append(el('span', 'dot ' + toneOf(st)));
    if (kind && kind.badge) head.append(el('span', 'badge', kind.badge));
    head.append(el(n.depth < 2 ? 'b' : 'span', '', r.label));
    if (st) head.append(el('span', 'o-status', STATUSES[st].label));
    if (change) head.append(el('span', 'ctag ' + change, T.tag[change]));
    if (!opts.print && !showKids && n.kids.length) head.append(el('span', 'o-count', T.items(n.kids.length)));
    row.append(head);
    li.append(row);

    const body = el('div', 'o-body');
    if (r.text) body.append(...paragraphs(r.text));
    body.append(...codeBlocks(r, opts.print));
    if (r.list && r.list.length) {
      const ul = el('ul');
      r.list.forEach((item) => ul.append(el('li', '', item)));
      body.append(ul);
    }
    if (r.facts && r.facts.length) {
      const dl = el('dl');
      r.facts.forEach((f) => dl.append(el('dt', '', f[0]), el('dd', '', f[1])));
      body.append(dl);
    }
    if (r.tags && r.tags.length) {
      const tags = el('div', 'tags');
      r.tags.forEach((t) => tags.append(el('span', 'badge', t)));
      body.append(tags);
    }
    if (r.notes) {
      const box = el('div', 'notes');
      box.append(el('h3', '', T.notes), ...paragraphs(r.notes));
      body.append(box);
    }
    const mine = links.filter((o) => o.from === n).concat(links.filter((o) => o.to === n));
    if (mine.length) {
      const ul = el('ul', 'o-links');
      mine.forEach((o) => {
        const out = o.from === n, other = out ? o.to : o.from;
        const note = [o.raw.label, o.raw.suggested ? T.suggestedShort : ''].filter(Boolean).join(' · ');
        const item = el('li', o.type === 'contradicts' ? 'contradicts' : '');
        if (opts.print) item.append(el('small', '', phrase(out, o.type) + ' '), el('span', '', other.raw.label), note ? el('small', '', ' · ' + note) : '');
        else item.append(navButton(other, phrase(out, o.type), note));
        ul.append(item);
      });
      body.append(ul);
    }
    if (body.childElementCount) li.append(body);
    if (showKids) {
      const ul = el('ul', 'o-kids');
      n.kids.forEach((k) => { if (opts.print || !k.filtered) ul.append(outlineTree(k, opts)); });
      li.append(ul);
    }
    return li;
  }

  // Keys in the outline: Up and Down go between items, Left and Right fold and unfold (or go to
  // the parent and the first item inside), Space folds, Home and End go to the ends.
  function outlineKey(e, n) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const all = Array.from(outlineEl.querySelectorAll('.o-sel'));
    const at = all.indexOf(e.currentTarget);
    const go = (b) => { if (b) { b.focus(); b.scrollIntoView({ block: 'nearest' }); } };
    const goId = (id) => go(outlineEl.querySelector('.o-sel[data-id="' + CSS.escape(id) + '"]'));
    switch (e.key) {
      case 'ArrowDown': go(all[at + 1]); break;
      case 'ArrowUp': go(all[at - 1]); break;
      case 'Home': go(all[0]); break;
      case 'End': go(all[all.length - 1]); break;
      case 'ArrowRight':
        if (n.kids.length && n.depth && !n.open) toggle(n);
        else if (n.kids.length) goId(n.kids[0].id);
        break;
      case 'ArrowLeft':
        if (n.kids.length && n.depth && n.open) toggle(n);
        else if (n.parent) goId(n.parent.id);
        break;
      case ' ': toggle(n); break;
      case 'Enter': select(n, true); break;
      case '1': case '2': case '3': case '4': setLevel(Number(e.key)); break;
      default: return;
    }
    e.preventDefault();
  }

  // Zooms to show these nodes (where the layout is taking them), if any of them is out of view.
  function fitTo(list) {
    const vis = list.filter((n) => !n.el.hidden);
    if (!vis.length) return;
    const vw = mapEl.clientWidth || 1, vh = mapEl.clientHeight || 1;
    const minX = Math.min(...vis.map((n) => n.tx)), maxX = Math.max(...vis.map((n) => n.tx + n.w));
    const minY = Math.min(...vis.map((n) => n.ty - n.h / 2)), maxY = Math.max(...vis.map((n) => n.ty + n.h / 2));
    const inView = minX * view.z + view.x >= 0 && maxX * view.z + view.x <= vw &&
      minY * view.z + view.y >= 0 && maxY * view.z + view.y <= vh;
    if (inView) return;
    const W = maxX - minX, H = maxY - minY;
    const z = Math.max(0.25, Math.min(1, (vw - PAD * 2) / W, (vh - PAD * 2) / H));
    view.z = z;
    view.x = vw / 2 - (minX + W / 2) * z;
    view.y = vh / 2 - (minY + H / 2) * z;
    autoFit = false;
    applyView();
  }

  function buildChips() {
    const chips = $('chips');
    chips.replaceChildren();
    const used = Object.keys(STATUSES).filter((k) => items.some((n) => n.raw.status === k));
    if (!used.length) return;
    ['all'].concat(used).forEach((key) => {
      const b = button('btn');
      b.setAttribute('aria-pressed', String(key === activeStatus));
      if (key === 'all') {
        b.append(el('span', '', T.all), el('small', '', String(items.length)));
      } else {
        b.append(el('span', 'dot ' + toneOf(key)), el('span', '', STATUSES[key].label),
          el('small', '', String(items.filter((n) => n.raw.status === key).length)));
      }
      b.addEventListener('click', () => {
        activeStatus = key;
        chips.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
        filter(true);
      });
      chips.append(b);
    });
  }

  // Level of detail: level N opens what's above depth N and folds the rest, so the map shows N
  // levels below the centre (1: the branches only). 'all' opens everything. Levels that would
  // show the whole map anyway aren't offered.
  const levelsEl = $('levels');

  function setLevel(level) {
    nodes.forEach((n) => {
      if (n.depth > 0 && n.kids.length) {
        n.open = level === 'all' || n.depth < level;
        openState.set(n.id, n.open);
      }
    });
    layout(true);
  }

  // Which level the folds match now, if any.
  function levelNow() {
    const folding = nodes.filter((n) => n.depth > 0 && n.kids.length);
    if (folding.every((n) => n.open)) return 'all';
    for (let k = 1; k <= 4; k++) if (folding.every((n) => n.open === n.depth < k)) return k;
    return null;
  }

  function updateLevels() {
    const deepest = nodes.reduce((d, n) => Math.max(d, n.depth), 0);
    const wanted = [1, 2, 3, 4].filter((k) => k < deepest).concat(['all']);
    const now = levelNow();
    if (levelsEl.dataset.wanted !== wanted.join()) {
      levelsEl.dataset.wanted = wanted.join();
      levelsEl.setAttribute('aria-label', T.levels);
      levelsEl.replaceChildren(el('span', 'cap', T.levelsShort));
      wanted.forEach((k) => {
        const b = button('btn', k === 'all' ? T.levelAll : String(k), () => setLevel(k));
        b.dataset.level = String(k);
        b.title = k === 'all' ? T.levelAllHint : T.levelHint(k);
        levelsEl.append(b);
      });
    }
    levelsEl.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.level === String(now))));
  }

  function resetLayout() {
    autoFit = true;
    if (!commit(Edit.resetPositions(data))) layout(true);
    else fit();
  }

  // ---------------------------------------------------------------- messages

  let toastTimer = 0, toastTag = null;

  function message(text, opts) {
    opts = opts || {};
    clearTimeout(toastTimer);
    toast.replaceChildren(el('span', '', text));
    const acts = opts.actions || [];
    acts.forEach(([label, run]) => toast.append(button('btn small', label, () => { hideMessage(); run(); })));
    toast.classList.toggle('error', !!opts.error);
    toast.hidden = false;
    toastTag = opts.tag || null;
    if (!opts.sticky) toastTimer = setTimeout(hideMessage, acts.length ? 12000 : 6000);
  }

  function hideMessage() {
    clearTimeout(toastTimer);
    toast.hidden = true;
    toast.replaceChildren();
    toastTag = null;
  }

  // ---------------------------------------------------------------- saving

  const isDirty = () => history.now().text !== savedText;

  // The quiz started here while the user was in Claude Code: the tab's title says so until they come.
  let quizCall = false;
  window.addEventListener('focus', () => {
    if (!quizCall) return;
    quizCall = false;
    updateSaveState();
  });

  function updateSaveState() {
    const dirty = isDirty();
    const down = dirty && history.now().text === downloadedText;
    const state = $('saveState');
    state.textContent = !dirty ? '' : down ? T.downloadedState : T.unsaved;
    state.classList.toggle('dirty', dirty && !down);
    document.title = (quizCall ? T.quizMeReady + ' · ' : '') + (dirty && !down ? '• ' : '') + title;
    $('undo').disabled = !history.canUndo();
    $('redo').disabled = !history.canRedo();
  }

  function fileName() {
    let name = '';
    try { name = decodeURIComponent(location.pathname.split('/').pop() || ''); } catch (e) { /* keep the default */ }
    if (/\.html?$/i.test(name)) return name;
    const slug = String(title).normalize('NFKD').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase();
    return (slug || 'map') + '.map.html';
  }

  function download() {
    finishTyping();
    if (!PARTS) { message(T.cantSave, { error: true }); return; }
    const a = el('a');
    a.href = URL.createObjectURL(new Blob([Edit.pageText(PARTS, data)], { type: 'text/html' }));
    a.download = fileName();
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    downloadedText = history.now().text;
    updateSaveState();
    message(T.downloaded(fileName()));
  }

  // ---------------------------------------------------------------- export

  // The Export menu: the map as Markdown, OPML, JSON Canvas, Mermaid or JSON (export.js), as a
  // download named after this file. Nothing changes in the map.
  const exportBtn = $('export'), exportMenu = $('exportMenu');

  // The light theme's branch colours, as #rrggbb (JSON Canvas wants hex), from the page's style.
  function lightColours() {
    const style = $('dtm-style') ? $('dtm-style').textContent : '';
    const light = /:root, :root\[data-theme="light"\] \{([\s\S]*?)\}/.exec(style);
    const out = [];
    if (light) for (const m of light[1].matchAll(/--b(\d): (#[0-9a-fA-F]{6})/g)) out[Number(m[1]) - 1] = m[2].toLowerCase();
    return out;
  }

  function exportAs(format) {
    finishTyping();
    const [, ext, type, make] = format;
    const text = make(data, { words: { notes: T.notes, question: T.quizQ, answer: T.quizA, whatsInside: T.whatsInside, linkOut: T.linkOut }, colours: lightColours() });
    const name = fileName().replace(/(\.map)?\.html?$/i, '') + ext;
    const a = el('a');
    a.href = URL.createObjectURL(new Blob([text], { type: type + ';charset=utf-8' }));
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    lastExport = { name, text };
    message(T.exported(name));
  }
  let lastExport = null;

  // A button with a short menu under it (Export, Print): [key, label, run] items; the arrows move,
  // Esc closes it, and so does a click or the focus going elsewhere. -> its show(on, focusFirst).
  function dropMenu(btn, menu, items) {
    const show = (on, focusFirst) => {
      menu.hidden = !on;
      btn.setAttribute('aria-expanded', String(on));
      if (on) {
        // Right-aligned with the button, then nudged to stay inside the window (phones).
        menu.style.right = '0px';
        const r = menu.getBoundingClientRect(), edge = 8;
        if (r.left < edge) menu.style.right = (r.left - edge) + 'px';
        else if (r.right > window.innerWidth - edge) menu.style.right = (r.right - window.innerWidth + edge) + 'px';
      }
      if (on && focusFirst) menu.querySelector('button').focus();
    };
    items.forEach(([key, label, run]) => {
      const b = button('', label, () => { show(false); run(); });
      b.setAttribute('role', 'menuitem');
      b.dataset.format = key;
      menu.append(b);
    });
    btn.addEventListener('click', () => show(menu.hidden, true));
    menu.addEventListener('keydown', (e) => {
      const list = [...menu.querySelectorAll('button')], i = list.indexOf(document.activeElement);
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); show(false); btn.focus(); }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        list[(i + (e.key === 'ArrowDown' ? 1 : list.length - 1)) % list.length].focus();
      }
    });
    document.addEventListener('pointerdown', (e) => {
      if (!menu.hidden && !menu.parentNode.contains(e.target)) show(false);
    });
    menu.addEventListener('focusout', (e) => {
      if (!menu.hidden && !menu.parentNode.contains(e.relatedTarget)) show(false);
    });
    return show;
  }
  const showExportMenu = dropMenu(exportBtn, exportMenu, Export.FORMATS.map((f) => [f[0], T.exportFormats[f[0]], () => exportAs(f)]));
  dropMenu($('print'), $('printMenu'), [['map', T.printMap, () => printAs(false)], ['worksheet', T.printWorksheet, () => printAs(true)]]);

  // The file handle (Chrome, Edge) is kept in IndexedDB for this page, so later saves skip the picker.
  let handle = null, saving = false;

  function handleDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('doc-to-map', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('handles');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function loadHandle() {
    try {
      const db = await handleDb();
      return await new Promise((resolve) => {
        const req = db.transaction('handles').objectStore('handles').get(HERE);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      });
    } catch (e) {
      return null;
    }
  }

  async function storeHandle(h) {
    try {
      const store = (await handleDb()).transaction('handles', 'readwrite').objectStore('handles');
      if (h) store.put(h, HERE); else store.delete(HERE);
    } catch (e) { /* the picker just shows again next time */ }
  }

  async function permitted(h) {
    try {
      const opts = { mode: 'readwrite' };
      if ((await h.queryPermission(opts)) === 'granted') return true;
      return (await h.requestPermission(opts)) === 'granted';
    } catch (e) {
      return false;
    }
  }

  function explain(err) {
    const name = err && err.name;
    if (name === 'NotAllowedError' || name === 'NoModificationAllowedError') return T.notAllowed;
    if (name === 'NotFoundError') { handle = null; storeHandle(null); return T.gone; }
    if (err && err.message === 'mismatch') return T.checkFailed;
    return T.saveFailed((err && err.message) || String(err));
  }

  // Chrome and Edge save over the file itself; other browsers download the page.
  async function save(force) {
    finishTyping();
    if (!PARTS) { message(T.cantSave, { error: true }); return; }
    if (typeof window.showSaveFilePicker !== 'function') { download(); return; }
    if (saving) return;
    saving = true;
    try {
      let h = handle || (await loadHandle()), picked = false;
      if (h && !(await permitted(h))) h = null;
      if (!h) {
        message(T.pickFile(fileName()), { sticky: true });
        h = await window.showSaveFilePicker({
          suggestedName: fileName(),
          types: [{ description: 'Web page', accept: { 'text/html': ['.html', '.htm'] } }]
        });
        picked = true;
      }
      const state = Edit.diskState(await (await h.getFile()).text(), META.id, savedText, picked);
      if (state === 'other') {
        handle = null;
        message(T.otherMap, { error: true });
        return;
      }
      if (state === 'changed' && !force) {
        handle = h;
        message(T.fileChanged, { error: true, sticky: true, actions: [[T.saveAnyway, () => save(true)], [T.downloadCopy, download]] });
        return;
      }
      const wrote = history.now().text;
      const text = Edit.pageText(PARTS, JSON.parse(wrote));
      const w = await h.createWritable();
      await w.write(text);
      await w.close();
      if ((await (await h.getFile()).text()) !== text) throw new Error('mismatch');
      handle = h;
      storeHandle(h);
      savedText = wrote;
      base = Edit.hash(savedText);
      downloadedText = null;
      writeDraft();
      updateSaveState();
      message(T.savedTo(h.name));
    } catch (err) {
      if (err && err.name === 'AbortError') { hideMessage(); return; }
      message(explain(err), { error: true, actions: [[T.downloadCopy, download]] });
    } finally {
      saving = false;
    }
  }

  async function copyForClaude() {
    finishTyping();
    const text = Edit.changesText(data, { file: fileName(), unsaved: isDirty() });
    try {
      await navigator.clipboard.writeText(text);
      message(T.copied);
    } catch (e) {
      copyText = text;
      renderPanel();
    }
  }

  // ---------------------------------------------------------------- the draft

  // Unsaved changes are kept in this browser, so closing the tab doesn't lose them.
  let draftTimer = 0, draftWarned = false, pendingDraft = null;

  function scheduleDraft() {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(writeDraft, 400);
  }

  function writeDraft() {
    clearTimeout(draftTimer);
    if (pendingDraft) return; // keep it until the user decides
    try {
      if (isDirty()) localStorage.setItem(DRAFT_KEY, JSON.stringify({ at: Date.now(), base, data }));
      else localStorage.removeItem(DRAFT_KEY);
    } catch (e) {
      if (!draftWarned) { draftWarned = true; message(T.noDraft, { error: true }); }
    }
  }

  function clearDraft() {
    try { localStorage.removeItem(DRAFT_KEY); } catch (e) { /* nothing to clear */ }
  }

  function readDraft() {
    try {
      const d = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null');
      if (!d || !d.data || !Array.isArray(d.data.nodes)) return null;
      Edit.check(d.data);
      return d;
    } catch (e) {
      return null;
    }
  }

  function startDraft() {
    const d = readDraft();
    if (!d) { clearDraft(); return; }
    const text = JSON.stringify(d.data);
    if (text === savedText) { clearDraft(); return; }
    let when = '';
    try { when = new Date(d.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }); } catch (e) { when = new Date(d.at).toLocaleString(); }
    if (d.base === base) {
      data = d.data;
      history.reset(text, null);
      message(T.restored(when), { actions: [[T.discard, discardDraft]], tag: 'draft', sticky: true });
    } else {
      pendingDraft = d;
      olderDraft(when, '');
    }
  }

  // A draft made on an older version of the file. If Claude refreshed the file since, restoring
  // the draft would undo the refresh, so the user can copy its changes for Claude instead.
  function olderDraft(when, note) {
    if (!FILE.refresh) {
      message(T.olderDraft(when), { actions: [[T.restore, restoreDraft], [T.discard, discardDraft]], tag: 'draft', sticky: true });
      return;
    }
    const copyDraft = async () => {
      const d = pendingDraft;
      if (!d) return;
      const text = Edit.changesText(d.data, { file: fileName(), unsaved: true });
      try {
        await navigator.clipboard.writeText(text);
        olderDraft(when, T.copiedDraft + ' ');
      } catch (e) {
        copyText = text;
        renderPanel();
        olderDraft(when, '');
      }
    };
    message(note + T.olderDraftRefresh(when), {
      actions: [[T.copyTitle, copyDraft], [T.restore, restoreDraft], [T.discard, discardDraft]], tag: 'draft', sticky: true
    });
  }

  function restoreDraft() {
    const d = pendingDraft;
    pendingDraft = null;
    if (d) commit(d.data);
  }

  function discardDraft() {
    pendingDraft = null;
    clearDraft();
    if (history.now().text === savedText) return;
    data = JSON.parse(savedText);
    history.reset(savedText, selectedId);
    render(true);
    updateSaveState();
  }

  window.addEventListener('beforeunload', (e) => {
    writeDraft();
    if (!openingApp && isDirty() && history.now().text !== downloadedText) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
  window.addEventListener('pagehide', writeDraft);

  // ---------------------------------------------------------------- start

  $('search').addEventListener('input', () => filter(true));
  $('search').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { $('search').value = ''; filter(true); }
  });
  $('zoomIn').addEventListener('click', () => zoomCentre(1.15));
  $('zoomOut').addEventListener('click', () => zoomCentre(1 / 1.15));
  $('zoomFit').addEventListener('click', fit);
  $('resetLayout').addEventListener('click', resetLayout);
  layoutPick.addEventListener('change', () => {
    const next = attempt(() => Edit.setLayout(data, layoutPick.value));
    if (!next) { layoutPick.value = layoutMode(); return; }
    commit(next);
    autoFit = true;
    fit();
  });
  [['map', T.viewMap], ['outline', T.viewOutline]].forEach(([v, label]) => {
    const b = button('btn', label, () => setView(v === 'outline'));
    b.dataset.view = v;
    $('viewPick').append(b);
  });
  $('viewPick').setAttribute('aria-label', T.view);
  showView();
  const themePick = $('themePick');
  THEMES.forEach((t) => {
    const o = el('option', '', T.themes[t]);
    o.value = t;
    themePick.append(o);
  });
  themePick.value = themeChoice;
  themePick.addEventListener('change', () => {
    themeChoice = THEMES.includes(themePick.value) ? themePick.value : 'auto';
    try {
      if (themeChoice === 'auto') localStorage.removeItem(THEME_KEY); else localStorage.setItem(THEME_KEY, themeChoice);
    } catch (e) { /* kept for this visit only */ }
    applyTheme();
  });
  $('undo').addEventListener('click', undo);
  $('redo').addEventListener('click', redo);
  $('save').addEventListener('click', () => save(false));
  $('download').addEventListener('click', download);
  $('studyBtn').addEventListener('click', () => startStudy(null));
  $('studyBtn').hidden = !STUDY_ON; // PARTS was taken before this, so a saved page keeps the button
  $('presentBtn').addEventListener('click', startPresent);
  $('copyClaude').addEventListener('click', copyForClaude);
  $('help').addEventListener('click', () => toggleHelp());
  $('changes').addEventListener('click', () => toggleChanges());
  panel.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !linking) return;
    e.preventDefault();
    const from = linking.from;
    stopLink();
    focusNode(from);
  });

  setPanelWidth(wantWidth, false);
  popBtn.title = T.popOutTip;
  popBtn.setAttribute('aria-pressed', 'false');
  startDraft();
  render(false);
  // Right after a refresh or Claude's answers, the page opens on what changed, until the user
  // marks it as seen.
  if (data.refresh || data.answered) {
    changesOpen = true;
    renderPanel();
    updateChangesButton();
  }
  if (STUDY_ON) gradedMessage();
  // An address ending in #<item id> (the library's links) opens the map at that item.
  function openFromHash() {
    let id = '';
    try { id = decodeURIComponent(location.hash.slice(1)); } catch (e) { return; }
    if (!id || !byId(id)) return;
    if (studying) stopStudy();
    if (presenting) stopPresent();
    reveal(id);
  }
  openFromHash();
  window.addEventListener('hashchange', openFromHash);
  // quiz.py --at <id> opens the map at ?quiz=<level>#<id>: the quiz on that item starts by itself,
  // once (loading the page again doesn't start another).
  const quizLevel = new URLSearchParams(location.search).get('quiz');
  if (QUIZ_SERVED && quizLevel !== null) {
    window.history.replaceState(null, '', location.pathname + location.hash);
    changesOpen = false;
    startQuiz(selectedId || root.id, Quiz.LEVELS.includes(quizLevel) ? quizLevel : 'medium');
  }
  updateSaveState();

  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => { measure(); layout(false); });
    // A formula can need a KaTeX font the page hasn't used yet: measure the items again once it's in.
    if (KATEX) document.fonts.addEventListener('loadingdone', () => { measure(); layout(false); });
  }
  if (window.ResizeObserver) {
    new ResizeObserver(() => layout(false)).observe(mapEl);
  }

  // For tests and the browser console. Read-only.
  window.docToMap = Object.freeze({
    data: () => JSON.parse(JSON.stringify(data)),
    pageText: () => (PARTS ? Edit.pageText(PARTS, data) : null),
    lastExport: () => lastExport,
    changes: () => Edit.changesText(data, { file: fileName(), unsaved: isDirty() }),
    dirty: isDirty
  });
})();
