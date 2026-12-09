/* doc-to-map library page: the maps in a folder, one search across them, and the ideas they share.
   library.py writes the data; this script only shows it. */
(() => {
  'use strict';
  const LIB = JSON.parse(document.getElementById('dtm-library').textContent);
  const T = I18N.strings(LIB.lang);
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };

  // The theme: the same choice as the maps, kept by this browser.
  const THEMES = ['auto', 'light', 'dark', 'contrast', 'blueprint'];
  const THEME_KEY = 'doc-to-map:theme';
  const query = (q) => (window.matchMedia ? window.matchMedia(q) : null);
  let themeChoice = 'auto';
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (THEMES.includes(saved)) themeChoice = saved;
  } catch (e) { /* no storage: Auto */ }
  function applyTheme() {
    const on = (q) => { const m = query(q); return !!(m && m.matches); };
    const theme = themeChoice !== 'auto' ? themeChoice
      : on('(prefers-contrast: more)') ? 'contrast' : on('(prefers-color-scheme: dark)') ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', theme);
  }
  applyTheme();
  ['(prefers-contrast: more)', '(prefers-color-scheme: dark)'].forEach((q) => {
    const m = query(q);
    if (m && m.addEventListener) m.addEventListener('change', () => { if (themeChoice === 'auto') applyTheme(); });
  });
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

  document.querySelectorAll('[data-t]').forEach((e) => { e.textContent = T[e.dataset.t]; });
  [['data-t-title', 'title'], ['data-t-aria', 'aria-label'], ['data-t-placeholder', 'placeholder']].forEach(([attr, to]) => {
    document.querySelectorAll('[' + attr + ']').forEach((e) => e.setAttribute(to, T[e.getAttribute(attr)]));
  });

  const maps = LIB.maps || [];
  const items = maps.reduce((sum, m) => sum + m.items, 0);
  $('heading').textContent = LIB.title;
  $('eyebrow').textContent = T.libCount(maps.length, items) + ' · ' + T.libBuilt(LIB.built);
  document.title = LIB.title;

  // A link to a map, at one of its items when an id is given.
  const link = (m, id, text) => {
    const a = el('a', '', text);
    a.href = m.href + (id ? '#' + encodeURIComponent(id) : '');
    return a;
  };

  // ---------------------------------------------------------------- the cards

  const cards = $('cards');
  if (!maps.length) cards.append(el('p', 'note', T.libEmpty));
  maps.forEach((m) => {
    const card = el('article', 'card');
    const h = el('h3');
    h.append(link(m, null, m.title));
    card.append(h);
    if (m.subtitle) card.append(el('p', 'sub', m.subtitle));
    const dl = el('dl');
    const row = (k, v) => { if (v) dl.append(el('dt', '', k), el('dd', '', v)); };
    row(T.blockSource, m.sources.length ? m.sources.join(', ') : T.claude);
    row(T.blockBuilt, m.built);
    row(T.libSize, T.libItems(m.items, m.branches));
    if (m.preset) row(T.preset, m.preset);
    card.append(dl);
    const bar = (label, part, whole) => {
      const wrap = el('div', 'meter');
      const track = el('span', 'track');
      const fill = el('span', 'fill');
      fill.style.width = (whole ? Math.round((100 * part) / whole) : 0) + '%';
      track.append(fill);
      wrap.append(el('span', '', label), track);
      card.append(wrap);
    };
    if (m.tasks.total) bar(T.libTasks(m.tasks.done, m.tasks.total), m.tasks.done, m.tasks.total);
    if (m.study.studied) bar(T.libStudy(m.study.known, m.study.cards), m.study.known, m.study.cards);
    if (m.asks) card.append(el('p', 'asks', T.libAsks(m.asks)));
    cards.append(card);
  });

  // ---------------------------------------------------------------- shared ideas

  const ideas = $('ideas');
  if (!(LIB.shared || []).length) {
    $('sharedPart').querySelector('.note').textContent = maps.length > 1 ? T.libNoShared : T.libOneMap;
  }
  (LIB.shared || []).forEach((idea) => {
    const li = el('li');
    li.append(el('strong', '', idea.name));
    const where = el('ul');
    idea.at.forEach(([mi, id, path]) => {
      const m = maps[mi];
      const w = el('li');
      w.append(link(m, id, m.title), el('small', '', path ? ' · ' + path : ''));
      where.append(w);
    });
    li.append(where);
    ideas.append(li);
  });

  // ---------------------------------------------------------------- search

  const MAX = 60;
  const results = $('results');
  const fold = (s) => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const hay = maps.map((m) => m.nodes.map((n) => fold(n[1] + ' ' + n[2] + ' ' + (n[3] || ''))));
  function search(q) {
    const words = fold(q).split(/\s+/).filter(Boolean);
    results.replaceChildren();
    if (!words.length) { results.hidden = true; return; }
    const found = [];
    maps.forEach((m, mi) => m.nodes.forEach((n, ni) => {
      if (words.every((w) => hay[mi][ni].includes(w))) found.push([m, n]);
    }));
    results.hidden = false;
    results.append(el('h2', '', found.length ? T.libFound(found.length) : T.libNothing));
    const ul = el('ul');
    found.slice(0, MAX).forEach(([m, n]) => {
      const li = el('li');
      li.append(link(m, n[0], n[1]), el('small', '', ' · ' + m.title + (n[2] ? ' › ' + n[2] : '')));
      if (n[3]) li.append(el('p', '', n[3]));
      ul.append(li);
    });
    results.append(ul);
    if (found.length > MAX) results.append(el('p', 'note', T.libMore(found.length - MAX)));
  }
  const box = $('search');
  box.addEventListener('input', () => search(box.value));
  box.addEventListener('keydown', (e) => { if (e.key === 'Escape') { box.value = ''; search(''); } });
})();
