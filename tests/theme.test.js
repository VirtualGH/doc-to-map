// Contrast and colour checks for every theme in style.css. Run from the repo root: node --test "tests/*.test.js"
// Readability spec: node text at least 7:1 on its fill; other text at least 4.5:1; lines, borders
// and focus rings at least 3:1; branch colours that stay apart with colour blindness.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const C = require('./colour.js');

const CSS = fs.readFileSync(path.join(__dirname, '..', 'plugins', 'doc-to-map', 'skills', 'doc-to-map', 'page', 'style.css'), 'utf8');
const BLOCKS = C.themeBlocks(CSS);
const THEMES = {
  light: ':root, :root[data-theme="light"]',
  dark: ':root[data-theme="dark"]',
  contrast: ':root[data-theme="contrast"]',
  blueprint: ':root[data-theme="blueprint"]'
};
const BRANCHES = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => '--b' + i);
const TONES = ['--done', '--todo', '--open', '--parked', '--blocked', '--closed', '--risk'];
const TAGS = ['--tag-added', '--tag-updated', '--tag-moved', '--tag-check'];
const CODE_TOKENS = ['--tk-com', '--tk-str', '--tk-num', '--tk-kw', '--tk-ty', '--tk-fn', '--tk-at'];
const INLINE_CODE = (under) => 'color-mix(in srgb, var(--ink) var(--chip), var(' + under + '))'; // code.ic in style.css
const CVD_MIN = 7;     // CIEDE2000 between any two branch colours, for each kind of colour blindness
const NORMAL_MIN = 15; // and with normal colour vision

// A theme's tokens, with --c set to one branch colour, as on a node.
function tokens(theme, c) {
  return Object.assign({}, BLOCKS[THEMES[theme]], c ? { '--c': 'var(' + c + ')' } : {});
}
const colour = (props, value) => C.resolve(props, value);
const ratio = (props, a, b) => C.contrast(colour(props, a), colour(props, b));

// The colours as the page draws them (style.css).
const BRANCH_TEXT = 'color-mix(in srgb, var(--c) var(--btext), var(--ink))';
const BRANCH_FILL = 'color-mix(in srgb, var(--c) var(--tint), var(--bg))';
const ITEM_BORDER = 'color-mix(in srgb, var(--c) 60%, var(--line))';

test('every theme block is in style.css and has the same tokens as Light', () => {
  const base = Object.keys(BLOCKS[THEMES.light] || {}).sort();
  assert.ok(base.length > 30, 'the Light block has its tokens');
  for (const [name, sel] of Object.entries(THEMES)) {
    assert.ok(BLOCKS[sel], name + ' has a block');
    const keys = Object.keys(BLOCKS[sel]).filter((k) => !k.startsWith('--font'));
    assert.deepStrictEqual(keys.sort(), base.filter((k) => !k.startsWith('--font')), name + ' has every token');
  }
});

