// Tests for the steps of the quiz in the panel (page/quiz.js). Run from the repo root: node --test "tests/*.test.js"
const test = require('node:test');
const assert = require('node:assert');
const Quiz = require('../plugins/doc-to-map/skills/doc-to-map/page/quiz.js');
const I18N = require('../plugins/doc-to-map/skills/doc-to-map/page/i18n.js');

const REPLY = { quiz: 'z1', total: 3, items: 6, covered: 0, level: 'medium', question: { node: 'n1', question: 'Question 1?', kind: 'new' } };
const nextReply = (k, more) => ({ total: 3, question: Object.assign({ node: 'n' + k, question: 'Question ' + k + '?', kind: 'new' }, more) });
const verdict = (result, more) => Object.assign({ result, hint: '', verdict: 'V.', right: 'R.', fix: '', answer: 'A.', remember: 'M ' + result + '.',
  total: 3, covered: 1, items: 6, again: false, learned: false, saved: true }, more);
const started = () => Quiz.start('a', 'Light', 6, 'medium');
const begun = () => Quiz.reply(started(), REPLY);
const answered = (q, text, r) => Quiz.reply(Quiz.send(Quiz.type(q, text)), r);
// Through a verdict to the next question.
const on = (q, r, k, more) => Quiz.reply(Quiz.next(answered(q, 'x', r)), nextReply(k, more));

test('how many questions each level asks', () => {
  assert.deepStrictEqual(Quiz.counts(22), { low: 5, medium: 11, high: 20 });
  assert.deepStrictEqual(Quiz.counts(1), { low: 3, medium: 3, high: 3 });
  assert.deepStrictEqual(Quiz.counts(1000), { low: 10, medium: 20, high: 40 });
  assert.deepStrictEqual([1, 4, 5, 22].map(Quiz.differ), [false, false, true, true]);
  assert.deepStrictEqual([Quiz.covers(22, 'high'), Quiz.covers(45, 'high'), Quiz.covers(200, 'high'), Quiz.covers(200, 'low')],
    ['high', 'high', 'highMost', 'low']);
});

test('choosing the level', () => {
  let q = Quiz.open('a', 'Light', 22);
  assert.deepStrictEqual([q.step, q.level, q.count], ['choose', 'medium', 11]);
  assert.strictEqual(Quiz.request(q), null, 'nothing goes to Claude yet');
  q = Quiz.pick(q, 'high');
  assert.deepStrictEqual([q.step, q.level, q.count], ['choose', 'high', 20]);
  assert.strictEqual(Quiz.pick(q, 'other'), q);
  q = Quiz.begin(q);
  assert.deepStrictEqual(Quiz.request(q), { path: '/quiz', body: { node: 'a', level: 'high', count: 20 } });
  assert.strictEqual(Quiz.begin(q), q, 'started once');
  assert.strictEqual(Quiz.pick(q, 'low'), q, 'too late');
  q = Quiz.open('a', 'Light', 4);
  assert.deepStrictEqual([q.step, q.level, q.count], ['asking', 'medium', 3], 'a small branch starts at once');
});

