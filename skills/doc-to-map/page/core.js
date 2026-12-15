/* doc-to-map page core: the tree and its layouts. No DOM here, so node --test can check it. */
const Core = (() => {
  'use strict';
  const ROW = 36;        // height of one item row
  const BRANCH_ROW = 44; // height of a folded branch
  const GROUP_GAP = 16;  // extra space around a node whose children are shown
  const GAP_ROOT = 56;   // root edge to the branch column
  const GAP_COL = 40;    // one column to the next
  // "All around"
  const GAP_RING = 48;   // root edge to a branch, at least
  const BLOCK_GAP = 8;   // half the space kept between two branches' blocks
  const INDENT = 26;     // one level in a list block
  const STEP = 6;        // how far a block moves out each time it doesn't fit
  const VERTICAL = 30;   // within this many degrees of 12 or 6 o'clock, a branch is a list
  const TURNS = [0, -6, 6, -12, 12, -18, 18]; // turns a branch may take to come closer
  const TURN = 4;        // what one degree of turn costs, in pixels further out
  const PIN_TURNS = [0, -6, 6, -12, 12, -18, 18, -24, 24, -30, 30, -40, 40, -50, 50, -60, 60]; // a pinned branch, when it must
  const PIN_TURN = 30;   // the same for a branch the user pinned
  const ROUNDS = 3;      // rounds of moving blocks back in
  const COMPRESS = 0.9;  // free branches may sit this much closer than their even share, to stay put
  const CROSS = 2;       // what going past a pinned branch costs a free one (1 = a 45° move)
  // Org chart, Timeline, Fishbone
  const LAYOUTS = ['sides', 'around', 'tree', 'org', 'timeline', 'fishbone']; // view.layout; LAYOUTS in dtm.py
  const ORG_GAP_X = 20;  // two subtrees side by side
  const ORG_GAP_Y = 44;  // a parent's bottom to its children's row
  const LIST_GAP = 8;    // a node's facing side to the first item of its list
  const AXIS_GAP = 30;   // Timeline: the line to a branch
  const AXIS_STEP = 28;  // Timeline: the least step along the line from one branch to the next
  const BONE_RUN = 0.5;  // Fishbone: how far a bone leans back for each pixel it rises
  const BONE_MIN = 64;   // Fishbone: the shortest bone (its rise)
  const BONE_STEP = 40;  // Fishbone: the least step along the spine from one bone to the next
  const RIB = 16;        // Fishbone: an item's end to its bone
  const BLOCK_SPACE = 24; // two blocks on the same side of the line or spine

  // Flat node list (each with a parent id) -> linked tree, in document order.
  function buildTree(data) {
    const byId = new Map();
    const all = data.nodes.map((raw) => ({
      raw, id: raw.id, kids: [], parent: null, depth: 0, branch: null, side: 'right', color: 1,
      open: !raw.closed, w: 0, h: 0, tx: 0, ty: 0, cx: 0, cy: 0, ox: 0, oy: 0, dir: 'right', grow: 'right', angle: null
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
    // Items take their own colour, or their parent's (nodes are in document order, so the
    // parent's is set first).
    nodes.forEach((n) => {
      if (n.depth <= 1) return;
      n.side = n.branch.side;
      n.color = n.raw.color >= 1 && n.raw.color <= 9 ? n.raw.color : n.parent.color;
    });
    return { root, nodes, byId };
  }

  const visible = (n) => { for (let p = n.parent; p; p = p.parent) if (!p.open) return false; return true; };
  const showsKids = (n) => n.open && n.kids.length > 0;
  const rowH = (n) => Math.max(n.h + 6, n.depth === 1 ? BRANCH_ROW : ROW);
  const gapBetween = (a, b) => (showsKids(a) || showsKids(b) ? GROUP_GAP : 0);

  // The node and its shown descendants, in document order.
  function shownIn(n, out) {
    out = out || [];
    out.push(n);
    if (showsKids(n)) n.kids.forEach((c) => shownIn(c, out));
    return out;
  }

  function shift(n, dy) {
    n.ty += dy;
    if (showsKids(n)) n.kids.forEach((c) => shift(c, dy));
  }

  // How far a parent leans from the middle of its children: toward the last one (> 0) or the
  // first (< 0). Zero in Two sides; in All around it follows the branch's angle, so blocks fan out.
  let lean = 0;

  // Stacks sibling subtrees from y0 down; returns the height used.
  function stack(list, y0) {
    let y = y0;
    list.forEach((c, i) => {
      if (i) y += gapBetween(list[i - 1], c);
      y += place(c, y);
    });
    return y - y0;
  }

  // A node sits in the middle of its shown children (moved by `lean`).
  function place(n, y0) {
    const own = rowH(n);
    if (!showsKids(n)) { n.ty = y0 + own / 2; return own; }
    let used = stack(n.kids, y0);
    if (used < own) { n.kids.forEach((c) => shift(c, (own - used) / 2)); used = own; }
    const first = n.kids[0].ty, last = n.kids[n.kids.length - 1].ty, mid = (first + last) / 2;
    n.ty = lean >= 0 ? mid + lean * (last - mid) : mid - lean * (first - mid);
    return used;
  }

  // Columns going right (or left) from x = 0, one per depth; the first node's facing side sits
  // at x = 0. Sets dir and tx of every shown node in the list.
  function columns(list, side, depth0) {
    const colW = [];
    const widths = (n) => {
      colW[n.depth] = Math.max(colW[n.depth] || 0, n.w);
      if (showsKids(n)) n.kids.forEach(widths);
    };
    list.forEach(widths);
    const colX = [];
    colX[depth0] = 0;
    for (let d = depth0 + 1; d < colW.length; d++) colX[d] = colX[d - 1] + colW[d - 1] + GAP_COL;
    const setX = (n) => {
      n.dir = side;
      n.grow = side;
      n.tx = side === 'right' ? colX[n.depth] : -colX[n.depth] - n.w;
      if (showsKids(n)) n.kids.forEach(setX);
    };
    list.forEach(setX);
  }

  // ---------------------------------------------------------------- Two sides

  // Each depth is a column on its side.
  function layoutSides(tree, narrow) {
    const root = tree.root;
    const branches = root.kids;
    const sides = narrow ? { right: branches } : {
      left: branches.filter((b) => b.side === 'left'),
      right: branches.filter((b) => b.side !== 'left')
    };
    lean = 0;
    Object.keys(sides).forEach((side) => {
      const list = sides[side];
      if (!list.length) return;
      const height = stack(list, 0);
      list.forEach((b) => shift(b, -height / 2));
      columns(list, side, 1);
      const out = root.w / 2 + GAP_ROOT;
      list.forEach((b) => shownIn(b).forEach((n) => { n.tx += side === 'right' ? out : -out; }));
    });
  }

  // ---------------------------------------------------------------- All around

  const norm = (a) => ((a % 360) + 360) % 360;
  const rad = (a) => (a * Math.PI) / 180;
  // Degrees clockwise from 12 o'clock -> a unit vector on the screen (y goes down).
  const unit = (a) => [Math.sin(rad(a)), -Math.cos(rad(a))];

  // How a branch at angle a grows: a list up or down near 12 and 6 o'clock, else columns.
  function growOf(a) {
    a = norm(a);
    if (a < VERTICAL || a > 360 - VERTICAL) return 'up';
    if (Math.abs(a - 180) < VERTICAL) return 'down';
    return a < 180 ? 'right' : 'left';
  }

  const off = (a, b) => Math.abs(((a - b + 540) % 360) - 180); // degrees between two angles

  // The branches' angles. With no pins, the first is at 12 o'clock and the rest go clockwise in
  // document order, each with a share of the circle by the size of its face. Pinned ones keep
  // their angle; the others, still in document order, share the gaps between the pins. Which
  // gap each one goes to is chosen so that no gap gets crowded, and each stays near its angle
  // without pins, `home` (so one drag doesn't turn every other branch round the circle).
  function spread(branches, faces, pinned, home) {
    const n = branches.length, out = new Array(n), pins = [], free = [];
    const total = faces.reduce((s, x) => s + x, 0) || 1;
    const auto = [];
    let acc = 0;
    faces.forEach((f, i) => { auto[i] = norm(((acc + f / 2 - faces[0] / 2) / total) * 360); acc += f; });
    branches.forEach((b, i) => {
      const a = pinned ? pinned[b.id] : undefined;
      if (typeof a === 'number' && isFinite(a)) { out[i] = norm(a); pins.push(i); } else free.push(i);
    });
    if (!pins.length) return auto;
    if (!free.length) return out;
    // The gaps between the pins, clockwise; together they make the whole circle, also when two
    // pins share an angle.
    pins.sort((i, j) => out[i] - out[j] || i - j);
    const gaps = pins.map((pi, g) => {
      const last = g === pins.length - 1, pj = pins[last ? 0 : g + 1];
      const size = last ? 360 - (out[pi] - out[pins[0]]) : out[pj] - out[pi];
      return { from: out[pi], size: Math.max(size, 0.5), f0: faces[pi] / 2, f1: faces[pj] / 2 };
    });
    const fair = total / 360; // face per degree if the circle were shared evenly
    // A run of free branches in a gap: their angles, and what they cost. Crowding costs the gap's
    // share of the circle times its density cubed (1 when even). Each branch costs (degrees it
    // moves off `home` / 45) squared, plus CROSS for each pinned branch it goes past, on average.
    const pinAngles = pins.map((i) => out[i]);
    const crossed = (from, to) => {
      const d = ((to - from + 540) % 360) - 180; // the short way round, signed
      return pinAngles.filter((p) => { const q = ((p - from + 540) % 360) - 180; return d > 0 ? q > 0 && q < d : q < 0 && q > d; }).length;
    };
    const place = (gap, run, angles) => {
      const sum = gap.f0 + gap.f1 + run.reduce((s, i) => s + faces[i], 0);
      let cost = (gap.size / 360) * Math.pow(sum / gap.size / fair, 3);
      if (!run.length) return cost;
      // Degrees between two neighbours' rays: their half faces, at up to COMPRESS of the even
      // share, or less in a crowded gap.
      const per = Math.min(COMPRESS / fair, gap.size / sum), n = run.length;
      const sep = [];
      for (let q = 0; q <= n; q++) sep.push(per * ((q ? faces[run[q - 1]] / 2 : gap.f0) + (q < n ? faces[run[q]] / 2 : gap.f1)));
      // Each branch as near home as it can be, in order and spaced: with y = x - (the spaces
      // before it) this is an ordered least-squares fit (pool adjacent violators), kept in range.
      const cum = [];
      let acc = 0;
      for (let q = 0; q < n; q++) { acc += sep[q]; cum.push(acc); }
      const hi = gap.size - acc - sep[n];
      const pools = [];
      run.forEach((i, q) => {
        let h = norm(home[i] - gap.from);
        if (h > gap.size + (360 - gap.size) / 2) h -= 360; // nearer the gap's start than its end
        pools.push([h - cum[q], 1]);
        while (pools.length > 1 && pools[pools.length - 2][0] / pools[pools.length - 2][1] > pools[pools.length - 1][0] / pools[pools.length - 1][1]) {
          const last = pools.pop();
          pools[pools.length - 1][0] += last[0];
          pools[pools.length - 1][1] += last[1];
        }
      });
      let q = 0;
      pools.forEach(([total, count]) => {
        const y = Math.min(Math.max(total / count, 0), hi);
        for (let c = 0; c < count; c++, q++) {
          const i = run[q], angle = norm(gap.from + y + cum[q]);
          if (angles) angles[i] = angle;
          cost += (Math.pow(off(angle, home[i]) / 45, 2) + CROSS * crossed(home[i], angle)) / free.length;
        }
      });
      return cost;
    };
    // Every way of cutting the free branches (in document order, starting at any of them) into
    // one run per gap; the cheapest wins. A run is free[at], free[at + 1]… (round the end), and
    // its cost in each gap is worked out once.
    const m = free.length, k = gaps.length;
    const run = (at, len) => { const r = []; for (let q = 0; q < len; q++) r.push(free[(at + q) % m]); return r; };
    const runCost = gaps.map((gap) => free.map((x, at) => {
      const row = [];
      for (let len = 0; len <= m; len++) row.push(place(gap, run(at, len)));
      return row;
    }));
    let best = null;
    for (let s = 0; s < m; s++) {
      const cost = [], cut = [];
      for (let g = 0; g <= k; g++) { cost.push(new Array(m + 1).fill(Infinity)); cut.push(new Array(m + 1).fill(0)); }
      cost[0][0] = 0;
      for (let g = 0; g < k; g++) {
        for (let i = 0; i <= m; i++) {
          if (cost[g][i] === Infinity) continue;
          for (let j = g === k - 1 ? m : i; j <= m; j++) {
            const c = cost[g][i] + runCost[g][(s + i) % m][j - i];
            if (c < cost[g + 1][j]) { cost[g + 1][j] = c; cut[g + 1][j] = i; }
          }
        }
      }
      if (!best || cost[k][m] < best.cost - 1e-9) best = { cost: cost[k][m], s, cut };
    }
    let j = m;
    for (let g = k; g > 0; g--) {
      const i = best.cut[g][j];
      place(gaps[g - 1], run((best.s + i) % m, j - i), out);
      j = i;
    }
    return out;
  }

  // Lays one branch out around (0, 0), the middle of its side that faces the root.
  function block(b, grow, a) {
    const nodes = shownIn(b);
    if (grow === 'right' || grow === 'left') {
      lean = Math.cos(rad(a)); // upper blocks spread up, lower ones down
      stack([b], 0);
      lean = 0;
      columns([b], grow, 1);
      const y = b.ty;
      nodes.forEach((n) => { n.ty -= y; });
      return;
    }
    // A list: the branch, then each shown item on its own row, indented by depth. A list that
    // leans left is mirrored sideways; one going up is mirrored upward, so it reads outward too.
    const mirror = norm(a) > 180;
    let y = 0;
    nodes.forEach((n) => {
      const h = n === b ? n.h : rowH(n);
      const indent = (n.depth - 1) * INDENT;
      n.tx = mirror ? b.w / 2 - indent - n.w : indent - b.w / 2;
      n.ty = n === b ? n.h / 2 : y + h / 2;
      n.dir = mirror ? 'left' : 'right';
      n.grow = grow;
      y += n === b ? n.h + 8 : h;
    });
    if (grow === 'up') nodes.forEach((n) => { n.ty = -n.ty; });
    // The list as a whole sits in the middle of the ray, so it reaches out as far on each side.
    let lo = Infinity, hi = -Infinity;
    nodes.forEach((n) => { lo = Math.min(lo, n.tx); hi = Math.max(hi, n.tx + n.w); });
    const mid = (lo + hi) / 2;
    nodes.forEach((n) => { n.tx -= mid; });
  }

  // The middle of a branch's side that faces the root (facing() in app.js).
  function facing(b) {
    if (b.grow === 'left') return [b.tx + b.w, b.ty];
    if (b.grow === 'down') return [b.tx + b.w / 2, b.ty - b.h / 2];
    if (b.grow === 'up') return [b.tx + b.w / 2, b.ty + b.h / 2];
    return [b.tx, b.ty];
  }

  // Boxes that stand for a block: each node, joined to its parent (which also covers the line
  // between them), with a margin.
  function hull(b) {
    const m = BLOCK_GAP;
    const box = (n) => [n.tx, n.ty - n.h / 2, n.tx + n.w, n.ty + n.h / 2];
    return shownIn(b).map((n) => {
      const r = box(n);
      if (n !== b) {
        const p = box(n.parent);
        r[0] = Math.min(r[0], p[0]); r[1] = Math.min(r[1], p[1]);
        r[2] = Math.max(r[2], p[2]); r[3] = Math.max(r[3], p[3]);
      }
      return [r[0] - m, r[1] - m, r[2] + m, r[3] + m];
    });
  }

  function outline(rects) {
    const o = [Infinity, Infinity, -Infinity, -Infinity];
    rects.forEach((r) => { o[0] = Math.min(o[0], r[0]); o[1] = Math.min(o[1], r[1]); o[2] = Math.max(o[2], r[2]); o[3] = Math.max(o[3], r[3]); });
    return o;
  }

  const meets = (a, b, dx, dy) => a[0] + dx < b[2] && b[0] < a[2] + dx && a[1] + dy < b[3] && b[1] < a[3] + dy;

  // The width a block shows the root at angle a: its boxes seen across the ray.
  function face(b, a) {
    block(b, growOf(a), a);
    const [ux, uy] = unit(a);
    let lo = Infinity, hi = -Infinity;
    hull(b).forEach((r) => [[r[0], r[1]], [r[2], r[1]], [r[0], r[3]], [r[2], r[3]]].forEach(([x, y]) => {
      const s = x * -uy + y * ux;
      lo = Math.min(lo, s);
      hi = Math.max(hi, s);
    }));
    return Math.max(hi - lo, 60);
  }

  // Each branch's wedge of the circle: [start, size] in degrees. Two neighbours split the turn
  // between their angles by the size of their faces.
  function wedges(angles, faces) {
    const n = angles.length, out = angles.map(() => [0, 360]);
    if (n < 2) return angles.map((a) => [norm(a - 180), 360]);
    const order = angles.map((a, i) => i).sort((i, j) => angles[i] - angles[j]);
    const cut = order.map((i, k) => {
      const j = order[(k + 1) % n];
      const gap = norm(angles[j] - angles[i]) || (n === 1 ? 360 : 0);
      return norm(angles[i] + (gap * faces[i]) / (faces[i] + faces[j]));
    });
    order.forEach((i, k) => {
      const start = cut[(k - 1 + n) % n], end = cut[k];
      out[i] = [start, norm(end - start)];
    });
    return out;
  }

  // Is every corner of the boxes (moved by dx, dy) inside the wedge, as seen from the root's middle?
  function inside(rects, dx, dy, w) {
    return rects.every((r) => [[r[0], r[1]], [r[2], r[1]], [r[0], r[3]], [r[2], r[3]]].every(([x, y]) => {
      const a = (Math.atan2(x + dx, -(y + dy)) * 180) / Math.PI;
      return norm(a - w[0]) <= w[1];
    }));
  }

  // Does the segment s = [x1, y1, x2, y2] cross the box moved by (dx, dy)? (Liang-Barsky clipping.)
  function crosses(s, box, dx, dy) {
    const vx = s[2] - s[0], vy = s[3] - s[1];
    const p = [-vx, vx, -vy, vy];
    const q = [s[0] - box[0] - dx, box[2] + dx - s[0], s[1] - box[1] - dy, box[3] + dy - s[1]];
    let t0 = 0, t1 = 1;
    for (let i = 0; i < 4; i++) {
      if (p[i] === 0) { if (q[i] < 0) return false; continue; }
      const t = q[i] / p[i];
      if (p[i] < 0) { if (t > t1) return false; if (t > t0) t0 = t; } else { if (t < t0) return false; if (t < t1) t1 = t; }
    }
    return true;
  }

  const GROW_VEC = { right: [1, 0], left: [-1, 0], down: [0, 1], up: [0, -1] };

  // The line from the root's edge into a branch's facing side at (x3, y3), as the page draws it
  // (drawSpoke in app.js), cut into eight segments. The root's middle is at (0, 0).
  function spoke(root, x3, y3, grow) {
    const len = Math.hypot(x3, y3) || 1, vx = x3 / len, vy = y3 / len, r0 = reach(root, vx, vy);
    const x0 = vx * r0, y0 = vy * r0;
    const k = Math.hypot(x3 - x0, y3 - y0) * 0.45, g = GROW_VEC[grow];
    const x1 = x0 + vx * k, y1 = y0 + vy * k, x2 = x3 - g[0] * k, y2 = y3 - g[1] * k;
    const at = (t) => {
      const s = 1 - t;
      return [s * s * s * x0 + 3 * s * s * t * x1 + 3 * s * t * t * x2 + t * t * t * x3,
        s * s * s * y0 + 3 * s * s * t * y1 + 3 * s * t * t * y2 + t * t * t * y3];
    };
    const out = [];
    let a = at(0);
    for (let i = 1; i <= 8; i++) {
      const b = at(i / 8);
      out.push([a[0], a[1], b[0], b[1]]);
      a = b;
    }
    return out;
  }

  // From the root's middle to its edge, going along (ux, uy).
  function reach(root, ux, uy) {
    const x = Math.abs(ux) > 1e-9 ? root.w / 2 / Math.abs(ux) : Infinity;
    const y = Math.abs(uy) > 1e-9 ? root.h / 2 / Math.abs(uy) : Infinity;
    return Math.min(x, y);
  }

  // Branches all around the root; each one's items grow outward, away from it.
  // 1. Each branch gets a wedge of the circle, and its block moves out along its ray until it
  //    fits inside: blocks don't meet and the lines from the root stay clear of other blocks.
  // 2. Wedges leave room near the root, so each block then moves back in along its ray as far
  //    as it can while blocks still don't meet and no line from the root crosses a block.
  function layoutAround(tree, pinned) {
    const root = tree.root;
    const branches = root.kids;
    if (!branches.length) return;
    // The face each block shows the root decides its share of the circle: guess it from
    // columns, then work it out again with the real shapes and angles.
    // With pins, the angles the branches would have without them are worked out first: the
    // others stay near those.
    const share = (pins, home) => {
      let faces = branches.map((b) => face(b, 90));
      let angles = spread(branches, faces, pins, home);
      faces = branches.map((b, i) => face(b, angles[i]));
      angles = spread(branches, faces, pins, home);
      return { angles, faces: branches.map((b, i) => face(b, angles[i])) };
    };
    const any = pinned && branches.some((b) => typeof pinned[b.id] === 'number' && isFinite(pinned[b.id]));
    const { angles, faces } = share(any ? pinned : null, any ? share(null).angles : null);
    const room = wedges(angles, faces);
    const rootBox = [root.tx - BLOCK_GAP, root.ty - root.h / 2 - BLOCK_GAP, root.tx + root.w + BLOCK_GAP, root.ty + root.h / 2 + BLOCK_GAP];

    // A block's shape at angle a, laid out around (0, 0) on its ray.
    const shape = (b, a) => {
      block(b, growOf(a), a);
      const rects = hull(b), [ux, uy] = unit(a);
      return { a, rects, all: outline(rects), ux, uy, f: facing(b), grow: b.grow, start: reach(root, ux, uy) + GAP_RING };
    };
    const blocks = branches.map((b, i) => Object.assign({ b, base: angles[i], pin: !!(pinned && typeof pinned[b.id] === 'number' && isFinite(pinned[b.id])) }, shape(b, angles[i])));
    const move = (B, S, r) => {
      Object.assign(B, S);
      const dx = r * B.ux, dy = r * B.uy;
      B.r = r;
      B.at = B.rects.map((q) => [q[0] + dx, q[1] + dy, q[2] + dx, q[3] + dy]);
      B.box = [B.all[0] + dx, B.all[1] + dy, B.all[2] + dx, B.all[3] + dy];
      B.line = spoke(root, B.f[0] + dx, B.f[1] + dy, B.grow);
    };
    const lineHits = (line, C) => line.some((s) => crosses(s, C.box, 0, 0) && C.at.some((q) => crosses(s, q, 0, 0)));
    // Is shape S at r clear of the root and of the blocks in `others`? With lines, also of
    // their lines from the root, and its own line of them.
    const clear = (S, r, others, lines) => {
      const dx = r * S.ux, dy = r * S.uy;
      const box = [S.all[0] + dx, S.all[1] + dy, S.all[2] + dx, S.all[3] + dy];
      if (meets(box, rootBox, 0, 0) && S.rects.some((q) => meets(q, rootBox, dx, dy))) return false;
      for (const C of others) {
        if (meets(box, C.box, 0, 0) && S.rects.some((q) => meets(q, C.box, dx, dy) && C.at.some((t) => meets(q, t, dx, dy)))) return false;
      }
      if (!lines) return true;
      const line = spoke(root, S.f[0] + dx, S.f[1] + dy, S.grow);
      for (const C of others) {
        if (lineHits(line, C)) return false;
        if (C.line.some((t) => crosses(t, S.all, dx, dy) && S.rects.some((q) => crosses(t, q, dx, dy)))) return false;
      }
      return true;
    };
    // Steps get longer far from the root, where a few pixels don't show.
    const step = (r) => STEP + r * 0.02;

    const size = (S) => Math.hypot(S.all[2] - S.all[0], S.all[3] - S.all[1]);

    // 1. In its wedge, clear of the blocks placed before it.
    blocks.forEach((B, i) => {
      const done = blocks.slice(0, i);
      let r = B.start, k = 0;
      while (k < 1500 && !(inside(B.rects, r * B.ux, r * B.uy, room[i]) && clear(B, r, done, false))) { r += step(r); k++; }
      if (k === 1500) { r = B.start; k = 0; while (k < 4000 && !clear(B, r, done, false)) { r += step(r); k++; } }
      move(B, {}, r);
    });
    // 2. Back in toward the root, a few rounds. A branch may also turn, if that lets it come
    //    closer: each degree counts as TURN pixels further out, or PIN_TURN for a branch the user
    //    pinned, which turns only when its angle is taken (two pins on almost the same ray).
    //    A block whose place breaks the rules takes any place that keeps them.
    for (let round = 0; round < ROUNDS; round++) {
      let moved = false;
      // Pinned blocks first; then the ones furthest out, so a small block isn't shut out by its
      // neighbours coming in first.
      const order = blocks.filter((B) => B.pin).concat(blocks.filter((B) => !B.pin).sort((P, Q) => Q.r - P.r));
      order.forEach((B) => {
        const others = blocks.filter((C) => C !== B), per = B.pin ? PIN_TURN : TURN;
        let score = clear(B, B.r, others, true) ? B.r + per * off(B.a, B.base) : Infinity, best = null;
        const limit = Math.max(B.r, ...others.map((C) => C.r + size(C))) + size(B);
        const turn = (d) => {
          const a = norm(B.base + d), u = unit(a), cost = per * Math.abs(d);
          if (reach(root, u[0], u[1]) + GAP_RING + cost >= score - 0.5) return;
          const S = shape(B.b, a);
          for (let r = S.start; r + cost < score - 0.5 && r <= limit; r += step(r)) {
            if (clear(S, r, others, true)) { score = r + cost; best = [S, r]; break; }
          }
        };
        if (B.pin) {
          // On its own angle, unless the other pinned blocks alone would send it out by more
          // than its size there, or it has no place there at all, or only one past all the others.
          turn(0);
          const S = shape(B.b, B.base), pins = others.filter((C) => C.pin), far = S.start + size(S);
          const at = best ? best[1] : B.r;
          let r = S.start;
          while (r <= far && !clear(S, r, pins, true)) r += step(r);
          if (r > far || score === Infinity || others.every((C) => at > C.r + size(C))) PIN_TURNS.slice(1).forEach(turn);
        } else TURNS.forEach(turn);
        if (best) { move(B, best[0], best[1]); moved = true; }
      });
      if (!moved) break;
    }
    blocks.forEach((B) => {
      B.b.angle = Math.round(B.a);
      block(B.b, growOf(B.a), B.a);
      const dx = B.r * B.ux, dy = B.r * B.uy;
      shownIn(B.b).forEach((n) => { n.tx += dx; n.ty += dy; });
    });
  }


  // ---------------------------------------------------------------- Right-hand tree

  // Two sides with every branch on the right: read top to bottom, like a table of contents.
  function layoutTree(tree) {
    layoutSides(tree, true);
  }

  // ---------------------------------------------------------------- Org chart

  // The width each shown subtree needs. A node whose shown children are all leaves lists them
  // in a column below it (orgList), so the chart doesn't get too wide; the others put their
  // children in a row.
  function orgWidth(n, levels) {
    levels[n.depth] = Math.max(levels[n.depth] || 0, n.h);
    n.orgList = false;
    if (!showsKids(n)) { n.orgW = n.w; return n.orgW; }
    if (n.depth > 0 && n.kids.every((c) => !showsKids(c))) {
      n.orgList = true;
      n.orgW = Math.max(n.w, INDENT + Math.max(...n.kids.map((c) => c.w)));
      return n.orgW;
    }
    const row = n.kids.reduce((sum, c) => sum + orgWidth(c, levels), 0) + ORG_GAP_X * (n.kids.length - 1);
    n.orgW = Math.max(n.w, row);
    return n.orgW;
  }

  function placeOrg(n, left, levelY) {
    n.ty = levelY[n.depth];
    n.dir = 'right';
    n.grow = 'down';
    n.listed = false;
    n.tx = left + (n.orgW - n.w) / 2;
    if (!showsKids(n)) return;
    if (n.orgList) {
      n.tx = left;
      let y = n.ty + n.h / 2 + LIST_GAP;
      n.kids.forEach((c) => {
        const h = rowH(c);
        c.tx = n.tx + INDENT;
        c.ty = y + h / 2;
        c.dir = 'right';
        c.grow = 'down';
        c.listed = true;
        y += h;
      });
      return;
    }
    const row = n.kids.reduce((sum, c) => sum + c.orgW, 0) + ORG_GAP_X * (n.kids.length - 1);
    let x = left + (n.orgW - row) / 2;
    n.kids.forEach((c) => { placeOrg(c, x, levelY); x += c.orgW + ORG_GAP_X; });
    // Over the middle of its children, inside its own span.
    const first = n.kids[0], last = n.kids[n.kids.length - 1];
    const mid = (first.tx + first.w / 2 + last.tx + last.w / 2) / 2;
    n.tx = Math.min(Math.max(mid - n.w / 2, left), left + n.orgW - n.w);
  }

  // Top-down: the root on top, each level a row below it.
  function layoutOrg(tree) {
    const root = tree.root, levels = [];
    orgWidth(root, levels);
    const levelY = [0];
    for (let d = 1; d < levels.length; d++) levelY[d] = levelY[d - 1] + (levels[d - 1] || 0) / 2 + ORG_GAP_Y + (levels[d] || 0) / 2;
    placeOrg(root, -root.orgW / 2, levelY);
    const dx = -root.w / 2 - root.tx;
    shownIn(root).forEach((n) => { n.tx += dx; });
  }

  // ---------------------------------------------------------------- Timeline and Fishbone

  // A branch with what's inside it as a list, the branch's facing side at y = 0 and its left
  // edge at x = 0: the list goes up (above the line) or down. Returns the block's width.
  function listBlock(b, up) {
    b.tx = 0;
    b.ty = up ? -b.h / 2 : b.h / 2;
    b.dir = 'right';
    b.grow = up ? 'up' : 'down';
    b.listed = false;
    let y = b.h + LIST_GAP, right = b.w;
    shownIn(b).slice(1).forEach((n) => {
      const h = rowH(n);
      n.tx = (n.depth - b.depth) * INDENT;
      n.ty = up ? -(y + h / 2) : y + h / 2;
      n.dir = 'right';
      n.grow = b.grow;
      n.listed = true;
      right = Math.max(right, n.tx + n.w);
      y += h;
    });
    return right;
  }

  // The root at the left end of a line; the branches along it in order, above and below in turn.
  function layoutTimeline(tree) {
    const root = tree.root, start = root.w / 2 + GAP_ROOT;
    const end = { up: -Infinity, down: -Infinity };
    let prev = null;
    root.kids.forEach((b, i) => {
      const up = i % 2 === 0, side = up ? 'up' : 'down';
      const width = listBlock(b, up);
      let x = Math.max(start, end[side] + BLOCK_SPACE);
      if (prev) x = Math.max(x, prev.tx + Math.min(prev.w, 120) / 2 + AXIS_STEP);
      shownIn(b).forEach((n) => { n.tx += x; n.ty += up ? -AXIS_GAP : AXIS_GAP; });
      end[side] = x + width;
      prev = b;
    });
  }

  // The root is the head on the right; a spine runs left from it, and each branch sits at the
  // end of a slanted bone, above and below in turn. Its causes (the items inside it) hang from
  // the bone on short ribs, top to bottom in order; what's inside them is a list under them.
  function layoutFishbone(tree) {
    const root = tree.root;
    const limit = { up: -root.w / 2, down: -root.w / 2 }; // the next block on each side ends left of this
    let prevX = Infinity;
    root.kids.forEach((b, i) => {
      const up = i % 2 === 0, side = up ? 'up' : 'down';
      const rows = shownIn(b).slice(1);
      const height = rows.reduce((sum, n) => sum + rowH(n), 0);
      const rise = Math.max(BONE_MIN, height + 2 * LIST_GAP + 12);
      const run = rise * BONE_RUN;
      // Laid out with the bone's spine end at x = 0, then moved left along the spine.
      const sign = up ? -1 : 1;
      const boneX = (y) => -run * Math.abs(y) / rise;
      b.run = run;
      b.tx = -run - b.w / 2;
      b.ty = sign * (rise + b.h / 2);
      b.dir = 'right';
      b.grow = up ? 'down' : 'up'; // toward the spine, where its causes are
      b.listed = false;
      let y = up ? -rise + LIST_GAP + 6 : LIST_GAP + 6;
      const right = new Map();
      rows.forEach((n) => {
        const h = rowH(n);
        n.ty = y + h / 2;
        let r = boneX(n.ty) - RIB - (n.depth - b.depth - 1) * INDENT;
        if (n.depth > b.depth + 1) r = Math.min(r, right.get(n.parent.id) - INDENT);
        right.set(n.id, r);
        n.tx = r - n.w;
        n.dir = 'left';
        n.grow = 'down';
        n.listed = true;
        y += h;
      });
      const nodes = shownIn(b);
      let lo = Infinity, hi = 0;
      nodes.forEach((n) => { lo = Math.min(lo, n.tx); hi = Math.max(hi, n.tx + n.w); });
      const x = Math.min(prevX - BONE_STEP, limit[side] - BLOCK_SPACE - hi);
      nodes.forEach((n) => { n.tx += x; });
      limit[side] = x + lo;
      prevX = x;
    });
  }

  // ---------------------------------------------------------------- all layouts

  // Sets tx (left edge) and ty (vertical centre) of every shown node; root centre at 0,0.
  // opts.mode: one of LAYOUTS ('sides' by default); opts.angles: pinned branch angles for
  // 'around'. Each node gets dir (the way its label faces) and grow (the way what's inside it
  // goes); listed marks an item in a list. User offsets (ox, oy) move a node with its subtree.
  function layout(tree, narrow, opts) {
    opts = opts || {};
    const root = tree.root;
    root.tx = -root.w / 2;
    root.ty = 0;
    root.dir = 'right';
    root.grow = null;
    tree.nodes.forEach((n) => { n.listed = undefined; n.run = 0; });
    if (opts.mode === 'around') layoutAround(tree, opts.angles);
    else if (opts.mode === 'tree') layoutTree(tree);
    else if (opts.mode === 'org') { layoutOrg(tree); root.grow = 'down'; }
    else if (opts.mode === 'timeline') layoutTimeline(tree);
    else if (opts.mode === 'fishbone') layoutFishbone(tree);
    else layoutSides(tree, narrow);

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

  // Degrees clockwise from 12 o'clock of the vector (dx, dy) on the screen.
  const angleOf = (dx, dy) => norm(Math.round((Math.atan2(dx, -dy) * 180) / Math.PI));

  // The lower-case text that search looks in.
  function hay(raw) {
    const pairs = (list) => (list || []).reduce((acc, f) => acc.concat(f), []);
    return [raw.label, raw.text].concat(raw.list || [], pairs(raw.facts), pairs(raw.quiz), raw.tags || [],
      (raw.code || []).map((b) => b && b.text))
      .filter(Boolean).join(' ').toLowerCase();
  }

  // Formulas in item text, as in Pandoc and Obsidian: $$...$$ is shown on its own, $...$ in the
  // line. An opening $ has no space after it; a closing $ has no space before it and no digit
  // after it, so "$5 and $10" stays text. \$ is a plain dollar sign. `Code` in backticks, as in
  // Markdown, is never math: a run of backticks pairs with the next run as long, on the same line.
  // The text as parts: { text }, { code, src } or { tex, display, src } (src: as written).
  // split_math in dtm.py follows the same rules (tests/fixtures/math.json checks both).
  const SPACE = /\s/, DIGIT = /[0-9]/;
  function splitMath(s) {
    s = s == null ? '' : String(s);
    const out = [];
    let text = '', i = 0;
    const flush = () => { if (text) out.push({ text }); text = ''; };
    while (i < s.length) {
      const ch = s[i];
      if (ch === '\\' && s[i + 1] === '$') { text += '$'; i += 2; continue; }
      if (ch === '`') {
        let n = 1;
        while (s[i + n] === '`') n++;
        const end = closeCode(s, i + n, n);
        if (end >= 0) {
          flush();
          out.push({ code: codeSpan(s.slice(i + n, end)), src: s.slice(i, end + n) });
          i = end + n;
        } else { text += s.slice(i, i + n); i += n; }
        continue;
      }
      if (ch !== '$') { text += ch; i++; continue; }
      if (s[i + 1] === '$') {
        const end = closeDisplay(s, i + 2);
        if (end >= 0 && s.slice(i + 2, end).trim()) {
          flush();
          out.push({ tex: s.slice(i + 2, end).trim(), display: true, src: s.slice(i, end + 2) });
          i = end + 2;
        } else { text += '$$'; i += 2; }
        continue;
      }
      const end = i + 1 < s.length && !SPACE.test(s[i + 1]) ? closeInline(s, i + 1) : -1;
      if (end >= 0) {
        flush();
        out.push({ tex: s.slice(i + 1, end), display: false, src: s.slice(i, end + 1) });
        i = end + 1;
      } else { text += '$'; i++; }
    }
    flush();
    return out;
  }
  // Where the run of exactly n backticks that closes a code span starts, on the same line, or -1.
  function closeCode(s, from, n) {
    for (let j = from; j < s.length;) {
      if (s[j] === '\n') return -1;
      if (s[j] !== '`') { j++; continue; }
      let k = j;
      while (s[k] === '`') k++;
      if (k - j === n) return j;
      j = k;
    }
    return -1;
  }
  // A code span's text: \$ is a dollar sign, as everywhere in the text; one space inside each end
  // goes, as in Markdown, so `` `x` `` shows `x`.
  function codeSpan(c) {
    c = c.replace(/\\\$/g, '$');
    return c.length > 2 && c[0] === ' ' && c[c.length - 1] === ' ' && c.trim() ? c.slice(1, -1) : c;
  }
  // Where a $$ formula ends, or -1.
  function closeDisplay(s, from) {
    for (let j = from; j < s.length - 1; j++) {
      if (s[j] === '\\') j++;
      else if (s[j] === '$' && s[j + 1] === '$') return j;
    }
    return -1;
  }
  // Where a $ formula ends, or -1: the first $ not followed by a digit, if no space comes before it.
  function closeInline(s, from) {
    for (let j = from; j < s.length; j++) {
      const c = s[j];
      if (c === '\\') j++;
      else if (c === '\n') return -1;
      else if (c === '$' && !DIGIT.test(s[j + 1] || '')) return SPACE.test(s[j - 1]) ? -1 : j;
    }
    return -1;
  }
  const hasMath = (s) => splitMath(s).some((p) => p.tex !== undefined);
  // Text split into paragraphs at line breaks, except inside a $$ formula.
  function paras(text) {
    const out = [];
    let open = null;
    String(text == null ? '' : text).split(/\n+/).forEach((line) => {
      const piece = open === null ? line : open + '\n' + line;
      if (openDisplay(piece)) open = piece; else { out.push(piece); open = null; }
    });
    if (open !== null) out.push(...open.split('\n'));
    return out;
  }
  function openDisplay(s) {
    let n = 0;
    for (let j = 0; j < s.length - 1; j++) {
      if (s[j] === '\\') j++;
      else if (s[j] === '$' && s[j + 1] === '$') { n++; j++; }
    }
    return n % 2 === 1;
  }

  // ---------------------------------------------------------------- code

  // An item's code blocks are coloured here, offline, by a small scanner: comments, strings,
  // numbers and constants, keywords, types, function and macro names, and attributes (Rust's
  // #[...] and lifetimes, decorators, shell variables, keys in config files). Rust has its own
  // rules, a few common languages their keywords, any other language the generic rules; console
  // output and plain text stay as they are.
  // highlight(text, lang) -> [[class, text], ...], class '' (plain) or one of CODE_CLASSES.
  const CODE_CLASSES = ['com', 'str', 'num', 'kw', 'ty', 'fn', 'at'];
  const wordSet = (s) => new Set(s.split(' '));
  const C_COMMENTS = { line: ['//'], block: ['/*', '*/'] };
  const CODE_LANGS = new Map();
  const defineLang = (names, spec) => names.split(' ').forEach((n) => CODE_LANGS.set(n, spec));
  defineLang('rust rs', Object.assign({}, C_COMMENTS, {
    rust: true, caps: true, quotes: '"',
    kw: wordSet('as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move ' +
      'mut pub ref return self Self static struct super trait type union unsafe use where while yield'),
    lit: wordSet('true false'),
    ty: wordSet('bool char str u8 u16 u32 u64 u128 usize i8 i16 i32 i64 i128 isize f32 f64')
  }));
  defineLang('python py', {
    line: ['#'], quotes: '"\'', triple: true, prefix: /[rRbBfFuU]{1,2}(?=["'])/y, deco: true, caps: true,
    kw: wordSet('and as assert async await break class continue def del elif else except finally for from global if import ' +
      'in is lambda nonlocal not or pass raise return try while with yield match case'),
    lit: wordSet('True False None'),
    ty: wordSet('int float str bool list dict set tuple bytes object complex')
  });
  defineLang('javascript js jsx mjs cjs typescript ts tsx', Object.assign({}, C_COMMENTS, {
    quotes: '"\'`', deco: true, caps: true,
    kw: wordSet('as async await break case catch class const continue debugger default delete do else enum export extends ' +
      'finally for from function if implements import in instanceof interface let new of private protected public readonly ' +
      'return static super switch this throw try type typeof var void while with yield'),
    lit: wordSet('true false null undefined NaN Infinity'),
    ty: wordSet('string number boolean bigint symbol any unknown never object')
  }));
  defineLang('go golang', Object.assign({}, C_COMMENTS, {
    quotes: '"\'`',
    kw: wordSet('break case chan const continue default defer else fallthrough for func go goto if import interface map ' +
      'package range return select struct switch type var'),
    lit: wordSet('true false nil iota'),
    ty: wordSet('bool byte complex64 complex128 error float32 float64 int int8 int16 int32 int64 rune string uint uint8 ' +
      'uint16 uint32 uint64 uintptr any')
  }));
  defineLang('c h cpp c++ cc cxx hpp hxx', Object.assign({}, C_COMMENTS, {
    quotes: '"\'', pre: true,
    kw: wordSet('auto break case catch class const constexpr continue default delete do else enum explicit extern for friend ' +
      'goto if inline namespace new noexcept operator private protected public return sizeof static struct switch template ' +
      'this throw try typedef typename union using virtual volatile while'),
    lit: wordSet('true false NULL nullptr'),
    ty: wordSet('bool char double float int long short signed unsigned void size_t int8_t int16_t int32_t int64_t uint8_t ' +
      'uint16_t uint32_t uint64_t string vector')
  }));
  defineLang('java kotlin kt cs csharp c# swift scala dart', Object.assign({}, C_COMMENTS, {
    quotes: '"\'', deco: true, caps: true,
    kw: wordSet('abstract as break case catch class const continue default do else enum extends final finally for fun func ' +
      'if implements import in interface internal is let namespace new object open override package private protected ' +
      'public return sealed static super switch this throw throws try using val var when where while'),
    lit: wordSet('true false null nil'),
    ty: wordSet('boolean byte char double float int long short void string bool decimal')
  }));
  defineLang('sh bash shell zsh', {
    line: ['#'], quotes: '"\'', vars: true,
    kw: wordSet('if then else elif fi for while until do done case esac in function return export local readonly exit'),
    lit: wordSet('true false')
  });
  defineLang('toml ini cfg', { line: ['#', ';'], quotes: '"\'', sections: true, keys: /[A-Za-z0-9_.-]+(?=[ \t]*=)/y, lit: wordSet('true false') });
  defineLang('yaml yml', { line: ['#'], quotes: '"\'', keys: /[A-Za-z0-9_.-]+(?=[ \t]*:(?:\s|$))/y, lit: wordSet('true false null') });
  defineLang('json jsonc json5', Object.assign({}, C_COMMENTS, { quotes: '"', jsonKeys: true, lit: wordSet('true false null') }));
  defineLang('sql', {
    line: ['--'], block: ['/*', '*/'], quotes: '\'"', ci: true,
    kw: wordSet('select from where and or not insert into values update set delete create table drop alter add primary key ' +
      'foreign references join left right inner outer on as group by order having limit offset distinct union all is in ' +
      'like between case when then else end index view begin commit rollback'),
    lit: wordSet('null true false'),
    ty: wordSet('int integer bigint smallint text varchar char boolean date timestamp real float numeric serial')
  });
  'text txt plain plaintext console output terminal log none'.split(' ').forEach((n) => CODE_LANGS.set(n, null));
  const GENERIC = Object.assign({}, C_COMMENTS, {
    quotes: '"\'',
    kw: wordSet('if else elif for while do return break continue function func fn def class struct enum interface trait impl ' +
      'import from export package module use let var const new this self match case switch try catch except finally throw ' +
      'raise yield async await in of is not and or public private static'),
    lit: wordSet('true false null nil None True False undefined')
  });
  const codeSpec = (lang) => {
    const key = String(lang || '').toLowerCase();
    return CODE_LANGS.has(key) ? CODE_LANGS.get(key) : GENERIC;
  };

  const IDENT = /[A-Za-z_][A-Za-z0-9_]*/y;
  const NUMBER = /(?:0[xX][0-9a-fA-F_]+|0[oO][0-7_]+|0[bB][01_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d[\d_]*)?)(?:[A-Za-z_][A-Za-z0-9_]*)?/y;
  const RUST_RAW = /b?r(#*)"[\s\S]*?"\1/y;
  const RUST_CHAR = /b?'(?:\\(?:x[0-9a-fA-F]{2}|u\{[0-9a-fA-F_]{1,6}\}|[^\n])|[^\\'\n])'/yu;
  const LIFETIME = /'[A-Za-z_][A-Za-z0-9_]*/y;
  const DECORATOR = /@[A-Za-z_][A-Za-z0-9_.]*/y;
  const SHELL_VAR = /\$(?:\{[^}\n]*\}|[A-Za-z_][A-Za-z0-9_]*|[0-9#?@*$!-])/y;
  const CONSTANT = /^(?:[A-Z][A-Z0-9]*_[A-Z0-9_]*|[A-Z]{2,}[A-Z0-9]*)$/;

  function highlight(code, lang) {
    code = code == null ? '' : String(code);
    const spec = codeSpec(lang), out = [], n = code.length;
    const push = (cls, s) => {
      if (!s) return;
      const last = out[out.length - 1];
      if (last && last[0] === cls) last[1] += s; else out.push([cls, s]);
    };
    if (!spec) { push('', code); return out; }
    const match = (re, at) => { re.lastIndex = at; const m = re.exec(code); return m ? m[0] : ''; };
    const lineEnd = (at) => { const e = code.indexOf('\n', at); return e < 0 ? n : e; };
    const lineSoFar = (at) => code.slice(code.lastIndexOf('\n', at - 1) + 1, at);
    // The end of a quoted string that starts at `at`: a backslash escapes the next character.
    const stringEnd = (at, q, multi) => {
      let j = at + q.length;
      while (j < n) {
        if (code[j] === '\\') j += 2;
        else if (code.startsWith(q, j)) return j + q.length;
        else if (code[j] === '\n' && !multi) return j;
        else j++;
      }
      return n;
    };
    let i = 0;
    while (i < n) {
      const ch = code[i];
      let tok = '', cls = '';
      if (spec.block && code.startsWith(spec.block[0], i)) {
        // Rust's block comments nest.
        let depth = 0, j = i;
        while (j < n) {
          if (code.startsWith(spec.block[0], j)) { depth++; j += 2; } else if (code.startsWith(spec.block[1], j)) {
            depth--; j += 2;
            if (!depth || !spec.rust) break;
          } else j++;
        }
        tok = code.slice(i, j); cls = 'com';
      } else if (spec.line && spec.line.some((m) => code.startsWith(m, i))) {
        tok = code.slice(i, lineEnd(i)); cls = 'com';
      } else if (spec.rust && ch === '#' && (code[i + 1] === '[' || (code[i + 1] === '!' && code[i + 2] === '['))) {
        let depth = 0, j = i;
        for (; j < n && code[j] !== '\n'; j++) {
          if (code[j] === '[') depth++;
          else if (code[j] === ']' && !--depth) { j++; break; }
        }
        tok = code.slice(i, j); cls = 'at';
      } else if (spec.pre && ch === '#' && !lineSoFar(i).trim()) {
        tok = code.slice(i, lineEnd(i)); cls = 'at';
      } else if (spec.deco && ch === '@' && (tok = match(DECORATOR, i)).length > 1) {
        cls = 'at';
      } else if (spec.vars && ch === '$' && (tok = match(SHELL_VAR, i))) {
        cls = 'at';
      } else if (spec.sections && ch === '[' && !lineSoFar(i).trim()) {
        const close = code.indexOf(']', i), end = lineEnd(i);
        tok = code.slice(i, close >= 0 && close < end ? (code[close + 1] === ']' ? close + 2 : close + 1) : end); cls = 'ty';
      } else if (spec.keys && /[A-Za-z0-9_.-]/.test(ch) && /^[ \t]*(?:-[ \t]+)?$/.test(lineSoFar(i)) && (tok = match(spec.keys, i))) {
        cls = 'at';
      } else if (spec.rust && (ch === 'r' || ch === 'b') && (tok = match(RUST_RAW, i) || (ch === 'b' && code[i + 1] === '"'
        ? code.slice(i, stringEnd(i + 1, '"', true)) : ''))) {
        cls = 'str';
      } else if (spec.rust && (ch === '\'' || (ch === 'b' && code[i + 1] === '\'')) && (tok = match(RUST_CHAR, i))) {
        cls = 'str';
      } else if (spec.rust && ch === '\'' && (tok = match(LIFETIME, i))) {
        cls = 'at';
      } else if (spec.prefix && (tok = match(spec.prefix, i))) {
        const q = code[i + tok.length], triple = code.startsWith(q.repeat(3), i + tok.length);
        tok = code.slice(i, stringEnd(i + tok.length, triple ? q.repeat(3) : q, triple)); cls = 'str';
      } else if (spec.quotes && spec.quotes.includes(ch)) {
        const triple = spec.triple && code.startsWith(ch.repeat(3), i);
        tok = code.slice(i, stringEnd(i, triple ? ch.repeat(3) : ch, triple || ch === '`' || spec.rust));
        cls = spec.jsonKeys && /^[ \t]*:/.test(code.slice(i + tok.length, i + tok.length + 8)) ? 'at' : 'str';
      } else if (ch >= '0' && ch <= '9') {
        tok = match(NUMBER, i); cls = 'num';
      } else if ((tok = match(IDENT, i))) {
        const key = spec.ci ? tok.toLowerCase() : tok;
        const after = code.slice(i + tok.length, i + tok.length + 40);
        if (spec.kw && spec.kw.has(key)) cls = 'kw';
        else if (spec.lit && spec.lit.has(key)) cls = 'num';
        else if (spec.ty && spec.ty.has(key)) cls = 'ty';
        else if (spec.rust && after[0] === '!' && after[1] !== '=') { tok += '!'; cls = 'fn'; }
        else if (spec.caps && /^[A-Z]/.test(tok)) cls = CONSTANT.test(tok) ? 'num' : 'ty';
        else if (/^[ \t]*\(/.test(after)) cls = 'fn';
      } else {
        tok = ch;
      }
      push(cls, tok);
      i += tok.length;
    }
    return out;
  }

  // The address of an item's place in a web source (fetch.py): the source's page, or the site's
  // page its url= anchor names, at its heading (a text fragment) when it has one. Null for other
  // sources and for addresses that aren't http(s).
  function webLink(sources, src) {
    const s = (sources || []).find((x) => x.id === ((src && src.s) || 's1'));
    if (!s || !/^https?:\/\//i.test(s.name || '')) return null;  // maps built before 'web' had no type
    let url;
    try { url = new URL((src && src.url) || '', s.name); } catch (e) { return null; }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    if (src && src.heading) url.hash = ':~:text=' + encodeURIComponent(src.heading).replace(/-/g, '%2D');
    return url.href;
  }

  // The layout a map's view asks for, as layout()'s options, and where its drag offsets are
  // kept: view.positions for Two sides, view[layout].positions for the others.
  const layoutName = (view) => (view && LAYOUTS.includes(view.layout) ? view.layout : 'sides');
  function layoutOptions(view) {
    const mode = layoutName(view);
    return mode === 'around' ? { mode, angles: ((view && view.around) || {}).angles } : { mode };
  }
  function offsetsOf(view) {
    const mode = layoutName(view);
    if (!view) return {};
    return (mode === 'sides' ? view.positions : view[mode] && view[mode].positions) || {};
  }

  // Semantic zoom: where the root's and the branches' names go on the overlay, at screen size.
  // Worked out from the layout's places and the zoom only, never from where the names were last
  // time: the same map at the same zoom always gets the same names in the same places, panning
  // only slides them, and nothing can switch on and off from one frame to the next.
  // 1. The root's name goes on its centre. Each branch's name goes centred on the branch, else on
  //    the free spot nearest to it that is still on or next to the branch's block (the branch and
  //    what it shows), so a name slides along its own branch, not onto another's. All branch names
  //    take the largest size step at which the most of them find a spot (smaller, then shorter,
  //    with "…").
  // 2. A name left out may push aside the one or two names in its way, if they find another spot.
  // 3. A name still left out takes the nearest free spot within reach of its branch, at any size:
  //    where the branches crowd (a folded map far out), a name a little away beats no name.
  // 4. Each name, in turn, grows back to the largest size that still finds a spot by its branch.
  // A name is left out only when nothing within reach is free for it, even at the smallest size.
  // names: [{ id, root, ax, ay, block: [x0, y0, x1, y1], sizes: [[w, h], …] }]: the anchor (the
  // name's middle when centred) and the block in map units, one size per step in screen pixels.
  // Returns a Map of id -> { size, dx, dy }: the step used and the name's top-left corner from its
  // anchor in screen pixels; or null for a name left out.
  const NAME_GAP = 3;     // screen pixels kept between two names
  const NAME_NEAR = 16;   // how far (screen pixels) outside its branch's block a name may sit
  const NAME_REACH = 240; // how far (screen pixels) a name may ever be from its branch
  const NAME_PUSH = 24;   // a name left out tries this many of its nearest spots, pushing others aside
  const NAME_STEP_COST = 24; // a size step smaller is worth this much nearer (screen pixels), in step 3
  function farNames(names, z) {
    const roots = names.filter((n) => n.root), rest = names.filter((n) => !n.root);
    const rect = (n, size, x, y) => ({ n, size, x, y, w: n.sizes[size][0], h: n.sizes[size][1] });
    const meets = (r, q) => q.x < r.x + r.w + NAME_GAP && r.x < q.x + q.w + NAME_GAP && q.y < r.y + r.h + NAME_GAP && r.y < q.y + q.h + NAME_GAP;
    const spots = (placed, n, size, near) => {
      const [w, h] = n.sizes[size];
      return nameSpots(n, w, h, z, near).filter(([x, y]) => !placed.some((r) => meets(r, { x, y, w, h })));
    };
    const find = (placed, n, size) => {
      const spot = nameSpots(n, n.sizes[size][0], n.sizes[size][1], z, NAME_NEAR)
        .find(([x, y]) => !placed.some((r) => meets(r, rect(n, size, x, y))));
      return spot ? rect(n, size, spot[0], spot[1]) : null;
    };
    const left = (placed) => rest.filter((n) => !placed.some((r) => r.n === n));

    let placed = null;
    const steps = Math.max(1, ...rest.map((n) => n.sizes.length));
    for (let s = 0; s < steps; s++) {
      const p = roots.map((n) => rect(n, 0, n.ax * z - n.sizes[0][0] / 2, n.ay * z - n.sizes[0][1] / 2));
      rest.forEach((n) => {
        const r = find(p, n, Math.min(s, n.sizes.length - 1));
        if (r) p.push(r);
      });
      if (!placed || p.length > placed.length) placed = p; // a tie keeps the larger size
      if (placed.length === names.length) break;
    }

    left(placed).forEach((n) => {
      for (let s = 0; s < n.sizes.length; s++) {
        const [w, h] = n.sizes[s];
        const done = nameSpots(n, w, h, z, NAME_NEAR).slice(0, NAME_PUSH).some(([x, y]) => {
          const mine = rect(n, s, x, y);
          const inWay = placed.filter((r) => meets(r, mine));
          if (!inWay.length || inWay.length > 2 || inWay.some((r) => r.n.root)) return false;
          const next = placed.filter((r) => !inWay.includes(r)).concat([mine]);
          for (const r of inWay) {
            let moved = null;
            for (let t = r.size; t < r.n.sizes.length && !moved; t++) moved = find(next, r.n, t);
            if (!moved) return false;
            next.push(moved);
          }
          placed = next;
          return true;
        });
        if (done) break;
      }
    });

    left(placed).forEach((n) => {
      let best = null, cost = Infinity;
      n.sizes.forEach((size, s) => {
        const spot = spots(placed, n, s, NAME_REACH)[0];
        const c = spot ? Math.sqrt(spot[2]) + s * NAME_STEP_COST : Infinity;
        if (c < cost) { cost = c; best = rect(n, s, spot[0], spot[1]); }
      });
      if (best) placed.push(best);
    });

    rest.forEach((n) => {
      const at = placed.findIndex((r) => r.n === n);
      if (at < 0) return;
      const others = placed.filter((r) => r.n !== n);
      for (let s = 0; s < placed[at].size; s++) {
        const r = find(others, n, s);
        if (r) { placed[at] = r; break; }
      }
    });
    const out = new Map(names.map((n) => [n.id, null]));
    placed.forEach((r) => out.set(r.n.id, { size: r.size, dx: r.x - r.n.ax * z, dy: r.y - r.n.ay * z }));
    return out;
  }

  // The top-left corners a w×h name may take, nearest to its anchor first: wherever the name still
  // touches its branch's block or comes within `near` of it, never further than NAME_REACH from
  // the anchor. Its middle moves on a grid, plus the places furthest out on each side.
  function nameSpots(n, w, h, z, near) {
    const ax = n.ax * z, ay = n.ay * z;
    const b = n.block || [n.ax, n.ay, n.ax, n.ay];
    const offsets = (from, to, step) => {
      from = Math.max(Math.min(from, 0), -NAME_REACH);
      to = Math.min(Math.max(to, 0), NAME_REACH);
      const list = [from, to];
      for (let k = Math.ceil(from / step); k * step <= to; k++) list.push(k * step);
      return [...new Set(list)];
    };
    const xs = offsets(b[0] * z - w / 2 - near - ax, b[2] * z + w / 2 + near - ax, Math.max(4, Math.round(w / 6)));
    const ys = offsets(b[1] * z - h / 2 - near - ay, b[3] * z + h / 2 + near - ay, Math.max(4, Math.round((h + NAME_GAP) / 3)));
    const list = [];
    ys.forEach((dy) => xs.forEach((dx) => {
      const d = dx * dx + dy * dy;
      if (d <= NAME_REACH * NAME_REACH) list.push([ax + dx - w / 2, ay + dy - h / 2, d, dy, dx]);
    }));
    // Equal distances: up before down, then left before right.
    return list.sort((p, q) => p[2] - q[2] || p[3] - q[3] || p[4] - q[4]);
  }

  return { buildTree, layout, visible, showsKids, hay, growOf, angleOf, layoutName, layoutOptions, offsetsOf, splitMath, hasMath, paras, highlight, CODE_CLASSES, webLink, farNames, LAYOUTS, INDENT };
})();

if (typeof module === 'object' && module.exports) module.exports = Core;
