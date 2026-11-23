/* doc-to-map page: draws the map from the data block (#dtm-data).
   Everything shown is made here from the data; the rest of the page is static. */
(() => {
  'use strict';
  const DATA = JSON.parse(document.getElementById('dtm-data').textContent);
  const META = DATA.meta || {};
  const PRESET = DATA.preset || {};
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
    claude: 'Claude (no document)',
    claudeKey: 'Dashed border: added by Claude',
    hint: 'Drag the board or items · scroll to zoom',
    source: 'Source',
    noSource: 'No source document: Claude made this map from its own knowledge.',
    built: 'Built',
    focus: 'Focus',
    links: 'Links',
    inside: 'Inside',
    page: 'page',
    line: 'line',
    cell: 'cell',
    region: 'area',
    credit: 'Made with doc-to-map',
    linkOut: { relates: 'relates to', 'depends-on': 'depends on', blocks: 'blocks', contradicts: 'contradicts', 'example-of': 'is an example of', supports: 'supports' },
    linkIn: { relates: 'related to', 'depends-on': 'needed by', blocks: 'blocked by', contradicts: 'contradicted by', 'example-of': 'has the example', supports: 'supported by' }
  };

  const $ = (id) => document.getElementById(id);
  const stage = $('stage'), mapEl = $('map'), panel = $('panel');
  const treeEdges = $('treeEdges'), linkEdges = $('linkEdges');
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const CORNER = 16, PAD = 20, NARROW = 820;
  const reduced = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
  const POS_KEY = 'doc-to-map:positions:' + (META.id || META.title || '');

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

  const tree = Core.buildTree(DATA);
  const root = tree.root, nodes = tree.nodes;
  const items = nodes.filter((n) => n.depth > 0);
  const statusOf = (n) => (STATUSES[n.raw.status] ? n.raw.status : null);
  const toneOf = (s) => (STATUSES[s] && STATUSES[s].tone) || 'todo';
  const kindOf = (n) => (n.raw.kind && n.raw.kind !== 'topic' ? KINDS[n.raw.kind] : null);

  // Header, notice and title block
  const title = META.title || root.raw.label;
  document.title = title;
  $('heading').textContent = title;
  const sourceNames = (META.sources || []).map((s) => s.name);
  $('eyebrow').textContent = META.subtitle || [sourceNames.join(', '), META.built].filter(Boolean).join(' · ');
  if (META.topic) $('notice').textContent = T.topicNotice;
  const block = $('titleblock');
  [['MAP', title], ['SOURCE', sourceNames.length ? sourceNames.join(', ') : T.claude], ['BUILT', META.built || '']]
    .forEach(([k, v]) => block.append(el('span', '', k), el('b', '', v)));
  if (!META.topic && nodes.some((n) => n.raw.origin === 'claude')) block.append(el('span', 'hint', T.claudeKey));
  block.append(el('span', block.querySelector('.hint') ? 'key' : 'hint', T.hint));

  // Nodes and tree edges
  const narrowAtStart = window.innerWidth < NARROW;
  nodes.forEach((n) => {
    const r = n.raw;
    const cls = n.depth === 0 ? 'd0' : n.depth === 1 ? 'd1' : 'item' + (n.depth > 2 ? ' deep' : '');
    const wrap = el('div', 'node ' + cls);
    if (r.origin === 'claude') wrap.classList.add('by-claude');
    if (r.origin === 'user') wrap.classList.add('by-user');
    if (n.depth) wrap.style.setProperty('--c', 'var(--b' + n.color + ')');
    const sel = el('button', 'sel');
    sel.type = 'button';
    const st = statusOf(n), kind = kindOf(n);
    if (n.depth === 0) {
      sel.append(el('b', '', r.label));
    } else {
      if (st) { n.dotEl = el('span', 'dot ' + toneOf(st)); sel.append(n.dotEl); }
      if (kind && kind.badge) sel.append(el('span', 'badge', kind.badge));
      sel.append(el('span', '', r.label));
    }
    sel.setAttribute('aria-label', [r.label, kind && kind.label, st && STATUSES[st].label].filter(Boolean).join(', '));
    sel.addEventListener('click', () => select(n, true));
    wrap.append(sel);
    if (n.depth > 0 && n.kids.length) {
      n.tog = el('button', 'tog');
      n.tog.type = 'button';
      n.tog.addEventListener('click', () => { n.open = !n.open; layout(true); });
      wrap.append(n.tog);
      if (narrowAtStart && n.depth === 1) n.open = false;
    }
    n.el = wrap;
    wrap.node = n;
    n.hay = Core.hay(r);
    stage.append(wrap);
    if (n.parent) {
      n.path = svgEl('path', 'tree');
      n.path.style.stroke = 'var(--b' + n.color + ')';
      n.path.style.strokeWidth = n.depth === 1 ? '2' : n.depth === 2 ? '1.4' : '1';
      treeEdges.append(n.path);
    }
  });

  // Links between nodes
  const links = (DATA.links || [])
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

  function measure() {
    nodes.forEach((n) => { n.el.hidden = false; });
    nodes.forEach((n) => { n.w = n.el.offsetWidth; n.h = n.el.offsetHeight; });
  }

  const view = { x: 0, y: 0, z: 1 };
  let bounds = { minX: 0, minY: 0, W: 1, H: 1 }, autoFit = true, raf = 0, shown = [];

  function layout(animate) {
    nodes.forEach((n) => {
      if (n.tog) {
        n.tog.textContent = n.open ? '−' : String(n.kids.length);
        n.tog.setAttribute('aria-expanded', String(n.open));
        n.tog.setAttribute('aria-label', (n.open ? T.collapse : T.expand) + ' ' + n.raw.label + ', ' + T.items(n.kids.length));
      }
      const vis = Core.visible(n);
      if (vis && n.el.hidden && n.parent) { n.cx = n.parent.cx; n.cy = n.parent.cy; }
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

  // Moved items are remembered per map in this browser; data.view.positions is the default.
  function loadPositions() {
    const base = (DATA.view && DATA.view.positions) || {};
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(POS_KEY) || '{}') || {}; } catch (e) { /* start from the default layout */ }
    nodes.forEach((n) => {
      const p = saved[n.id] || base[n.id];
      if (Array.isArray(p)) { n.ox = Number(p[0]) || 0; n.oy = Number(p[1]) || 0; }
    });
  }

  function savePositions() {
    const saved = {};
    nodes.forEach((n) => { if (n.ox || n.oy) saved[n.id] = [Math.round(n.ox), Math.round(n.oy)]; });
    try { localStorage.setItem(POS_KEY, JSON.stringify(saved)); } catch (e) { /* positions just won't be remembered */ }
  }

  function resetLayout() {
    nodes.forEach((n) => { n.ox = 0; n.oy = 0; });
    try { localStorage.removeItem(POS_KEY); } catch (e) { /* nothing to clear */ }
    autoFit = true;
    layout(true);
  }

  // Dragging the board pans; dragging an item moves it with its subtree; two fingers zoom.
  const pointers = new Map();
  let gesture = null, pinch = null, suppressClick = false;

  function pinchState() {
    const pts = Array.from(pointers.values());
    const rect = mapEl.getBoundingClientRect();
    return {
      dist: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1,
      cx: (pts[0].x + pts[1].x) / 2 - rect.left,
      cy: (pts[0].y + pts[1].y) / 2 - rect.top
    };
  }

  mapEl.addEventListener('pointerdown', (e) => {
    if (e.button) return;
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
      settle();
    }
    const dx = e.clientX - gesture.lx, dy = e.clientY - gesture.ly;
    gesture.lx = e.clientX;
    gesture.ly = e.clientY;
    if (gesture.node) {
      autoFit = false;
      moveNode(gesture.node, dx / view.z, dy / view.z);
    } else {
      panBy(dx, dy);
    }
  });

  function endPointer(e) {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch = null;
    if (!gesture || e.pointerId !== gesture.id) return;
    if (gesture.moved) {
      suppressClick = true;
      setTimeout(() => { suppressClick = false; }, 0);
      mapEl.classList.remove('dragging');
      if (gesture.node) savePositions();
    }
    gesture = null;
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

  mapEl.addEventListener('keydown', (e) => {
    if (e.target !== mapEl) return;
    const step = 60;
    const moves = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    if (moves[e.key]) { e.preventDefault(); panBy(moves[e.key][0], moves[e.key][1]); }
    else if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomCentre(1.15); }
    else if (e.key === '-') { e.preventDefault(); zoomCentre(1 / 1.15); }
    else if (e.key === '0') { e.preventDefault(); fit(); }
  });

  // Detail panel
  let selected = null;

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
    b.addEventListener('click', () => reveal(target));
    return b;
  }

  function reveal(n) {
    let opened = false;
    for (let p = n.parent; p; p = p.parent) if (!p.open) { p.open = true; opened = true; }
    if (opened) layout(false);
    select(n, false);
    showNode(n);
    n.el.querySelector('.sel').focus({ preventScroll: true });
  }

  function select(n, scroll) {
    if (selected) selected.el.classList.remove('selected');
    selected = n;
    n.el.classList.add('selected');
    links.forEach((o) => {
      const on = o.from === n || o.to === n;
      o.path.classList.toggle('on', on);
      if (o.text) o.text.classList.toggle('on', on);
    });
    panel.replaceChildren();
    const r = n.raw;

    const crumbs = [];
    for (let p = n.parent; p; p = p.parent) if (p.depth > 0 || n.depth === 1) crumbs.unshift(p.raw.label);
    const kicker = el('div', 'kicker', n.depth === 0 ? T.overview : crumbs.join(' › '));
    if (n.depth) kicker.style.color = 'var(--b' + n.color + ')';
    panel.append(kicker, el('h2', '', r.label));

    const st = statusOf(n), kind = kindOf(n);
    if (st || kind) {
      const s = el('div', 'state');
      if (st) s.append(el('span', 'dot ' + toneOf(st)), el('span', '', STATUSES[st].label));
      if (kind) s.append(el('span', 'badge', kind.label));
      panel.append(s);
    }
    if (r.origin === 'claude' && !META.topic) panel.append(el('p', 'origin', T.byClaude));
    if (r.origin === 'user') panel.append(el('p', 'origin', T.byUser));
    if (r.text) r.text.split(/\n+/).forEach((para) => panel.append(el('p', '', para)));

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

    const where = META.topic ? T.noSource : anchorText(n.depth === 0 ? null : r.src);
    if (where) panel.append(el('p', 'source', (META.topic ? '' : T.source + ': ') + where));
    if (META.credit !== false) {
      const credit = el('p', 'credit');
      const a = el('a', '', T.credit);
      a.href = REPO;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      credit.append(a);
      panel.append(credit);
    }
    panel.scrollTop = 0;
    if (scroll && window.innerWidth < NARROW && n.depth > 0) {
      panel.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'nearest' });
    }
  }

  // Search and status filter
  let activeStatus = 'all';

  function applyFilter() {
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
        if (on && p !== n) p.open = true;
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
    layout(true);
  }

  function buildChips() {
    const chips = $('chips');
    chips.replaceChildren();
    const used = Object.keys(STATUSES).filter((k) => items.some((n) => n.raw.status === k));
    if (!used.length) return;
    ['all'].concat(used).forEach((key) => {
      const b = el('button', 'btn');
      b.type = 'button';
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
        applyFilter();
      });
      chips.append(b);
    });
  }

  function setAll(open) {
    nodes.forEach((n) => { if (n.depth > 0 && n.kids.length) n.open = open; });
    layout(true);
  }

  $('search').addEventListener('input', applyFilter);
  $('search').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { $('search').value = ''; applyFilter(); }
  });
  $('expandAll').addEventListener('click', () => setAll(true));
  $('collapseAll').addEventListener('click', () => setAll(false));
  $('zoomIn').addEventListener('click', () => zoomCentre(1.15));
  $('zoomOut').addEventListener('click', () => zoomCentre(1 / 1.15));
  $('zoomFit').addEventListener('click', fit);
  $('resetLayout').addEventListener('click', resetLayout);

  buildChips();
  measure();
  loadPositions();
  layout(false);
  select(root, false);

  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => { measure(); layout(false); });
  }
  if (window.ResizeObserver) {
    new ResizeObserver(() => layout(false)).observe(mapEl);
  }
})();