test('a quiz from the first question to the end', () => {
  let q = started();
  assert.strictEqual(q.step, 'asking');
  assert.deepStrictEqual(Quiz.request(q), { path: '/quiz', body: { node: 'a', level: 'medium', count: 3 } });
  q = Quiz.reply(q, REPLY);
  assert.strictEqual(q.step, 'answer');
  assert.strictEqual(Quiz.question(q), 'Question 1?');
  assert.strictEqual(Quiz.request(q), null, 'nothing to send while the user answers');
  q = Quiz.send(Quiz.type(q, ' right '));
  assert.strictEqual(q.step, 'judging');
  assert.deepStrictEqual(Quiz.request(q), { path: '/answer', body: { quiz: 'z1', at: 0, answer: 'right' } });
  q = Quiz.reply(q, verdict('knew'));
  assert.strictEqual(q.step, 'verdict');
  assert.strictEqual(Quiz.result(q).result, 'knew');
  q = Quiz.next(q);
  assert.deepStrictEqual([q.step, q.wait, q.at, q.typed, Quiz.question(q)], ['asking', 'next', 1, '', '']);
  assert.deepStrictEqual(Quiz.request(q), { path: '/next', body: { quiz: 'z1', at: 1 } });
  q = Quiz.reply(q, nextReply(2, { kind: 'missed' }));
  assert.deepStrictEqual([q.step, q.quiz, Quiz.question(q), Quiz.kind(q)], ['answer', 'z1', 'Question 2?', 'missed']);
  q = on(q, verdict('review', { covered: 2 }), 3);
  assert.strictEqual(Quiz.last(q), true);
  q = Quiz.skip(Quiz.type(q, 'some words'));
  assert.deepStrictEqual(Quiz.request(q), { path: '/answer', body: { quiz: 'z1', at: 2, skip: true } });
  q = Quiz.next(Quiz.reply(q, verdict('skipped', { verdict: '', right: '', covered: 3 })));
  assert.deepStrictEqual([q.step, q.covered, q.items, Quiz.early(q)], ['done', 3, 6, false]);
  assert.deepStrictEqual(Quiz.summary(q).map((x) => x.result), ['knew', 'review', 'skipped']);
  assert.deepStrictEqual(Quiz.tally(q), [['knew', 1], ['review', 1], ['skipped', 1]]);
  assert.deepStrictEqual(Quiz.toRemember(q), ['M knew.', 'M review.', 'M skipped.']);
});

test('a hint keeps the question and the first answer', () => {
  let q = answered(begun(), 'half', { result: 'hint', hint: 'Think of water.' });
  assert.deepStrictEqual([q.step, q.at, q.typed, q.hint], ['answer', 0, 'half', 'Think of water.']);
  q = answered(q, 'half, and right', verdict('knew'));
  assert.strictEqual(q.step, 'verdict');
  assert.strictEqual(Quiz.next(q).hint, '', 'the next question starts without it');
});

test('a follow-up makes the quiz longer, and its question learned when it goes right', () => {
  const upTo = (learned) => {
    const four = (k, more) => Object.assign(nextReply(k, more), { total: 4 });
    let q = answered(begun(), 'x', verdict('partly', { again: true, total: 4 }));
    assert.deepStrictEqual([Quiz.result(q).again, q.total], [true, 4]);
    q = Quiz.reply(Quiz.next(q), four(2));
    q = Quiz.reply(Quiz.next(answered(q, 'x', verdict('knew', { total: 4 }))), four(3));
    q = Quiz.reply(Quiz.next(answered(q, 'x', verdict('knew', { total: 4 }))), four(4, { kind: 'again', of: 0 }));
    assert.strictEqual(Quiz.kind(q), 'again');
    return Quiz.next(answered(q, 'x', verdict(learned ? 'knew' : 'review', { learned, total: 4 })));
  };
  let q = upTo(true);
  assert.strictEqual(q.step, 'done');
  assert.deepStrictEqual(Quiz.summary(q).map((x) => x.question + ' ' + x.result), ['Question 1? learned', 'Question 2? knew', 'Question 3? knew']);
  assert.deepStrictEqual(Quiz.tally(q), [['knew', 2], ['learned', 1]]);
  assert.strictEqual(Quiz.toRemember(q).length, 3);
  q = upTo(false);
  assert.deepStrictEqual(Quiz.summary(q).map((x) => x.result), ['partly', 'knew', 'knew'], 'still wrong: as it was');
});

test('End quiz shows the results so far, or closes', () => {
  assert.strictEqual(Quiz.end(Quiz.open('a', 'Light', 22)), null);
  assert.strictEqual(Quiz.end(begun()), null, 'no result yet');
  const q = on(begun(), verdict('knew'), 2);
  [q, Quiz.send(Quiz.type(q, 'x')), Quiz.fail(Quiz.skip(q), 'model')].forEach((x) => {
    const e = Quiz.end(x);
    assert.deepStrictEqual([e.step, e.error, Quiz.early(e), Quiz.summary(e).length], ['done', null, true, 1], x.step);
    assert.strictEqual(Quiz.end(e), null, 'then it closes');
    assert.strictEqual(Quiz.reply(e, verdict('knew')), e, 'a late reply changes nothing');
  });
});

