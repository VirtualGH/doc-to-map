// Tests for the page text in each language (page/i18n.js). Run from the repo root: node --test "tests/*.test.js"
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const I18N = require('../plugins/doc-to-map/skills/doc-to-map/page/i18n.js');
const Edit = require('../plugins/doc-to-map/skills/doc-to-map/page/edit.js');

const PAGE = path.join(__dirname, '..', 'plugins', 'doc-to-map', 'skills', 'doc-to-map', 'page');
const EN = I18N.strings('en');
const shape = (v) => (Array.isArray(v) ? 'array of ' + v.length : v === null ? 'null' : typeof v);

test('the page picks a language by the primary subtag, and English for the rest', () => {
  assert.strictEqual(I18N.pick('it'), 'it');
  assert.strictEqual(I18N.pick('it-IT'), 'it');
  assert.strictEqual(I18N.pick('IT'), 'it');
  assert.strictEqual(I18N.pick('en-GB'), 'en');
  assert.strictEqual(I18N.pick('pt-BR'), 'en');
  assert.strictEqual(I18N.pick(''), 'en');
  assert.strictEqual(I18N.pick(undefined), 'en');
  assert.deepStrictEqual(I18N.languages.sort(), ['en', 'it']);
});

for (const lang of I18N.languages.filter((l) => l !== 'en')) {
  const T = I18N.strings(lang);

  test(lang + ' has every string English has, in the same shape', () => {
    const problems = [];
    Object.keys(EN).forEach((k) => {
      if (!(k in T)) { problems.push('missing ' + k); return; }
      if (shape(EN[k]) !== shape(T[k])) problems.push(k + ': ' + shape(T[k]) + ', English has ' + shape(EN[k]));
      if (typeof EN[k] === 'object' && !Array.isArray(EN[k])) {
        Object.keys(EN[k]).forEach((j) => { if (!(j in T[k])) problems.push('missing ' + k + '.' + j); });
      }
      if (typeof EN[k] === 'function' && T[k].length !== EN[k].length) problems.push(k + ' takes ' + T[k].length + ' arguments, English ' + EN[k].length);
    });
    Object.keys(T).forEach((k) => { if (!(k in EN) && k !== 'errors') problems.push('extra ' + k); });
    assert.deepStrictEqual(problems, []);
  });

  test(lang + ' has a message for every refused edit', () => {
    const missing = Object.keys(Edit.MESSAGES).filter((code) => typeof (T.errors || {})[code] !== 'function');
    assert.deepStrictEqual(missing, []);
    Object.keys(T.errors).forEach((code) => assert.ok(Edit.MESSAGES[code], 'no such code in edit.js: ' + code));
  });

  test(lang + ' strings that use others work', () => {
    assert.match(T.removed('A', 3), /3/);
    assert.match(T.deleteHas(1), /1/);
    assert.match(T.list(['a', 'b', 'c']), /^a, b .+ c$/);
    assert.ok(T.errors.labelLong(200).includes('200'));
  });
}

test('every edit refusal has a code and an English message', () => {
  const e = (() => { try { Edit.remove({ meta: {}, nodes: [{ id: 'r', parent: null, label: 'R' }] }, 'r'); } catch (x) { return x; } return null; })();
  assert.ok(e instanceof Edit.EditError);
  assert.strictEqual(e.code, 'rootNoDelete');
  assert.strictEqual(e.message, Edit.MESSAGES.rootNoDelete());
});

test('every data-t key in the template is a string in every language', () => {
  const html = fs.readFileSync(path.join(PAGE, 'template.html'), 'utf8');
  const keys = [...html.matchAll(/data-t(?:-[a-z]+)?="([\w]+)"/g)].map((m) => m[1]);
  assert.ok(keys.length > 20, 'the template has its keys');
  I18N.languages.forEach((lang) => {
    const T = I18N.strings(lang);
    const bad = keys.filter((k) => typeof T[k] !== 'string');
    assert.deepStrictEqual(bad, [], lang);
  });
});

test('every T.key the page uses is in the English table', () => {
  const code = fs.readFileSync(path.join(PAGE, 'app.js'), 'utf8');
  const used = [...new Set([...code.matchAll(/\bT\.(\w+)/g)].map((m) => m[1]))];
  assert.deepStrictEqual(used.filter((k) => !(k in EN) && k !== 'errors'), []);
});
