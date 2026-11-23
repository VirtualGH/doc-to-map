/* doc-to-map page core: the tree and its layout. No DOM here, so node --test can check it. */
const Core = (() => {
  'use strict';
  const ROW = 36;        // height of one item row
  const BRANCH_ROW = 44; // height of a folded branch
  const GROUP_GAP = 16;  // extra space around a node whose children are shown
  const GAP_ROOT = 56;   // root edge to the branch column
  const GAP_COL = 40;    // one column to the next

  // Flat node list (each with a parent id) -> linked tree, in document order.
  function buildTree(data) {
    const byId = new Map();
    const all = data.nodes.map((raw) => ({
      raw, id: raw.id, kids: [], parent: null, depth: 0, branch: null, side: 'right', color: 1,
      open: !raw.closed, w: 0, h: 0, tx: 0, ty: 0, cx: 0, cy: 0, ox: 0, oy: 0, dir: 'right'
    }));
    all.forEach((n) => byId.set(n.id, n));
    let root = null;
    all.forEach((n) => {
      const p = n.raw.parent == null ? null : byId.get(n.raw.parent);
      if (p) { n.parent = p; p.kids.push(n); } else if (!root) root = n;
    });
    const nodes = [];
    const walk = (n, depth, branch) => {
      n.depth = depth;
      n.branch = branch;
      nodes.push(n);
      n.kids.forEach((c) => walk(c, depth + 1, depth === 0 ? c : branch));
    };
    walk(root, 0, null);
    root.open = true;
    root.kids.forEach((b, i) => {
      b.side = b.raw.side === 'left' ? 'left' : 'right';
      b.color = b.raw.color >= 1 && b.raw.color <= 9 ? b.raw.color : (i % 9) + 1;
    });
    nodes.forEach((n) => { if (n.depth > 1) { n.side = n.branch.side; n.color = n.branch.color; } });
    return { root, nodes, byId };
  }

  const visible = (n) => { for (let p = n.parent; p; p = p.parent) if (!p.open) return false; return true; };
  const showsKids = (n) => n.open && n.kids.length > 0;
  const rowH = (n) => Math.max(n.h + 6, n.depth === 1 ? BRANCH_ROW : ROW);
  const gapBetween = (a, b) => (showsKids(a) || showsKids(b) ? GROUP_GAP : 0);

  function shift(n, dy) {
    n.ty += dy;
    if (showsKids(n)) n.kids.forEach((c) => shift(c, dy));
  }

  // Stacks sibling subtrees from y0 down; returns the height used.
  function stack(list, y0) {
    let y = y0;
    list.forEach((c, i) => {
      if (i) y += gapBetween(list[i - 1], c);
      y += place(c, y);
    });
    return y - y0;
  }

  // A node sits in the middle of its shown children.
  function place(n, y0) {
    const own = rowH(n);
    if (!showsKids(n)) { n.ty = y0 + own / 2; return own; }
    let used = stack(n.kids, y0);
    if (used < own) { n.kids.forEach((c) => shift(c, (own - used) / 2)); used = own; }
    n.ty = (n.kids[0].ty + n.kids[n.kids.length - 1].ty) / 2;
    return used;
  }

  // Sets tx (left edge) and ty (vertical centre) of every shown node; root centre at 0,0.
  // Each depth is a column on its side. User offsets (ox, oy) move a node with its subtree.
  function layout(tree, narrow) {
    const root = tree.root;
    root.tx = -root.w / 2;
    root.ty = 0;
    const branches = root.kids;
    const sides = narrow ? { right: branches } : {
      left: branches.filter((b) => b.side === 'left'),
      right: branches.filter((b) => b.side !== 'left')
    };
    Object.keys(sides).forEach((side) => {
      const list = sides[side];
      if (!list.length) return;
      const colW = [];
      const widths = (n) => {
        colW[n.depth] = Math.max(colW[n.depth] || 0, n.w);
        if (showsKids(n)) n.kids.forEach(widths);
      };
      list.forEach(widths);
      const colX = [0, root.w / 2 + GAP_ROOT];
      for (let d = 2; d < colW.length; d++) colX[d] = colX[d - 1] + colW[d - 1] + GAP_COL;
      const height = stack(list, 0);
      list.forEach((b) => shift(b, -height / 2));
      const setX = (n) => {
        n.dir = side;
        n.tx = side === 'right' ? colX[n.depth] : -colX[n.depth] - n.w;
        if (showsKids(n)) n.kids.forEach(setX);
      };
      list.forEach(setX);
    });

    const shown = [];
    const offsets = (n, ax, ay) => {
      const x = ax + n.ox, y = ay + n.oy;
      n.tx += x;
      n.ty += y;
      shown.push(n);
      if (showsKids(n)) n.kids.forEach((c) => offsets(c, x, y));
    };
    offsets(root, 0, 0);

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    shown.forEach((n) => {
      minX = Math.min(minX, n.tx);
      maxX = Math.max(maxX, n.tx + n.w);
      minY = Math.min(minY, n.ty - n.h / 2);
      maxY = Math.max(maxY, n.ty + n.h / 2);
    });
    return { shown, bounds: { minX, minY, W: Math.max(1, maxX - minX), H: Math.max(1, maxY - minY) } };
  }

  // The lower-case text that search looks in.
  function hay(raw) {
    const facts = (raw.facts || []).reduce((acc, f) => acc.concat(f), []);
    return [raw.label, raw.text].concat(raw.list || [], facts, raw.tags || [])
      .filter(Boolean).join(' ').toLowerCase();
  }

  return { buildTree, layout, visible, showsKids, hay };
})();

if (typeof module === 'object' && module.exports) module.exports = Core;