test('when nothing more comes to ask, the quiz ends there', () => {
  const q = Quiz.next(answered(Quiz.reply(Quiz.start('a', 'Light', 7, 'low'), Object.assign({}, REPLY, { items: 7, total: 3 })), 'x',
    verdict('knew', { items: 7, covered: 1, total: 3 })));
  assert.deepStrictEqual(Quiz.request(q), { path: '/next', body: { quiz: 'z1', at: 1 } });
  const end = Quiz.reply(q, { question: null, total: 1 });
  assert.deepStrictEqual([end.step, Quiz.early(end), Quiz.summary(end).length], ['done', false, 1]);
});

test('Go deeper goes on with the next level, on what is left', () => {
  const done = (items, level, covered) => {
    const q = Quiz.reply(Quiz.start('a', 'Light', items, level), Object.assign({}, REPLY, { items, total: 1 }));
    return Quiz.next(answered(q, 'x', verdict('knew', { items, covered, total: 1 })));
  };
  const more = (...a) => { const q = Quiz.deeper(done(...a)); return [q.step, q.level, q.count, q.deeper]; };
  assert.deepStrictEqual(more(22, 'low', 5), ['asking', 'medium', 6, true]);
  assert.deepStrictEqual(more(22, 'medium', 11), ['asking', 'high', 9, true]);
  assert.deepStrictEqual(more(22, 'medium', 18), ['asking', 'high', 4, true], 'at most what is left');
  assert.deepStrictEqual(more(200, 'high', 40), ['asking', 'high', 20, true], 'after high, as many as a medium quiz');
  assert.deepStrictEqual(Quiz.request(Quiz.deeper(done(22, 'low', 5))).body, { node: 'a', level: 'medium', count: 6, deeper: true });
  const all = done(22, 'high', 22);
  assert.strictEqual(Quiz.deeperCount(all), 0);
  assert.strictEqual(Quiz.deeper(all), all, 'nothing left');
  assert.deepStrictEqual([Quiz.again(all).step, Quiz.again(all).level, Quiz.again(all).results], ['choose', 'medium', []]);
});

test('a result that couldn’t be saved is remembered to the end', () => {
  let q = answered(begun(), 'x', verdict('knew', { saved: false }));
  assert.strictEqual(q.unsaved, 0);
  q = Quiz.reply(Quiz.next(q), nextReply(2));
  assert.strictEqual(answered(q, 'x', verdict('knew', { saved: false })).unsaved, 0);
  assert.strictEqual(answered(begun(), 'x', verdict('knew')).unsaved, null);
});

test('the saved results', () => {
  const got = { missed: 3, known: 4, all: 9, file: 'C:\\m\\a.quiz.json' };
  assert.deepStrictEqual(Quiz.about(got), got);
  assert.deepStrictEqual(Quiz.about({ missed: 'x', known: -1, file: '/a.quiz.json' }), { missed: 0, known: 0, all: 0, file: '/a.quiz.json' });
  [null, 'x', {}, { missed: 1 }].forEach((r) => assert.strictEqual(Quiz.about(r), null));
  assert.deepStrictEqual(['C:\\m\\a.json', 'C:\\a.json', '/m/a.json', '/a.json', '\\\\s\\m\\a.json'].map(Quiz.folderOf), ['C:\\m', 'C:\\', '/m', '/', '\\\\s\\m']);
});

