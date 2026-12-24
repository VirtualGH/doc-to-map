/* doc-to-map quiz: the steps of a quiz on one item. Claude asks and judges, through quiz.py; this
   says what happens after each answer and reply. Pure functions, no DOM: each takes the quiz and
   gives a new one, or the same one when nothing changes. Tested with node --test. */
const Quiz = (() => {
  'use strict';
  const RESULTS = ['knew', 'partly', 'review', 'skipped'];
  const ERRORS = ['noClaude', 'login', 'timeout', 'model', 'gone', 'empty', 'bad', 'offline'];
  const PARTS = ['verdict', 'right', 'fix', 'answer', 'remember'];
  const ANSWER_MAX = 2000; // the longest answer quiz.py takes

  const set = (q, more) => Object.assign({}, q, more);
  const str = (v) => (typeof v === 'string' ? v.trim() : '');

  // The quiz isn't kept in the map: { step, node, label, quiz, questions, at, typed, hint, results,
  // error, wait }. step: 'how' (the page is a plain file), 'asking', 'answer', 'judging',
  // 'verdict', 'done' or 'error'. wait: what was last asked of quiz.py: 'quiz', 'answer' or 'skip'.
  const fresh = (step, node, label) => ({ step, node, label, quiz: null, questions: [], at: 0, typed: '', hint: '',
    results: [], error: null, wait: null });
  const how = (node, label) => fresh('how', node, label);
  const start = (node, label) => set(fresh('asking', node, label), { wait: 'quiz' });

  const waiting = (q) => q.step === 'asking' || q.step === 'judging';
  const question = (q) => (q.questions[q.at] || { question: '' }).question;
  // The result of the question on screen, once it has one.
  const result = (q) => q.results[q.at] || null;

  // What to send to quiz.py while waiting: { path, body }.
  function request(q) {
    if (q.step === 'asking') return { path: '/quiz', body: { node: q.node } };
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
    return q.step === 'asking' ? asked(q, r) : judged(q, r);
  }
  function asked(q, r) {
    const list = (Array.isArray(r.questions) ? r.questions : []).filter((x) => x && str(x.question))
      .map((x) => ({ node: str(x.node), question: str(x.question) }));
    if (!str(r.quiz) || !list.length) return fail(q, 'model');
    return set(q, { step: 'answer', quiz: r.quiz, questions: list, at: 0, typed: '', hint: '', results: [] });
  }
  // A hint: the question waits for a second try, with the first answer still in the box.
  function judged(q, r) {
    if (r.result === 'hint' && str(r.hint)) return set(q, { step: 'answer', hint: str(r.hint) });
    if (!RESULTS.includes(r.result)) return fail(q, 'model');
    const got = { result: r.result };
    PARTS.forEach((k) => { got[k] = str(r[k]); });
    const results = q.results.slice();
    results[q.at] = got;
    return set(q, { step: 'verdict', results });
  }

  const fail = (q, code) => (waiting(q) ? set(q, { step: 'error', error: ERRORS.includes(code) ? code : 'model' }) : q);
  // The same request again. When quiz.py no longer has the quiz, new questions instead.
  function retry(q) {
    if (q.step !== 'error') return q;
    if (q.wait === 'quiz' || q.error === 'gone') return start(q.node, q.label);
    return set(q, { step: 'judging', error: null });
  }

  function next(q) {
    if (q.step !== 'verdict') return q;
    if (q.at + 1 >= q.questions.length) return set(q, { step: 'done' });
    return set(q, { step: 'answer', at: q.at + 1, typed: '', hint: '' });
  }

  // The end screen: each question with its result, and the sentences to remember.
  const summary = (q) => q.questions.map((x, i) => ({ question: x.question, result: (q.results[i] || {}).result || 'skipped' }));
  const toRemember = (q) => q.results.map((r) => r && r.remember).filter(Boolean);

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

  return { how, start, waiting, question, result, request, type, send, skip, reply, fail, retry, next, summary, toRemember,
    parts, RESULTS, ERRORS, ANSWER_MAX };
})();

if (typeof module === 'object' && module.exports) module.exports = Quiz;
