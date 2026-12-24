// Tests for the steps of the quiz in the panel (page/quiz.js). Run from the repo root: node --test "tests/*.test.js"
const test = require('node:test');
const assert = require('node:assert');
const Quiz = require('../plugins/doc-to-map/skills/doc-to-map/page/quiz.js');
const I18N = require('../plugins/doc-to-map/skills/doc-to-map/page/i18n.js');

const REPLY = { quiz: 'z1', questions: [1, 2, 3].map((i) => ({ node: 'n' + i, question: 'Question ' + i + '?' })) };
const verdict = (result, more) => Object.assign({ result, hint: '', verdict: 'V.', right: 'R.', fix: '', answer: 'A.', remember: 'M ' + result + '.' }, more);
const begun = () => Quiz.reply(Quiz.start('a', 'Light'), REPLY);
const answered = (q, text, r) => Quiz.reply(Quiz.send(Quiz.type(q, text)), r);

test('a quiz from the first question to the end', () => {
  let q = Quiz.start('a', 'Light');
  assert.strictEqual(q.step, 'asking');
  assert.deepStrictEqual(Quiz.request(q), { path: '/quiz', body: { node: 'a' } });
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
  assert.deepStrictEqual([q.step, q.at, q.typed], ['answer', 1, '']);
  q = Quiz.next(answered(q, 'wrong', verdict('review')));
  q = Quiz.skip(Quiz.type(q, 'some words'));
  assert.deepStrictEqual(Quiz.request(q), { path: '/answer', body: { quiz: 'z1', at: 2, skip: true } });
  q = Quiz.next(Quiz.reply(q, verdict('skipped', { verdict: '', right: '' })));
  assert.strictEqual(q.step, 'done');
  assert.deepStrictEqual(Quiz.summary(q).map((x) => x.result), ['knew', 'review', 'skipped']);
  assert.deepStrictEqual(Quiz.toRemember(q), ['M knew.', 'M review.', 'M skipped.']);
});

test('a hint keeps the question and the first answer', () => {
  let q = answered(begun(), 'half', { result: 'hint', hint: 'Think of water.' });
  assert.deepStrictEqual([q.step, q.at, q.typed, q.hint], ['answer', 0, 'half', 'Think of water.']);
  q = answered(q, 'half, and right', verdict('knew'));
  assert.strictEqual(q.step, 'verdict');
  assert.strictEqual(Quiz.next(q).hint, '', 'the next question starts without it');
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

  const link = (path) => { const u = new URL(Quiz.claudeLink(path, 'n1')); return [u.protocol, u.host, u.searchParams.get('cwd'), u.searchParams.get('q')]; };
  const asks = (path) => 'Quiz me with the doc-to-map skill: quiz "' + path + '" #n1';
  const win = 'C:\\R&D maps\\100% #1.map.html';
  assert.deepStrictEqual(link(win), ['claude-cli:', 'open', 'C:\\R&D maps', asks(win)]);
  assert.strictEqual(link('C:\\a.map.html')[2], 'C:\\');
  assert.strictEqual(link('/home/me/a.map.html')[2], '/home/me');
  assert.strictEqual(link('/a.map.html')[2], '/');
  assert.strictEqual(link('\\\\server\\maps\\a.map.html')[2], null, 'Claude Code refuses a network folder');
});

test('after an error the same request goes again', () => {
  let q = Quiz.fail(Quiz.start('a', 'Light'), 'login');
  assert.deepStrictEqual([q.step, q.error], ['error', 'login']);
  assert.deepStrictEqual(Quiz.request(Quiz.retry(q)), { path: '/quiz', body: { node: 'a' } });
  const sent = Quiz.send(Quiz.type(begun(), 'half'));
  q = Quiz.fail(sent, 'timeout');
  assert.strictEqual(q.typed, 'half');
  assert.deepStrictEqual(Quiz.request(Quiz.retry(q)), Quiz.request(sent));
  q = Quiz.fail(Quiz.skip(begun()), 'model');
  assert.strictEqual(Quiz.request(Quiz.retry(q)).body.skip, true);
  q = Quiz.retry(Quiz.fail(sent, 'gone'));
  assert.deepStrictEqual([q.step, q.quiz], ['asking', null], 'a quiz that is gone starts over');
  assert.strictEqual(Quiz.fail(sent, 'other').error, 'model', 'a code the page doesn’t know');
});

test('a reply that isn’t what was agreed is an error, not a broken panel', () => {
  [null, {}, { quiz: 'z' }, { quiz: 'z', questions: [] }, { quiz: 'z', questions: [{ node: 'a' }] }, { questions: REPLY.questions }]
    .forEach((r) => assert.strictEqual(Quiz.reply(Quiz.start('a', 'L'), r).step, 'error', JSON.stringify(r)));
  [null, {}, { result: 'great' }, { result: 'hint', hint: ' ' }]
    .forEach((r) => assert.strictEqual(answered(begun(), 'x', r).step, 'error', JSON.stringify(r)));
  const got = Quiz.result(answered(begun(), 'x', { result: 'knew', fix: 3 }));
  assert.deepStrictEqual(got, { result: 'knew', verdict: '', right: '', fix: '', answer: '', remember: '' });
});

test('code blocks in Claude’s text come apart from the words', () => {
  assert.deepStrictEqual(Quiz.parts('What’s wrong?\n```rust\nlet a = 1;\n  a = 2;\n```\nSay why.'), [
    { text: 'What’s wrong?' }, { code: true, lang: 'rust', text: 'let a = 1;\n  a = 2;' }, { text: 'Say why.' }]);
  assert.deepStrictEqual(Quiz.parts('Use `mut` here.'), [{ text: 'Use `mut` here.' }]);
  assert.deepStrictEqual(Quiz.parts('```\nnever closed'), [{ text: '```\nnever closed' }]);
  assert.deepStrictEqual(Quiz.parts(''), []);
});

test('every result and error has its words in each language', () => {
  I18N.languages.forEach((lang) => {
    const T = I18N.strings(lang);
    assert.deepStrictEqual(Object.keys(T.quizMeResults).sort(), Quiz.RESULTS.slice().sort(), lang);
    assert.deepStrictEqual(Object.keys(T.quizMeErrors).sort(), Quiz.ERRORS.concat('goneItem').sort(), lang);
  });
});