for (const theme of Object.keys(THEMES)) {
  test(theme + ': text contrast', () => {
    const p = tokens(theme);
    const fails = [];
    const need = (a, b, min, what) => {
      const r = ratio(p, 'var(' + a + ')', 'var(' + b + ')');
      if (r < min) fails.push(what + ' ' + r.toFixed(2) + ' < ' + min);
    };
    need('--ink', '--bg', 7, 'ink on the board');
    need('--ink', '--surface', 7, 'ink on the panel');
    need('--muted', '--bg', 4.5, 'muted text on the board');
    need('--muted', '--surface', 4.5, 'muted text on the panel');
    need('--link', '--surface', 4.5, 'links in the panel');
    need('--accent', '--bg', 4.5, 'accent text (a selected link label) on the board');
    need('--on-accent', '--accent', 4.5, 'text on a pressed button');
    need('--open', '--bg', 4.5, 'red text (a contradiction label) on the board');
    need('--ink', '--canvas', 7, 'the title on the page background');
    need('--muted', '--canvas', 4.5, 'muted text on the page background');
    need('--accent', '--canvas', 4.5, 'accent text (Unsaved changes) on the page background');
    TAGS.forEach((t) => need('--tag-ink', t, 4.5, 'tag text on ' + t));
    assert.deepStrictEqual(fails, []);
  });

  test(theme + ': code blocks and inline code', () => {
    const p = tokens(theme);
    const fails = [];
    const need = (a, b, min, what) => {
      const r = ratio(p, a, b);
      if (r < min) fails.push(what + ' ' + r.toFixed(2) + ' < ' + min);
    };
    need('var(--code-ink)', 'var(--code-bg)', 7, 'plain code');
    CODE_TOKENS.forEach((t) => need('var(' + t + ')', 'var(--code-bg)', 4.5, t + ' in a code block'));
    need('var(--muted)', 'var(--code-bg)', 4.5, 'the language and Copy on a code block');
    need('var(--ink)', 'var(--code-bg)', 4.5, 'Example on a code block');
    need('var(--accent)', 'var(--code-bg)', 3, 'an example\'s edge and the focus ring in a code block');
    need('var(--ink)', INLINE_CODE('--bg'), 7, 'inline code on the board and in the panel');
    need('var(--ink)', INLINE_CODE('--surface'), 7, 'inline code on a study card');
    BRANCHES.forEach((b) => {
      const pb = tokens(theme, b);
      const r = ratio(pb, BRANCH_TEXT, 'color-mix(in srgb, var(--ink) var(--chip), ' + BRANCH_FILL + ')');
      if (r < 7) fails.push(b + ' inline code in a branch box ' + r.toFixed(2) + ' < 7');
    });
    assert.deepStrictEqual(fails, []);
  });

  test(theme + ': lines, borders and rings', () => {
    const p = tokens(theme);
    const fails = [];
    const need = (a, b, min, what) => {
      const r = ratio(p, a, b);
      if (r < min) fails.push(what + ' ' + r.toFixed(2) + ' < ' + min);
    };
    need('var(--line)', 'var(--bg)', 3, 'borders on the board');
    need('var(--line)', 'var(--surface)', 3, 'borders on the panel');
    need('var(--accent)', 'var(--bg)', 3, 'focus ring on the board');
    need('var(--accent)', 'var(--surface)', 3, 'focus ring on the panel');
    need('var(--line)', 'var(--canvas)', 3, 'borders on the page background');
    need('var(--accent)', 'var(--canvas)', 3, 'focus ring on the page background');
    need('var(--ink)', 'var(--bg)', 3, 'the root border');
    TONES.forEach((t) => {
      need('var(' + t + ')', 'var(--bg)', 3, t + ' on the board');
      need('var(' + t + ')', 'var(--surface)', 3, t + ' on the panel');
    });
    assert.deepStrictEqual(fails, []);
  });

  test(theme + ': branch colours on nodes', () => {
    const fails = [];
    BRANCHES.forEach((b) => {
      const p = tokens(theme, b);
      const need = (a, bg, min, what) => {
        const r = ratio(p, a, bg);
        if (r < min) fails.push(b + ' ' + what + ' ' + r.toFixed(2) + ' < ' + min);
      };
      need(BRANCH_TEXT, BRANCH_FILL, 7, 'branch text on its fill');
      need('var(--c)', 'var(--bg)', 3, 'line and branch border on the board');
      need(BRANCH_TEXT, 'var(--bg)', 4.5, 'fold count on the board');
      need(BRANCH_TEXT, 'var(--surface)', 4.5, 'branch name in the panel');
      need('var(--ink)', 'var(--bg)', 7, 'item text');
      need(ITEM_BORDER, 'var(--bg)', 3, 'item border');
    });
    assert.deepStrictEqual(fails, []);
  });

  test(theme + ': branch colours stay apart with colour blindness', () => {
    const p = tokens(theme);
    const cols = BRANCHES.map((b) => colour(p, 'var(' + b + ')'));
    const fails = [];
    ['normal'].concat(C.CVD).forEach((kind) => {
      const sim = cols.map((c) => C.simulate(c, kind));
      const min = kind === 'normal' ? NORMAL_MIN : CVD_MIN;
      for (let i = 0; i < sim.length; i++) {
        for (let j = i + 1; j < sim.length; j++) {
          const d = C.deltaE(sim[i], sim[j]);
          if (d < min) fails.push(kind + ': ' + BRANCHES[i] + ' and ' + BRANCHES[j] + ' ' + d.toFixed(1) + ' < ' + min);
        }
      }
    });
    assert.deepStrictEqual(fails, []);
  });
}

test('the colour maths matches published values', () => {
  // CIEDE2000 test pairs (Sharma, Wu and Dalal 2005) and a known WCAG ratio
  assert.strictEqual(C.de2000([50, 2.6772, -79.7751], [50, 0, -82.7485]).toFixed(4), '2.0425');
  assert.strictEqual(C.de2000([50, 2.5, 0], [73, 25, -18]).toFixed(4), '27.1492');
  assert.strictEqual(C.contrast(C.parse('#777'), C.parse('#fff')).toFixed(2), '4.48');
});
