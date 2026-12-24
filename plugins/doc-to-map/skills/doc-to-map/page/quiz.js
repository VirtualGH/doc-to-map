/* doc-to-map quiz: the steps of a quiz on one item. Claude asks and judges, through quiz.py; this
   says what happens after each answer and reply. Pure functions, no DOM: each takes the quiz and
   gives a new one, or the same one when nothing changes. Tested with node --test. */
const Quiz = (() => {
  'use strict';
  const RESULTS = ['knew', 'partly', 'review', 'skipped'];
  // What the end screen can say of a question: learned is a missed one whose follow-up went right.
  const MARKS = ['knew', 'learned', 'partly', 'review', 'skipped'];
  const ERRORS = ['noClaude', 'login', 'timeout', 'model', 'gone', 'empty', 'bad', 'folder', 'offline'];
  const KINDS = ['new', 'missed', 'known', 'again'];
  const PARTS = ['verdict', 'right', 'fix', 'answer', 'remember'];
  const ANSWER_MAX = 2000; // the longest answer quiz.py takes

  const set = (q, more) => Object.assign({}, q, more);
  const str = (v) => (typeof v === 'string' ? v.trim() : '');
  const int = (v, or) => (Number.isInteger(v) && v >= 0 ? v : or);

  // ---------------------------------------------------------------- how many questions

  const LEVELS = ['low', 'medium', 'high'];
  const SHARE = { low: 0.23, medium: 0.5, high: 0.9 }; // questions for each item of the branch
  const MOST = { low: 10, medium: 20, high: 40 };
  const LEAST = 3;

  // The questions of each level, for a branch of so many items (the picked one and all below it).
  function counts(items) {
    const out = {};
    LEVELS.forEach((l) => { out[l] = Math.min(MOST[l], Math.max(LEAST, Math.round(items * SHARE[l]))); });
    return out;
  }
  // Whether the level is worth asking for: on a small branch all three are the same quiz.
  function differ(items) {
    const n = counts(items);
    return n.high - n.low >= 2;
  }
  // What a level covers, as a key of the page's texts: high on a big branch isn't almost every item.
  const covers = (items, level) => (level === 'high' && items * SHARE.high > MOST.high + 1 ? 'highMost' : level);

  // ---------------------------------------------------------------- the steps

  // The quiz isn't kept in the map: { step, node, label, items, level, count, deeper, quiz, questions,
  // total, covered, at, typed, hint, results, unsaved, error, wait }. step: 'choose', 'asking',
  // 'answer', 'judging', 'verdict', 'done' or 'error'. wait: what was last asked of quiz.py: 'quiz',
  // 'next', 'answer' or 'skip'. questions holds the ones that have arrived: they come one at a time,
  // and total says how many there will be. unsaved: the place of the first question whose result
  // couldn't be written, or null.
  const fresh = (step, node, label, items, level) => ({ step, node, label, items, level, count: counts(items)[level],
    deeper: false, quiz: null, questions: [], total: 0, covered: 0, at: 0, typed: '', hint: '', results: [], unsaved: null,
    error: null, wait: null });
  const choose = (node, label, items) => fresh('choose', node, label, items, 'medium');
  const start = (node, label, items, level) => set(fresh('asking', node, label, items, level), { wait: 'quiz' });
  // A new quiz on the item: first its level, when that makes a difference.
  const open = (node, label, items) => (differ(items) ? choose(node, label, items) : start(node, label, items, 'medium'));

  const pick = (q, level) => (q.step === 'choose' && LEVELS.includes(level) ? set(q, { level, count: counts(q.items)[level] }) : q);
  const begin = (q) => (q.step === 'choose' ? start(q.node, q.label, q.items, q.level) : q);
  const again = (q) => open(q.node, q.label, q.items);

  // Go deeper, at the end: how many more questions, on items not asked about yet: what the next level
  // adds, or a medium quiz's worth after high. 0: none are left.
  const nextLevel = (level) => LEVELS[Math.min(LEVELS.indexOf(level) + 1, LEVELS.length - 1)];
  function deeperCount(q) {
    const n = counts(q.items), more = q.level === 'high' ? MOST.medium : n[nextLevel(q.level)] - n[q.level];
    return Math.max(0, Math.min(q.items - q.covered, Math.max(LEAST, more)));
  }
  function deeper(q) {
    const count = deeperCount(q);
    if (q.step !== 'done' || !count) return q;
    return set(start(q.node, q.label, q.items, nextLevel(q.level)), { deeper: true, count });
  }

  const waiting = (q) => q.step === 'asking' || q.step === 'judging';
  const question = (q) => (q.questions[q.at] || { question: '' }).question;
  const kind = (q) => (q.questions[q.at] || { kind: 'new' }).kind;
  // The result of the question on screen, once it has one.
  const result = (q) => q.results[q.at] || null;

  // What to send to quiz.py while waiting: { path, body }.
  function request(q) {
    if (q.step === 'asking' && q.wait === 'next') return { path: '/next', body: { quiz: q.quiz, at: q.at } };
    if (q.step === 'asking') {
      const body = { node: q.node, level: q.level, count: q.count };
      if (q.deeper) body.deeper = true;
      return { path: '/quiz', body };
    }
    if (q.step !== 'judging') return null;
    const body = { quiz: q.quiz, at: q.at };
    if (q.wait === 'skip') body.skip = true; else body.answer = q.typed.trim();
    return { path: '/answer', body };
  }

  const type = (q, text) => (q.step === 'answer' ? set(q, { typed: String(text) }) : q);
  const send = (q) => (q.step === 'answer' && q.typed.trim() ? set(q, { step: 'judging', wait: 'answer' }) : q);
  const skip = (q) => (q.step === 'answer' ? set(q, { step: 'judging', wait: 'skip' }) : q);

  // quiz.py's reply to the request on its way.
  function reply(q, r) {
    if (!waiting(q)) return q;
    r = r && typeof r === 'object' ? r : {};
    if (r.saved === false && q.unsaved === null) q = set(q, { unsaved: q.at });
    return q.step === 'asking' ? asked(q, r) : judged(q, r);
  }
  // The first question of a quiz, or the next one.
  function asked(q, r) {
    const x = r.question && typeof r.question === 'object' ? r.question : {}, first = q.wait === 'quiz';
    const total = int(r.total, first ? 0 : q.total);
    // Claude found nothing more to ask: the quiz is shorter than it was to be, and ends here.
    if (!first && r.question === null && total <= q.at) return set(q, { step: 'done', total });
    if (!str(x.question) || total <= q.at || (first && !str(r.quiz))) return fail(q, 'model');
    const got = { node: str(x.node), question: str(x.question), kind: KINDS.includes(x.kind) ? x.kind : 'new' };
    if (got.kind === 'again') got.of = int(x.of, -1);
    const questions = q.questions.slice();
    questions[q.at] = got;
    return set(q, { step: 'answer', quiz: first ? r.quiz : q.quiz, questions, total, items: int(r.items, q.items),
      covered: int(r.covered, q.covered) });
  }
  // A hint: the question waits for a second try, with the first answer still in the box.
  function judged(q, r) {
    if (r.result === 'hint' && str(r.hint)) return set(q, { step: 'answer', hint: str(r.hint) });
    if (!RESULTS.includes(r.result)) return fail(q, 'model');
    const got = { result: r.result, again: r.again === true, learned: r.learned === true };
    PARTS.forEach((k) => { got[k] = str(r[k]); });
    const results = q.results.slice();
    results[q.at] = got;
    return set(q, { step: 'verdict', results, total: Math.max(int(r.total, q.total), q.at + 1), items: int(r.items, q.items),
      covered: int(r.covered, q.covered) });
  }

  const errorCode = (code) => (ERRORS.includes(code) ? code : 'model');
  const fail = (q, code) => (waiting(q) ? set(q, { step: 'error', error: errorCode(code) }) : q);
  // The same request again. When quiz.py no longer has the quiz, a new one like it instead.
  function retry(q) {
    if (q.step !== 'error') return q;
    if (q.wait === 'quiz' || q.error === 'gone') {
      return set(start(q.node, q.label, q.items, q.level), { count: q.count, deeper: q.deeper });
    }
    return set(q, { step: q.wait === 'next' ? 'asking' : 'judging', error: null });
  }

  const last = (q) => q.at + 1 >= q.total;
  function next(q) {
    if (q.step !== 'verdict') return q;
    if (last(q)) return set(q, { step: 'done' });
    return set(q, { step: 'asking', wait: 'next', at: q.at + 1, typed: '', hint: '' });
  }
  // End quiz: the results so far, or null when there are none to show and the quiz just closes.
  const end = (q) => (q.step !== 'done' && q.results.length ? set(q, { step: 'done', error: null }) : null);

  // ---------------------------------------------------------------- the end screen

  // Whether the quiz was ended before its last question.
  const early = (q) => q.results.length < q.total;
  // Each question answered, with its mark. A follow-up isn't listed: answered right, it makes the
  // question it comes back to a learned one.
  function summary(q) {
    const learned = q.questions.filter((x, i) => x.kind === 'again' && (q.results[i] || {}).learned).map((x) => x.of);
    return q.questions.map((x, i) => ({ x, i })).filter(({ x, i }) => q.results[i] && x.kind !== 'again')
      .map(({ x, i }) => ({ question: x.question, result: learned.includes(i) ? 'learned' : q.results[i].result }));
  }
  // How many questions have each mark: [[mark, number], ...], without the zeros.
  function tally(q) {
    const list = summary(q);
    return MARKS.map((m) => [m, list.filter((x) => x.result === m).length]).filter(([, n]) => n);
  }
  const toRemember = (q) => q.results.filter((r, i) => q.questions[i].kind !== 'again').map((r) => r.remember).filter(Boolean);

  // ---------------------------------------------------------------- the saved results

  // quiz.py's reply to /about, or null when it isn't one.
  function about(r) {
    if (!r || typeof r !== 'object' || !str(r.file)) return null;
    return { missed: int(r.missed, 0), known: int(r.known, 0), all: int(r.all, 0), file: r.file };
  }
  // The folder of a file, from its full path; the top folder keeps its slash (C:\ or /).
  function folderOf(path) {
    const folder = path.replace(/[\\/][^\\/]*$/, '');
    return !folder || /^[A-Za-z]:$/.test(folder) ? folder + path.charAt(folder.length) : folder;
  }

  // Claude's text in parts: { text }, and { code: true, lang, text } for a ``` block.
  function parts(text) {
    const out = [], re = /^[ \t]*```([^\n`]*)\n([\s\S]*?)\n?^[ \t]*```[ \t]*$/gm, s = String(text || '').replace(/\r\n?/g, '\n');
    let from = 0;
    const plain = (t) => { if (t.trim()) out.push({ text: t.trim() }); };
    for (let m = re.exec(s); m; m = re.exec(s)) {
      plain(s.slice(from, m.index));
      const code = m[2].replace(/\n$/, '');
      if (code.trim()) out.push({ code: true, lang: m[1].trim(), text: code });
      from = re.lastIndex;
    }
    plain(s.slice(from));
    return out;
  }

  // ---------------------------------------------------------------- starting it from the map's file

  // A page opened as a file can't run anything: it asks Claude Code to, with a link. Claude Code
  // opens with the request written in it, and the user sends it. That runs quiz.py on the file.
  // The request also has a tab=<port>-<key> made by the page: quiz.py answers there, and only to who
  // has the key, so the quiz goes on in this same tab.

  const VERSION = 1; // of the requests to quiz.py: with another one it opens its own page in a new tab
  const LETTERS = 'abcdefghijkmnpqrstuvwxyz23456789'; // 32, none that looks like another
  const TAB_BYTES = 28;
  // A new port and key, from random bytes: two for the port, one for each letter of the key.
  const newTab = (bytes) => (20000 + (bytes[0] * 256 + bytes[1]) % 12000) + '-' +
    Array.from(bytes.slice(2, TAB_BYTES), (b) => LETTERS[b % LETTERS.length]).join('');
  // Where quiz.py answers for it, or '' when the text isn't one.
  function tabApi(tab) {
    const m = /^([23]\d{4})-([a-z2-9]{26})$/.exec(tab || '');
    return m ? 'http://127.0.0.1:' + m[1] + '/' + m[2] + '/api' : '';
  }

  // The path of the map's file from the page's address, or null when it isn't a file here.
  function filePath(loc) {
    if (loc.protocol !== 'file:') return null;
    let p = '';
    try { p = decodeURIComponent(loc.pathname); } catch (e) { return null; }
    if (/^\/[A-Za-z]:\//.test(p)) p = p.slice(1).replace(/\//g, '\\');
    else if (loc.hostname) p = ('//' + loc.hostname + p).replace(/\//g, '\\');
    return !p || /["\u0000-\u001f\u007f]/.test(p) ? null : p; // it goes between quotes in the request
  }

  const claudeRequest = (path, node, level, tab) => 'Quiz me with the doc-to-map skill: quiz "' + path + '" #' + node + ' ' + level +
    (tab ? ' tab=' + tab : '');

  // The link that opens Claude Code in the map's folder (a network folder can't be one).
  function claudeLink(path, node, level, tab) {
    const cwd = path.startsWith('\\\\') ? '' : 'cwd=' + encodeURIComponent(folderOf(path)) + '&';
    return 'claude-cli://open?' + cwd + 'q=' + encodeURIComponent(claudeRequest(path, node, level, tab));
  }

  return { counts, differ, covers, choose, start, open, pick, begin, again, deeperCount, deeper, waiting, question, kind, result,
    request, type, send, skip, reply, errorCode, fail, retry, last, next, end, early, summary, tally, toRemember, about, folderOf,
    parts, newTab, tabApi, filePath, claudeRequest, claudeLink, VERSION, TAB_BYTES, LEVELS, RESULTS, MARKS, ERRORS, KINDS, ANSWER_MAX };
})();

if (typeof module === 'object' && module.exports) module.exports = Quiz;
