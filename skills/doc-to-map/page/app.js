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
      script: script.outerHTML
    };
  })();

  const FILE = JSON.parse(document.getElementById('dtm-data').textContent);
  const META = FILE.meta || {};
  const PRESET = FILE.preset || {};
  const KINDS = PRESET.kinds || {};
  const STATUSES = PRESET.statuses || {};
  const REPO = 'https://github.com/VirtualGH/doc-to-map';
  const T = {
    overview: 'Overview',
    all: 'All',
    expand: 'Expand',
    collapse: 'Collapse',
    items: (n) => n + (n === 1 ? ' item' : ' items'),
    matches: (hits, total) => hits + ' of ' + total + ' items match.',
    noMatch: 'Nothing matches. Try another word, or set the status back to All.',
    topicNotice: 'Claude made this map from its own knowledge, not from a document. Check the facts that matter.',
    byClaude: 'Added by Claude: this is not in the source.',
    byUser: 'Added by you.',
    youChanged: (list) => 'You changed the ' + list + '.',
    fieldNames: { label: 'label', text: 'text', kind: 'kind', status: 'status', tags: 'tags', parent: 'place in the map' },
    claude: 'Claude (no document)',
    claudeKey: 'Dashed border: added by Claude',
    userKey: 'Yellow corner: added or changed by you',
    hint: 'Drag the board or items · scroll to zoom · ? for keys',
    helpTitle: 'Keys and mouse',
    help: [
      ['Click', 'Select an item and show it here.'],
      ['Double-click, F2', 'Rename it.'],
      ['Tab', 'Add a child.'],
      ['Enter', 'Add a sibling.'],
      ['Delete', 'Delete it with everything inside. Undo brings it back.'],
      ['Space', 'Fold or unfold.'],
      ['Arrows', 'Go to the next item. Esc goes back to the board.'],
      ['Alt+arrows', 'Move the item: up and down among its siblings, left and right toward or away from the centre.'],
      ['Drag', 'Drop an item on another to move it there, or on the board to place it.'],
      ['Ctrl+Z, Ctrl+Y', 'Undo, redo.'],
      ['Ctrl+S', 'Save.'],
      ['On the board', 'Arrows pan, + and − zoom, 0 fits.'],
      ['Dashed border', 'Added by Claude: not in the source.'],
      ['Yellow corner', 'Added or changed by you.']
    ],
    source: 'Source',
    noSource: 'No source document: Claude made this map from its own knowledge.',
    built: 'Built',
    focus: 'Focus',
    links: 'Links',
    inside: 'Inside',
    notes: 'Your notes',
    page: 'page',
    line: 'line',
    cell: 'cell',
    region: 'area',
    credit: 'Made with doc-to-map',
    linkOut: { relates: 'relates to', 'depends-on': 'depends on', blocks: 'blocks', contradicts: 'contradicts', 'example-of': 'is an example of', supports: 'supports' },
    linkIn: { relates: 'related to', 'depends-on': 'needed by', blocks: 'blocked by', contradicts: 'contradicted by', 'example-of': 'has the example', supports: 'supported by' },
    newItem: 'New item',
    edit: 'Edit',
    done: 'Done',
    addChild: '+ Child',
    addSibling: '+ Sibling',
    remove: 'Delete',
    label: 'Label',
    text: 'Text',
    textHint: 'From the source. Your change is marked, so a refresh keeps it.',
    kind: 'Kind',
    noKind: 'None',
    status: 'Status',
    noStatus: 'No status',
    tags: 'Tags',
    tagsHint: 'Separate tags with commas.',
    moveUnder: 'Move under',
    up: 'Move up',
    down: 'Move down',
    undo: 'Undo',
    removed: (label, inside) => 'Deleted “' + label + '”' + (inside ? ' and ' + T.items(inside) + ' inside it' : '') + '.',
    unsaved: 'Unsaved changes',
    downloadedState: 'Downloaded, not saved here',
    savedTo: (name) => 'Saved to ' + name + '.',
    downloaded: (name) => 'Downloaded ' + name + '. Replace the old file with it to keep your changes.',
    pickFile: (name) => 'Choose this map’s file (' + name + ') to save over it.',
    otherMap: 'That file holds a different map, so nothing was saved. Choose this map’s own file.',
    fileChanged: 'The file changed since you opened it (perhaps Claude rebuilt it), so nothing was saved.',
    saveAnyway: 'Save anyway',
    downloadCopy: 'Download a copy',
    saveFailed: (why) => 'Couldn’t save: ' + why,
    notAllowed: 'The browser didn’t allow saving to that file. Check it isn’t read-only, then try again.',
    gone: 'The file has moved or been deleted. Save again to choose it.',
    checkFailed: 'The saved file doesn’t match the map. Check it, then save again.',
    cantSave: 'This page can’t save itself. Rebuild it with build.py.',
    restored: (when) => 'Restored your unsaved changes from ' + when + '.',
    olderDraft: (when) => 'You have unsaved changes from ' + when + ', made on an older version of this file.',
    restore: 'Restore',
    discard: 'Discard',
    noDraft: 'This browser can’t keep a draft of your changes, so save often.',
    copyTitle: 'Copy for Claude',
    copied: 'Copied your changes. Paste them into Claude Code.',
    copyHere: 'Copy this text and paste it into Claude Code:',
    close: 'Close'
  };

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
  [['MAP', title], ['SOURCE', sourceNames.length ? sourceNames.join(', ') : T.claude], ['BUILT', META.built || '']]
    .forEach(([k, v]) => block.append(el('span', '', k), el('b', '', v)));
  const keyLines = [];
  if (!META.topic && FILE.nodes.some((n) => n.origin === 'claude')) keyLines.push(el('span', '', T.claudeKey));
  const userKey = el('span', '', T.userKey);
  keyLines.push(userKey, el('span', '', T.hint));
  keyLines.forEach((line, i) => { line.className = i ? 'key' : 'hint'; block.append(line); });

  // ---------------------------------------------------------------- drawing

  let tree = null, root = null, nodes = [], items = [], links = [], shown = [];
  const recs = new Map();      // node id -> its elements, reused across edits
  const openState = new Map(); // node id -> open; the fold state isn't saved
  let selectedId = null, editing = false, copyText = null, helpOpen = false;
  const byId = (id) => (tree && tree.byId.get(id)) || null;

  if (window.innerWidth < NARROW) {
    const rootId = (FILE.nodes.find((n) => n.parent == null) || {}).id;
    FILE.nodes.forEach((n) => { if (n.parent === rootId) openState.set(n.id, false); });
  }

  // Rebuilds the tree from the data. Elements are reused by node id, so focus, the fold state
  // and positions in flight carry over, and new nodes grow out of their parent.
  function render(animate, panelToo) {
    const prev = new Map(nodes.map((n) => [n.id, n]));
    tree = Core.buildTree(data);
    root = tree.root;
    nodes = tree.nodes;
    items = nodes.filter((n) => n.depth > 0);
    const positions = (data.view && data.view.positions) || {};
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
  }

  function drawNode(n) {
    const r = n.raw;
    let rec = recs.get(n.id);
    if (!rec) {
      const wrap = el('div', 'node');
      const sel = button('sel');
      sel.tabIndex = -1;
      sel.addEventListener('click', () => select(wrap.node, true));
      sel.addEventListener('focus', () => { if (selectedId !== wrap.node.id) select(wrap.node, false); });
      sel.addEventListener('dblclick', () => startRename(wrap.node, false));
      wrap.append(sel);
      stage.append(wrap);
      rec = { wrap, sel, tog: null, path: null };
      recs.set(n.id, rec);
    }
    const wrap = rec.wrap, sel = rec.sel;
    const cls = n.depth === 0 ? 'd0' : n.depth === 1 ? 'd1' : 'item' + (n.depth > 2 ? ' deep' : '');
    wrap.className = 'node ' + cls + (r.origin === 'claude' ? ' by-claude' : '') + (touched(r) ? ' touched' : '');
    if (n.depth) wrap.style.setProperty('--c', 'var(--b' + n.color + ')');
    else wrap.style.removeProperty('--c');
    const st = statusOf(r), kind = kindOf(r);
    if (n.depth === 0) {
      sel.replaceChildren(el('b', '', r.label));
    } else {
      const parts = [];
      if (st) parts.push(el('span', 'dot ' + toneOf(st)));
      if (kind && kind.badge) parts.push(el('span', 'badge', kind.badge));
      parts.push(el('span', '', r.label));
      sel.replaceChildren(...parts);
    }
    sel.setAttribute('aria-label', [r.label, kind && kind.label, st && STATUSES[st].label].filter(Boolean).join(', '));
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
    wrap.node = n;
  }

  function drawLinks() {
    linkEdges.replaceChildren();
    links = (data.links || [])
      .filter((l) => tree.byId.has(l.from) && tree.byId.has(l.to))
      .map((l) => {
        const type = T.linkOut[l.type] ? l.type : 'relates';
        const o = { raw: l, type, from: tree.byId.get(l.from), to: tree.byId.get(l.to) };
        o.path = svgEl('path', 'xlink ' + type);
        if (type !== 'relates' && type !== 'contradicts') o.path.setAttribute('marker-end', 'url(#arrow)');
        linkEdges.append(o.path);
        if (l.label) {
          o.text = svgEl('text', 'xlabel ' + type);
          o.text.setAttribute('text-anchor', 'middle');
          o.text.setAttribute('dominant-baseline', 'middle');
          o.text.textContent = l.label;
          linkEdges.append(o.text);
        }
        return o;
      });
  }

  function measure() {
    nodes.forEach((n) => { n.el.hidden = false; });
    nodes.forEach((n) => { n.w = n.el.offsetWidth; n.h = n.el.offsetHeight; });
  }

  const view = { x: 0, y: 0, z: 1 };
  let bounds = { minX: 0, minY: 0, W: 1, H: 1 }, autoFit = true, raf = 0;

  function layout(animate) {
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
    const res = Core.layout(tree, window.innerWidth < NARROW);
    shown = res.shown;
    bounds = res.bounds;
    shown.forEach((n) => n.el.classList.toggle('left', n.depth > 0 && n.dir === 'left'));
    if (autoFit) fit(); else applyView();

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

  function drawEdge(n) {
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

  function drawLink(o) {
    const a = o.from, b = o.to;
    const show = !a.el.hidden && !b.el.hidden && a !== b;
    o.path.style.display = show ? '' : 'none';
    if (o.text) o.text.style.display = show ? '' : 'none';
    if (!show) return;
    const ac = a.cx + a.w / 2, bc = b.cx + b.w / 2;
    let x1, x2, c1, c2;
    if (Math.abs(ac - bc) < (a.w + b.w) / 2) {
      // Same column: loop out on the outer side.
      const out = ac >= 0 ? 1 : -1;
      x1 = out > 0 ? a.cx + a.w : a.cx;
      x2 = out > 0 ? b.cx + b.w : b.cx;
      const edge = out > 0 ? Math.max(x1, x2) + 60 : Math.min(x1, x2) - 60;
      c1 = edge; c2 = edge;
    } else {
      const right = bc > ac;
      x1 = right ? a.cx + a.w : a.cx;
      x2 = right ? b.cx : b.cx + b.w;
      const dx = (x2 - x1) / 2;
      c1 = x1 + dx; c2 = x2 - dx;
    }
    const y1 = a.cy, y2 = b.cy;
    o.path.setAttribute('d', 'M' + x1 + ' ' + y1 + ' C' + c1 + ' ' + y1 + ' ' + c2 + ' ' + y2 + ' ' + x2 + ' ' + y2);
    if (o.text) {
      o.text.setAttribute('x', (x1 + 3 * c1 + 3 * c2 + x2) / 8);
      o.text.setAttribute('y', (y1 + y2) / 2);
    }
  }

  function draw() {
    nodes.forEach((n) => {
      if (n.el.hidden) return;
      n.el.style.transform = 'translate(' + n.cx + 'px,' + (n.cy - n.h / 2) + 'px)';
      if (n.path) drawEdge(n);
    });
    links.forEach(drawLink);
  }

  function applyView() {
    stage.style.transform = 'translate(' + view.x + 'px,' + view.y + 'px) scale(' + view.z + ')';
    mapEl.style.setProperty('--z', view.z);
    mapEl.style.setProperty('--gx', view.x + 'px');
    mapEl.style.setProperty('--gy', view.y + 'px');
  }

  function fit() {
    const vw = mapEl.clientWidth || 1, vh = mapEl.clientHeight || 1;
    const z = Math.max(0.45, Math.min(1, (vw - PAD * 2) / bounds.W, (vh - PAD * 2) / bounds.H));
    view.z = z;
    view.x = bounds.W * z <= vw ? (vw - bounds.W * z) / 2 - bounds.minX * z : PAD - bounds.minX * z;
    view.y = bounds.H * z <= vh ? (vh - bounds.H * z) / 2 - bounds.minY * z : PAD - bounds.minY * z;
    autoFit = true;
    applyView();
  }

  function zoomAt(cx, cy, factor) {
    const z = Math.min(2, Math.max(0.25, view.z * factor));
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

  function attempt(fn) {
    try {
      return fn();
    } catch (e) {
      if (!(e instanceof Edit.EditError)) throw e;
      message(e.message, { error: true });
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
    finishTyping();
    const s = history.undo();
    if (s) restoreStep(s);
  }

  function redo() {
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

  function removeNode(n) {
    if (!n) return;
    if (n.depth === 0) { message('The root can’t be deleted.', { error: true }); return; }
    const label = n.raw.label;
    const res = attempt(() => Edit.remove(data, n.id));
    if (!res) return;
    const inMap = mapEl.contains(document.activeElement);
    commit(res.data, { select: res.next });
    message(T.removed(label, res.count - 1), { actions: [[T.undo, undo]], tag: 'undo' });
    if (inMap) focusNode(res.next);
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
    const p = n.parent, i = p.kids.indexOf(n);
    if (key === 'ArrowUp' || key === 'ArrowDown') {
      const j = key === 'ArrowUp' ? i - 1 : i + 1;
      if (j >= 0 && j < p.kids.length) moveTo(n, p.id, j);
    } else if ((key === 'ArrowLeft') === (n.dir === 'right')) {
      if (n.depth === 1) {
        const next = attempt(() => Edit.setSide(data, n.id, n.dir === 'right' ? 'left' : 'right'));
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
    const a = document.activeElement;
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
    if (e.button || (e.target.closest && e.target.closest('.rename, .toast'))) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      gesture = null;
      pinch = pinchState();
      return;
    }
    const box = e.target.closest ? e.target.closest('.node') : null;
    const n = box ? box.node : null;
    gesture = { node: n && n.depth > 0 ? n : null, id: e.pointerId, sx: e.clientX, sy: e.clientY, lx: e.clientX, ly: e.clientY, moved: false };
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
    e.preventDefault();
    const rect = mapEl.getBoundingClientRect();
    zoomAt(e.clientX - rect.left, e.clientY - rect.top, Math.exp(-e.deltaY * 0.0015));
  }, { passive: false });

  function navigate(n, key) {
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
      else if (e.key === 'Enter') { e.preventDefault(); focusNode(selectedId || root.id); }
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
      case 'Delete': case 'Backspace': removeNode(n); break;
      case ' ': toggle(n); break;
      case 'Escape': mapEl.focus(); break;
      case 'ArrowUp': case 'ArrowDown': case 'ArrowLeft': case 'ArrowRight': navigate(n, e.key); break;
      default: return;
    }
    e.preventDefault();
  });

  const typingIn = (t) => !!t && (t.tagName === 'TEXTAREA' || t.isContentEditable ||
    (t.tagName === 'INPUT' && !/^(button|checkbox|radio|range|color|file|submit|reset)$/i.test(t.type)));

  document.addEventListener('keydown', (e) => {
    if (e.key === '?' && !e.ctrlKey && !e.metaKey && !e.altKey && !typingIn(e.target)) { e.preventDefault(); toggleHelp(); return; }
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 's') { e.preventDefault(); save(false); return; }
    if (typingIn(e.target)) return;
    if (k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
    else if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); redo(); }
  });

  // ---------------------------------------------------------------- the panel

  function anchorText(src) {
    const sources = META.sources || [];
    const s = sources.find((x) => x.id === ((src && src.s) || 's1'));
    const parts = s ? [s.name] : [];
    if (src) {
      if (src.page != null) parts.push(T.page + ' ' + src.page);
      if (src.heading) parts.push('“' + src.heading + '”');
      if (src.line) parts.push(T.line + ' ' + src.line);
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
    showNode(n);
    n.sel.focus({ preventScroll: true });
  }

  function select(n, scroll, panelToo) {
    const old = byId(selectedId);
    if (old) old.el.classList.remove('selected');
    if (n.id !== selectedId) { helpOpen = false; copyText = null; }
    selectedId = n.id;
    n.el.classList.add('selected');
    recs.forEach((rec, id) => { rec.sel.tabIndex = id === n.id ? 0 : -1; });
    links.forEach((o) => {
      const on = o.from === n || o.to === n;
      o.path.classList.toggle('on', on);
      if (o.text) o.text.classList.toggle('on', on);
    });
    if (panelToo !== false) renderPanel();
    if (scroll && window.innerWidth < NARROW && n.depth > 0) {
      panel.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'nearest' });
    }
  }

  function renderPanel() {
    const n = byId(selectedId) || root;
    const a = document.activeElement;
    const refocus = a && panel.contains(a) && a.dataset ? a.dataset.field : null;
    panel.replaceChildren();
    if (copyText !== null) renderCopyBox();
    else if (helpOpen) renderHelp();
    else if (editing) renderForm(n);
    else renderRead(n);
    const again = refocus ? panel.querySelector('[data-field="' + refocus + '"]') : null;
    if (again && !again.disabled) again.focus({ preventScroll: true });
    else panel.scrollTop = 0;
  }

  function heading(n) {
    const crumbs = [];
    for (let p = n.parent; p; p = p.parent) if (p.depth > 0 || n.depth === 1) crumbs.unshift(p.raw.label);
    const kicker = el('div', 'kicker', n.depth === 0 ? T.overview : crumbs.join(' › '));
    if (n.depth) kicker.style.color = 'var(--b' + n.color + ')';
    return kicker;
  }

  function actions(n) {
    const bar = el('div', 'actions');
    bar.append(editing
      ? button('btn small', T.done, () => setEditing(false), 'done')
      : button('btn small', T.edit, () => setEditing(true), 'edit'));
    bar.append(button('btn small', T.addChild, () => addChild(byId(n.id)), 'add-child'));
    if (n.depth > 0) {
      bar.append(button('btn small', T.addSibling, () => addSibling(byId(n.id)), 'add-sibling'),
        button('btn small danger', T.remove, () => removeNode(byId(n.id)), 'remove'));
    }
    return bar;
  }

  function setEditing(on) {
    finishTyping();
    editing = on;
    renderPanel();
    const target = panel.querySelector(on ? '[data-field="label"]' : '[data-field="edit"]');
    if (target) target.focus({ preventScroll: true });
  }

  function sourceLine(n) {
    const where = META.topic ? T.noSource : anchorText(n.depth === 0 ? null : n.raw.src);
    return where ? el('p', 'source', (META.topic ? '' : T.source + ': ') + where) : null;
  }

  function paragraphs(text) {
    return text.split(/\n+/).map((para) => el('p', '', para));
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
    if (r.origin === 'claude' && !META.topic) panel.append(el('p', 'origin', T.byClaude));
    if (r.origin === 'user') panel.append(el('p', 'origin', T.byUser));
    if (r.origin !== 'user' && r.edited && r.edited.length) {
      const names = r.edited.map((f) => T.fieldNames[f] || f);
      const list = names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] : names[0];
      panel.append(el('p', 'origin', T.youChanged(list)));
    }
    if (r.text) panel.append(...paragraphs(r.text));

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

    const out = links.filter((o) => o.from === n), inc = links.filter((o) => o.to === n);
    if (out.length || inc.length) {
      panel.append(el('h3', '', T.links));
      const ul = el('ul', 'nav');
      const row = (target, prefix, note) => {
        const li = el('li');
        li.append(navButton(target, prefix, note));
        ul.append(li);
      };
      out.forEach((o) => row(o.to, '→ ' + T.linkOut[o.type], o.raw.label));
      inc.forEach((o) => row(o.from, '← ' + T.linkIn[o.type], o.raw.label));
      panel.append(ul);
    }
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

    if (n.depth > 0) {
      const banned = new Set();
      (function walk(m) { banned.add(m.id); m.kids.forEach(walk); })(n);
      const where = el('select');
      where.dataset.field = 'parent';
      nodes.forEach((m) => {
        if (banned.has(m.id)) return;
        const o = new Option('  '.repeat(m.depth) + m.raw.label, m.id);
        o.selected = m === n.parent;
        where.append(o);
      });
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
    const src = sourceLine(n);
    if (src) panel.append(src);
  }

  function renderHelp() {
    const dl = el('dl', 'keys');
    T.help.forEach(([k, v]) => dl.append(el('dt', '', k), el('dd', '', v)));
    panel.append(el('h2', '', T.helpTitle), dl, button('btn small', T.close, () => toggleHelp(false), 'close-help'));
  }

  function toggleHelp(on) {
    helpOpen = on === undefined ? !helpOpen : on;
    copyText = null;
    renderPanel();
    if (helpOpen && window.innerWidth < NARROW) panel.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'nearest' });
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

  // ---------------------------------------------------------------- search and status filter

  let activeStatus = 'all';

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
        if (on && p !== n && !p.open) { p.open = true; openState.set(p.id, true); }
      }
    });
    nodes.forEach((n) => {
      const dim = on && !lit.has(n);
      n.el.classList.toggle('dim', dim);
      if (n.path) n.path.classList.toggle('dim', dim);
    });
    links.forEach((o) => {
      const dim = on && !(lit.has(o.from) && lit.has(o.to));
      o.path.classList.toggle('dim', dim);
      if (o.text) o.text.classList.toggle('dim', dim);
    });
    $('result').textContent = !on ? '' : hits ? T.matches(hits, items.length) : T.noMatch;
    layout(animate);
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

  function setAll(open) {
    nodes.forEach((n) => {
      if (n.depth > 0 && n.kids.length) { n.open = open; openState.set(n.id, open); }
    });
    layout(true);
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

  function updateSaveState() {
    const dirty = isDirty();
    const down = dirty && history.now().text === downloadedText;
    const state = $('saveState');
    state.textContent = !dirty ? '' : down ? T.downloadedState : T.unsaved;
    state.classList.toggle('dirty', dirty && !down);
    document.title = (dirty && !down ? '• ' : '') + title;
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
      message(T.olderDraft(when), { actions: [[T.restore, restoreDraft], [T.discard, discardDraft]], tag: 'draft', sticky: true });
    }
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
    if (isDirty() && history.now().text !== downloadedText) {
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
  $('expandAll').addEventListener('click', () => setAll(true));
  $('collapseAll').addEventListener('click', () => setAll(false));
  $('zoomIn').addEventListener('click', () => zoomCentre(1.15));
  $('zoomOut').addEventListener('click', () => zoomCentre(1 / 1.15));
  $('zoomFit').addEventListener('click', fit);
  $('resetLayout').addEventListener('click', resetLayout);
  $('undo').addEventListener('click', undo);
  $('redo').addEventListener('click', redo);
  $('save').addEventListener('click', () => save(false));
  $('download').addEventListener('click', download);
  $('copyClaude').addEventListener('click', copyForClaude);
  $('help').addEventListener('click', () => toggleHelp());

  startDraft();
  render(false);
  updateSaveState();

  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => { measure(); layout(false); });
  }
  if (window.ResizeObserver) {
    new ResizeObserver(() => layout(false)).observe(mapEl);
  }

  // For tests and the browser console. Read-only.
  window.docToMap = Object.freeze({
    data: () => JSON.parse(JSON.stringify(data)),
    pageText: () => (PARTS ? Edit.pageText(PARTS, data) : null),
    changes: () => Edit.changesText(data, { file: fileName(), unsaved: isDirty() }),
    dirty: isDirty
  });
})();