test('an empty answer isn’t sent, and steps out of turn change nothing', () => {
  const q = begun();
  assert.strictEqual(Quiz.send(q), q);
  const blank = Quiz.type(q, ' \n ');
  assert.strictEqual(Quiz.send(blank), blank);
  assert.strictEqual(Quiz.next(q), q);
  assert.strictEqual(Quiz.retry(q), q);
  assert.strictEqual(Quiz.reply(q, verdict('knew')), q, 'a reply nobody waits for');
  assert.strictEqual(Quiz.fail(q, 'model'), q);
  const judging = Quiz.send(Quiz.type(q, 'right'));
  assert.strictEqual(Quiz.send(judging), judging, 'sent once');
  assert.strictEqual(Quiz.type(judging, 'other'), judging);
});

test('the map’s file and the link that opens Claude Code', () => {
  const file = (pathname, hostname) => Quiz.filePath({ protocol: 'file:', hostname: hostname || '', pathname });
  assert.strictEqual(file('/C:/My%20maps/100%25%20caff%C3%A8.map.html'), 'C:\\My maps\\100% caffè.map.html');
  assert.strictEqual(file('/home/me/a.map.html'), '/home/me/a.map.html');
  assert.strictEqual(file('/maps/a.map.html', 'server'), '\\\\server\\maps\\a.map.html');
  assert.strictEqual(file('/home/me/a%22%20b.map.html'), null, 'a quote would end the path in the request');
  assert.strictEqual(file('/home/me/a%0Ab.map.html'), null);
  assert.strictEqual(file('/home/me/%E0.map.html'), null, 'not UTF-8');
  assert.strictEqual(Quiz.filePath({ protocol: 'https:', hostname: 'x.org', pathname: '/a.map.html' }), null);

  const link = (path) => { const u = new URL(Quiz.claudeLink(path, 'n1', 'high')); return [u.protocol, u.host, u.searchParams.get('cwd'), u.searchParams.get('q')]; };
  const asks = (path) => 'Quiz me with the doc-to-map skill: quiz "' + path + '" #n1 high';
  const win = 'C:\\R&D maps\\100% #1.map.html';
  assert.deepStrictEqual(link(win), ['claude-cli:', 'open', 'C:\\R&D maps', asks(win)]);
  assert.strictEqual(link('C:\\a.map.html')[2], 'C:\\');
  assert.strictEqual(link('/home/me/a.map.html')[2], '/home/me');
  assert.strictEqual(link('/a.map.html')[2], '/');
  assert.strictEqual(link('\\\\server\\maps\\a.map.html')[2], null, 'Claude Code refuses a network folder');
});

test('the port and the key that keep the quiz in the same tab', () => {
  const bytes = (n) => new Uint8Array(Quiz.TAB_BYTES).fill(n);
  assert.strictEqual(Quiz.newTab(bytes(0)), '20000-' + 'a'.repeat(26));
  for (let n = 0; n < 256; n++) {
    const tab = Quiz.newTab(bytes(n)), [port, key] = tab.split('-');
    assert.ok(port >= 20000 && port < 32000 && /^[a-z2-9]{26}$/.test(key), tab); // tab_of in quiz.py takes these
    assert.strictEqual(Quiz.tabApi(tab), 'http://127.0.0.1:' + port + '/' + key + '/api');
  }
  [null, '', '20000', '20000-abc', 'evil.example/20000-' + 'a'.repeat(26), '20000-' + 'a'.repeat(26) + '/x'].forEach((t) =>
    assert.strictEqual(Quiz.tabApi(t), '', String(t)));
  const link = new URL(Quiz.claudeLink('/m/a.map.html', 'n1', 'low', '20000-abc'));
  assert.strictEqual(link.searchParams.get('q'), 'Quiz me with the doc-to-map skill: quiz "/m/a.map.html" #n1 low tab=20000-abc');
});

test('after an error the same request goes again', () => {
  let q = Quiz.fail(started(), 'login');
  assert.deepStrictEqual([q.step, q.error], ['error', 'login']);
  assert.deepStrictEqual(Quiz.request(Quiz.retry(q)), Quiz.request(started()));
  const sent = Quiz.send(Quiz.type(begun(), 'half'));
  q = Quiz.fail(sent, 'timeout');
  assert.strictEqual(q.typed, 'half');
  assert.deepStrictEqual(Quiz.request(Quiz.retry(q)), Quiz.request(sent));
  q = Quiz.fail(Quiz.skip(begun()), 'model');
  assert.strictEqual(Quiz.request(Quiz.retry(q)).body.skip, true);
  const waits = Quiz.next(answered(begun(), 'x', verdict('knew')));
  assert.deepStrictEqual(Quiz.request(Quiz.retry(Quiz.fail(waits, 'timeout'))), Quiz.request(waits), 'the next question');
  const more = Quiz.deeper(Quiz.end(waits));
  assert.deepStrictEqual(Quiz.request(Quiz.retry(Quiz.fail(more, 'model'))), Quiz.request(more), 'the same deeper quiz');
  q = Quiz.retry(Quiz.fail(sent, 'gone'));
  assert.deepStrictEqual([q.step, q.quiz], ['asking', null], 'a quiz that is gone starts over');
  assert.strictEqual(Quiz.fail(sent, 'other').error, 'model', 'a code the page doesn’t know');
});

test('a reply that isn’t what was agreed is an error, not a broken panel', () => {
  [null, {}, { quiz: 'z' }, { quiz: 'z', total: 3 }, { quiz: 'z', total: 3, question: { node: 'a' } },
    { quiz: 'z', question: REPLY.question }, { total: 3, question: REPLY.question }]
    .forEach((r) => assert.strictEqual(Quiz.reply(started(), r).step, 'error', JSON.stringify(r)));
  [null, {}, { result: 'great' }, { result: 'hint', hint: ' ' }]
    .forEach((r) => assert.strictEqual(answered(begun(), 'x', r).step, 'error', JSON.stringify(r)));
  const waits = Quiz.next(answered(begun(), 'x', verdict('knew')));
  [null, {}, { total: 3 }, { total: 1, question: REPLY.question }].forEach((r) => assert.strictEqual(Quiz.reply(waits, r).step, 'error', JSON.stringify(r)));
  assert.strictEqual(Quiz.kind(Quiz.reply(waits, nextReply(2, { kind: 'odd' }))), 'new');
  const got = Quiz.result(answered(begun(), 'x', { result: 'knew', fix: 3 }));
  assert.deepStrictEqual(got, { result: 'knew', again: false, learned: false, verdict: '', right: '', fix: '', answer: '', remember: '' });
});

test('code blocks in Claude’s text come apart from the words', () => {
  assert.deepStrictEqual(Quiz.parts('What’s wrong?\n```rust\nlet a = 1;\n  a = 2;\n```\nSay why.'), [
    { text: 'What’s wrong?' }, { code: true, lang: 'rust', text: 'let a = 1;\n  a = 2;' }, { text: 'Say why.' }]);
  assert.deepStrictEqual(Quiz.parts('Use `mut` here.'), [{ text: 'Use `mut` here.' }]);
  assert.deepStrictEqual(Quiz.parts('```\nnever closed'), [{ text: '```\nnever closed' }]);
  assert.deepStrictEqual(Quiz.parts(''), []);
});

test('every level, result, kind and error has its words in each language', () => {
  I18N.languages.forEach((lang) => {
    const T = I18N.strings(lang);
    assert.deepStrictEqual(Object.keys(T.quizMeResults).sort(), Quiz.MARKS.slice().sort(), lang);
    assert.deepStrictEqual(Object.keys(T.quizMeErrors).sort(), Quiz.ERRORS.concat('goneItem', 'noMore', 'offlineHere').sort(), lang);
    assert.deepStrictEqual(Object.keys(T.quizMeLevels), Quiz.LEVELS, lang);
    assert.deepStrictEqual(Object.keys(T.quizMeCovers), Quiz.LEVELS.concat('highMost'), lang);
    assert.deepStrictEqual(Object.keys(T.quizMeCopyCovers), Quiz.LEVELS.concat('highMost'), lang);
    assert.deepStrictEqual(Object.keys(T.quizMeKinds).sort(), Quiz.KINDS.filter((k) => k !== 'new').sort(), lang);
  });
});
