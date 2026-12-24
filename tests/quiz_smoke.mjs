// Browser test for the quiz on the map: builds the example map, serves it with quiz.py and a fake
// Claude, and goes through quizzes in headless Chrome (or Edge/Brave) with the DevTools protocol.
// No dependencies: Node 22+ (built-in WebSocket and fetch) and a Chromium browser.
//
//   node tests/quiz_smoke.mjs [--shots <folder>]
//
// CHROME=<path> picks the browser; PYTHON=<command> picks Python (default python3, or python on Windows).
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPTS = path.join(ROOT, 'plugins', 'doc-to-map', 'skills', 'doc-to-map', 'scripts');
const FAKE = path.join(ROOT, 'tests', 'fixtures', 'fake_claude.py');
const PY = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const shotsAt = process.argv.indexOf('--shots');
const SHOTS = shotsAt > 0 ? path.resolve(process.argv[shotsAt + 1]) : null;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Text of the "Light reactions" branch: the panel must not show it during a quiz.
const HIDDEN = ['Light energy becomes chemical energy', 'Water is split', 'Two complexes that absorb light',
  'Absorbs light and splits water', 'Absorbs light and makes NADPH', 'electron flow drives ATP production',
  '680 nm', 'chemiosmosis'];

function findChrome() {
  const env = process.env.CHROME;
  const list = env ? [env] : process.platform === 'win32' ? [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe'
  ] : process.platform === 'darwin' ? [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
  ] : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
  return list.find((p) => fs.existsSync(p));
}

function python(...args) {
  const r = spawnSync(PY, args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(PY + ' ' + args.join(' ') + ' failed:\n' + r.stderr);
  return r.stdout;
}

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.errors = [];
    this.dialogs = [];
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (msg.id && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message)); else p.resolve(msg.result);
      } else if (msg.method === 'Page.javascriptDialogOpening') {
        this.dialogs.push(msg.params.type);
        this.send('Page.handleJavaScriptDialog', { accept: true });
      } else if (msg.method === 'Runtime.exceptionThrown') {
        this.errors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        this.errors.push(msg.params.args.map((a) => a.value ?? a.description).join(' '));
      }
    };
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  }
}

// Enter carries its character, so Shift+Enter makes a new line in a text box.
async function enter(cdp, shift = false) {
  const key = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: shift ? 8 : 0 };
  await cdp.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyDown', text: '\r' }, key));
  await cdp.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyUp' }, key));
  await wait(60);
}

async function type(cdp, text) {
  await cdp.send('Input.insertText', { text });
  await wait(40);
}

// A key that types nothing, pressed on whatever has the focus.
async function key(cdp, name, code, vk) {
  for (const t of ['rawKeyDown', 'keyUp']) {
    await cdp.send('Input.dispatchKeyEvent', { type: t, key: name, code, windowsVirtualKeyCode: vk });
  }
  await wait(200);
}

// A real click in the middle of a node's button, by its label.
async function click(cdp, label) {
  const p = await cdp.eval(`(() => {
    const w = [...document.querySelectorAll('.node')].find((x) => x.node && x.node.raw.label === ${JSON.stringify(label)} && !x.hidden);
    if (!w) return null;
    const b = w.querySelector('.sel').getBoundingClientRect();
    return [b.left + b.width / 2, b.top + b.height / 2];
  })()`);
  if (!p) throw new Error('no visible node labelled ' + label);
  for (const t of ['mousePressed', 'mouseReleased']) {
    await cdp.send('Input.dispatchMouseEvent', { type: t, x: p[0], y: p[1], button: 'left', buttons: t === 'mousePressed' ? 1 : 0, clickCount: 1 });
  }
  await wait(300);
}

// Page.navigate sometimes got no reply when it came right after another one (seen in Chrome, cause
// not found): each has a time limit and one more try.
async function navigate(cdp, url) {
  for (let i = 0; i < 2; i++) {
    let timer;
    const late = new Promise((r) => { timer = setTimeout(r, 5000, null); });
    const reply = await Promise.race([cdp.send('Page.navigate', { url }), late]);
    clearTimeout(timer);
    if (reply) return;
  }
  throw new Error('the browser did not answer Page.navigate to ' + url);
}

async function open(cdp, url) {
  try { await cdp.eval('window.__leaving = true'); } catch (e) { /* no page yet */ }
  // A change of the #id alone wouldn't load the page again.
  await navigate(cdp, 'about:blank');
  await navigate(cdp, url);
  for (let i = 0; i < 100; i++) {
    await wait(100);
    try { if (await cdp.eval('!window.__leaving && document.readyState === "complete" && !!window.docToMap')) break; } catch (e) { /* still loading */ }
  }
  await wait(300);
}

async function shot(cdp, name) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  const r = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(SHOTS, 'quiz-' + name + '.png'), Buffer.from(r.data, 'base64'));
}

// ---------------------------------------------------------------- the quiz in the panel

// An item's "Check yourself" box has the class quiz too: the quiz on the map is the one with a step.
const QUIZ = 'document.querySelector("#panel .quiz[data-step]")';
const step = (cdp) => cdp.eval(`${QUIZ} ? ${QUIZ}.dataset.step : null`);
const panelText = (cdp) => cdp.eval('document.getElementById("panel").textContent');
const has = (cdp, name) => cdp.eval(`!!document.querySelector('#panel [data-field="${name}"]')`);
const boxValue = (cdp) => cdp.eval('document.querySelector("#panel [data-field=quiz-answer]")?.value ?? null');
const hint = (cdp) => cdp.eval('document.querySelector("#panel .qhint")?.textContent ?? null');
const result = (cdp) => cdp.eval('document.querySelector("#panel .qverdict")?.dataset.result ?? null');
const shown = async (cdp) => { const text = await panelText(cdp); return HIDDEN.filter((s) => text.includes(s)); };

async function until(cdp, expression, what) {
  for (let i = 0; i < 100; i++) {
    if (await cdp.eval(expression)) return;
    await wait(100);
  }
  throw new Error('waited 10 s for ' + what + '; step ' + (await step(cdp)) + ', panel: ' + (await panelText(cdp)).slice(0, 300));
}

const count = (cdp) => cdp.eval('document.querySelector("#panel .qcount")?.textContent ?? null');
const waitStep = (cdp, name) => until(cdp, `${QUIZ}?.dataset.step === ${JSON.stringify(name)}`, 'step ' + name);

async function press(cdp, name) {
  const ok = await cdp.eval(`(() => { const b = document.querySelector('#panel [data-field="${name}"]'); if (!b || b.disabled) return false; b.focus(); b.click(); return true; })()`);
  if (!ok) throw new Error('no button ' + name + ' to press; step ' + (await step(cdp)));
  await wait(60);
}

// Replaces what's in the answer box.
async function answer(cdp, text) {
  await cdp.eval('(() => { const b = document.querySelector("#panel [data-field=quiz-answer]"); b.focus(); b.select(); })()');
  await type(cdp, text);
}

async function send(cdp, text) {
  await answer(cdp, text);
  await press(cdp, 'quiz-send');
}

// A served map opened on "Light reactions" (7 items: 3, 4 or 6 questions), at the first question.
async function start(cdp, address, level = 'low') {
  await open(cdp, address + '#light');
  await begin(cdp, level);
}

// From Quiz me, or Quiz me again, to the first question.
async function begin(cdp, level = 'low', button = 'quiz-me') {
  await press(cdp, button);
  await waitStep(cdp, 'choose');
  await press(cdp, 'quiz-' + level);
  await press(cdp, 'quiz-start');
  await waitStep(cdp, 'answer');
}

// ---------------------------------------------------------------- checks

const results = [];
function check(name, ok, detail) {
  results.push(ok);
  console.log((ok ? '✔ ' : '✘ ') + name + (ok || detail === undefined ? '' : '\n    ' + detail));
}

// A part that stops half way counts as one failed check, and the next part still runs.
async function part(name, run) {
  try { await run(); } catch (e) { check(name + ': ran to the end', false, e.message); }
}

// ---------------------------------------------------------------- the helper

const helpers = [];

// Starts quiz.py on a map and returns the address it prints, or where else it says the quiz is.
function serve(exe, map, env, at, level, tab) {
  const proc = spawn(exe, [path.join(SCRIPTS, 'quiz.py'), map, '--no-open', ...(at ? ['--at', at, '--level', level] : []),
    ...(tab ? ['--tab', tab] : [])], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  helpers.push(proc);
  let out = '', err = '';
  proc.stderr.on('data', (d) => { err += d; });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('quiz.py printed no address:\n' + out + err)), 15000);
    proc.stdout.on('data', (d) => {
      out += d;
      const m = /^Quiz: (.+?)\r?\n/.exec(out);
      if (m) { clearTimeout(timer); resolve(m[1]); }
    });
    proc.on('exit', (code) => { clearTimeout(timer); reject(new Error('quiz.py stopped with code ' + code + ':\n' + out + err)); });
  });
}

async function main() {
  const chrome = findChrome();
  if (!chrome) { console.log('skipped: no Chrome, Edge or Brave found (set CHROME)'); return 0; }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dtm-quiz-smoke-'));
  const outline = path.join(ROOT, 'examples', 'photosynthesis.outline.txt');
  const page = path.join(tmp, 'photo.map.html');
  python(path.join(SCRIPTS, 'build.py'), outline, '-o', page, '--keep-outline');
  const italianOutline = path.join(tmp, 'foto.outline.txt'), italian = path.join(tmp, 'foto.map.html');
  fs.writeFileSync(italianOutline, fs.readFileSync(outline, 'utf8').replace(/^lang: en$/m, 'lang: it'));
  python(path.join(SCRIPTS, 'build.py'), italianOutline, '-o', italian);

  // The fake Claude behind a wrapper: a file in the temp folder makes it fail or take its time.
  const failFlag = path.join(tmp, 'fail'), slowFlag = path.join(tmp, 'slow'), wrapper = path.join(tmp, 'claude.py');
  fs.writeFileSync(wrapper, [
    'import io, os, re, runpy, sys, time',
    // A typed "I don't know" reaches Claude as an answer, and Claude calls it skipped: the fake
    // does that for a question with no answer in it.
    'said = sys.stdin.buffer.read().decode("utf-8")',
    'said = re.sub(r"The person\'s answer:\\nI don\'t know\\n", "", said)',
    'sys.stdin = io.TextIOWrapper(io.BytesIO(said.encode("utf-8")), encoding="utf-8")',
    `if os.path.exists(${JSON.stringify(slowFlag)}):`,
    '    time.sleep(2)',
    `if os.path.exists(${JSON.stringify(failFlag)}):`,
    '    os.environ["FAKE_CLAUDE"] = "fail"',
    `runpy.run_path(${JSON.stringify(FAKE)}, run_name="__main__")`,
    ''
  ].join('\n'));
  const exe = python('-c', 'import sys; print(sys.executable)').trim();
  const env = Object.assign({}, process.env, { DOC_TO_MAP_CLAUDE: JSON.stringify([exe, wrapper]) });
  delete env.FAKE_CLAUDE;

  let proc = null, ws = null, offerText = '';
  try {
    const before = fs.readFileSync(page);
    const address = await serve(exe, page, env);
    check('quiz.py prints an address on this computer, ending with the file name',
      /^http:\/\/127\.0\.0\.1:\d+\/[^/]+\/photo\.map\.html$/.test(address), address);

    const profile = path.join(tmp, 'profile');
    proc = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile,
      '--no-first-run', '--no-default-browser-check', '--window-size=1400,900', 'about:blank'], { stdio: 'ignore' });
    let port = null;
    for (let i = 0; i < 100 && !port; i++) {
      await wait(100);
      try { port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch (e) { /* not yet */ }
    }
    if (!port) throw new Error('the browser did not start');
    const targets = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
    ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    const cdp = new Cdp(ws);
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');

    // The results go next to the map: each part starts without any.
    const kept = path.join(tmp, 'photo.quiz.json');
    const record = () => (fs.existsSync(kept) ? JSON.parse(fs.readFileSync(kept, 'utf8')).questions : []);
    const forget = () => fs.rmSync(kept, { force: true });
    // Sends the same answer to every question from here to the end screen; the kinds of label seen.
    const through = async (text) => {
      for (let k = 0; k < 50; k++) {
        await send(cdp, text);
        await waitStep(cdp, 'verdict');
        await press(cdp, 'quiz-next');
        await until(cdp, `['answer', 'done'].includes(${QUIZ}?.dataset.step)`, 'the next question or the end');
        if ((await step(cdp)) === 'done') return;
      }
      throw new Error('the quiz has no end');
    };

    await part('the quiz', async () => {
      await open(cdp, address);
      const data = () => cdp.eval('JSON.stringify(docToMap.data())');
      const atStart = await data();
      await click(cdp, 'Light reactions');
      check('a branch has Quiz me', await has(cdp, 'quiz-me'));
      await press(cdp, 'quiz-me');
      await waitStep(cdp, 'choose');
      let text = await panelText(cdp);
      const levels = await cdp.eval('["low", "medium", "high"].map((k) => { const r = document.querySelector(`#panel [data-field=quiz-${k}]`); return [r.type, r.checked, (r.labels[0] || {}).textContent]; })');
      check('three levels with their number of questions, Medium chosen', levels.every((l) => l[0] === 'radio') &&
        levels.map((l) => l[1]).join() === 'false,true,false' && ['3', '4', '6'].every((n, i) => levels[i][2].includes(n)), JSON.stringify(levels));
      check('the focus is on Start', (await cdp.eval('document.activeElement.dataset.field')) === 'quiz-start');
      await until(cdp, 'document.getElementById("panel").textContent.includes("photo.quiz.json")', 'where the results are');
      check('it says where the results are, with nothing to forget yet', await has(cdp, 'quiz-place') && !(await has(cdp, 'quiz-forget')));
      let leaked = await shown(cdp);
      check('the node’s text isn’t in the panel at the choice', !leaked.length, leaked.join(' | '));
      await shot(cdp, 'choose');
      await press(cdp, 'quiz-low');
      await press(cdp, 'quiz-start');
      await waitStep(cdp, 'answer');
      text = await panelText(cdp);
      check('the first question, with 1 / 3 and its buttons', text.includes('Question 1?') && /1\s*\/\s*3/.test(await count(cdp)) &&
        await has(cdp, 'quiz-answer') && await has(cdp, 'quiz-send') && await has(cdp, 'quiz-skip') && await has(cdp, 'quiz-end'), text);
      leaked = await shown(cdp);
      check('the node’s text isn’t in the panel at the question', !leaked.length, leaked.join(' | '));
      await shot(cdp, 'question');

      // Right at once. Enter sends, Shift+Enter is a new line.
      await answer(cdp, 'right');
      await enter(cdp, true);
      await type(cdp, 'and more');
      check('Shift+Enter is a new line', (await boxValue(cdp)) === 'right\nand more' && (await step(cdp)) === 'answer', JSON.stringify(await boxValue(cdp)));
      await enter(cdp);
      await waitStep(cdp, 'verdict');
      check('Enter sends; a right answer is “knew”', (await result(cdp)) === 'knew' && (await panelText(cdp)).includes('✓'), await result(cdp));
      check('the focus goes to Next', (await cdp.eval('document.activeElement.dataset.field')) === 'quiz-next');
      leaked = await shown(cdp);
      check('the node’s text isn’t in the panel at the verdict', !leaked.length, leaked.join(' | '));
      await shot(cdp, 'verdict-knew');

      // Half right twice: the part that was wrong comes back.
      await press(cdp, 'quiz-next');
      await waitStep(cdp, 'answer');
      check('Next goes to the second question, with an empty box', (await panelText(cdp)).includes('Question 2?') && (await boxValue(cdp)) === '');
      await send(cdp, 'half');
      await until(cdp, `${QUIZ}?.dataset.step === 'answer' && !!document.querySelector('#panel .qhint')`, 'the hint');
      check('half right gives a hint and keeps the first answer', !!(await hint(cdp)) && (await boxValue(cdp)) === 'half' &&
        (await panelText(cdp)).includes('Question 2?'), JSON.stringify([await hint(cdp), await boxValue(cdp)]));
      await shot(cdp, 'hint');
      await send(cdp, 'half');
      await waitStep(cdp, 'verdict');
      check('still half right: “part of it”, and it says the missing part will come back', (await result(cdp)) === 'partly' &&
        (await panelText(cdp)).includes('We’ll come back to the part you missed') && /2\s*\/\s*4/.test(await count(cdp)), await panelText(cdp));
      await shot(cdp, 'verdict-partly');

      // Wrong.
      await press(cdp, 'quiz-next');
      await waitStep(cdp, 'answer');
      await send(cdp, 'wrong');
      await waitStep(cdp, 'verdict');
      check('a wrong answer is “to review”', (await result(cdp)) === 'review' && (await panelText(cdp)).includes('✗'), await result(cdp));
      await shot(cdp, 'verdict-review');

      // The part missed in the second question.
      await press(cdp, 'quiz-next');
      await waitStep(cdp, 'answer');
      text = await panelText(cdp);
      check('the missing part comes back, and says so', text.includes('Missing part of question 2?') && text.includes('Back to the part you missed'), text);
      await shot(cdp, 'again');
      await send(cdp, 'right');
      await waitStep(cdp, 'verdict');
      check('answered right, it says it’s learned', /✓ Learned/.test(await panelText(cdp)), await panelText(cdp));
      await shot(cdp, 'verdict-learned');

      // The end screen.
      await press(cdp, 'quiz-next');
      await waitStep(cdp, 'done');
      text = await panelText(cdp);
      check('the end screen lists the three questions with their marks, the second one learned',
        [1, 2, 3].every((k) => text.includes('Question ' + k + '?')) && /✓ Learned/.test(text) && text.includes('✗') && !text.includes('Missing part'), text);
      check('it says how much was covered', text.includes('3 of 7 items'), text);
      check('it has Go deeper, Quiz me again and Close', await has(cdp, 'quiz-deeper') && await has(cdp, 'quiz-again') && await has(cdp, 'quiz-end'));
      await shot(cdp, 'done');
      const saved = record();
      check('the results are next to the map, without the answers', saved.map((q) => q.result).join() === 'knew,learned,review' &&
        !/and more|half|wrong/.test(fs.readFileSync(kept, 'utf8')), JSON.stringify(saved));

      // Deeper: only items not asked about yet.
      await press(cdp, 'quiz-deeper');
      await waitStep(cdp, 'answer');
      const asked = new Set(saved.map((q) => q.node));
      check('Go deeper starts at once with new questions', /1\s*\/\s*3/.test(await count(cdp)) && !/last time|One you knew/.test(await panelText(cdp)), await panelText(cdp));
      await through('right');
      text = await panelText(cdp);
      check('and covers other items', text.includes('6 of 7 items') && record().slice(3).every((q) => !asked.has(q.node)), text + JSON.stringify(record()));
      await press(cdp, 'quiz-end');
      check('Close takes the panel back to the item', (await step(cdp)) === null && await has(cdp, 'quiz-me'));

      // The next quiz starts from the mistake.
      await press(cdp, 'quiz-me');
      await waitStep(cdp, 'choose');
      await until(cdp, 'document.getElementById("panel").textContent.includes("Last time")', 'the last results');
      check('the choice says how it went last time', /1 to review, 5 known/.test(await panelText(cdp)) && await has(cdp, 'quiz-forget'), await panelText(cdp));
      await shot(cdp, 'choose-again');
      await press(cdp, 'quiz-low');
      await press(cdp, 'quiz-start');
      await waitStep(cdp, 'answer');
      text = await panelText(cdp);
      check('the missed question comes first, and says so', text.includes('Question 3?') && text.includes('You missed this one last time'), text);
      await shot(cdp, 'missed');
      await press(cdp, 'quiz-skip');
      await waitStep(cdp, 'verdict');
      check('I don’t know is “skipped”', (await result(cdp)) === 'skipped', await result(cdp));
      await shot(cdp, 'verdict-skipped');
      await press(cdp, 'quiz-end');
      await waitStep(cdp, 'done');
      text = await panelText(cdp);
      check('ending early shows the results so far', text.includes('Question 3?') && (await cdp.eval('document.querySelectorAll("#panel .qresults li").length')) === 1, text);
      check('its new result is kept', record().find((q) => q.question === 'Question 3?').result === 'skipped' &&
        record().find((q) => q.question === 'Question 3?').times === 2, JSON.stringify(record()));
      await shot(cdp, 'done-early');
      await press(cdp, 'quiz-end');

      check('nothing went into the map: no unsaved change, no undo step',
        !(await cdp.eval('docToMap.dirty()')) && (await data()) === atStart &&
        await cdp.eval('document.getElementById("undo").disabled && !document.title.startsWith("•")'));
      check('a saved page doesn’t carry the quiz’s address',
        !(await cdp.eval('(docToMap.pageText() || "").includes(\'<meta name="doc-to-map-quiz"\')')));
    });
    forget();

    await part('a quiz with no answers', async () => {
      await start(cdp, address, 'high');
      check('High has 6 questions', /1\s*\/\s*6/.test(await count(cdp)), await count(cdp));
      await press(cdp, 'quiz-end');
      check('ended before any answer, it just closes', (await step(cdp)) === null && await has(cdp, 'quiz-me') && !record().length);
      await begin(cdp, 'high');
      await through('right');
      check('six questions on six items, written in two groups', new Set(record().map((q) => q.node)).size === 6 &&
        (await panelText(cdp)).includes('6 of 7 items'), JSON.stringify(record()));
      await open(cdp, address + '#thylakoids');
      const small = await cdp.eval('docToMap.data().nodes.find((n) => n.label === "Where it happens").id');
      await open(cdp, address + '#' + small);
      await press(cdp, 'quiz-me');
      await waitStep(cdp, 'answer');
      check('a small item starts without asking for the level', /1\s*\/\s*3/.test(await count(cdp)), await count(cdp));
    });
    forget();

    await part('where the results are', async () => {
      const other = path.join(tmp, 'other place'), moved = path.join(other, 'photo.quiz.json');
      fs.mkdirSync(other, { recursive: true });
      await start(cdp, address);
      await through('wrong');
      const choose = async () => {
        await press(cdp, 'quiz-again');
        await waitStep(cdp, 'choose');
        await until(cdp, '!!document.querySelector("#panel [data-field=quiz-forget]")', 'Forget my results');
      };
      const place = async (folder) => {
        if (!(await has(cdp, 'quiz-place-folder'))) await press(cdp, 'quiz-place');
        await cdp.eval('(() => { const b = document.querySelector("#panel [data-field=quiz-place-folder]"); b.focus(); b.select(); })()');
        await key(cdp, 'Delete', 'Delete', 46);
        if (folder) await type(cdp, folder);
        await press(cdp, 'quiz-place-save');
        await wait(400);
      };
      await choose();
      await place(path.join(tmp, 'not there'));
      check('a folder that isn’t there: it says so, and nothing moves', await has(cdp, 'quiz-place-folder') && fs.existsSync(kept) && record().length === 3, await panelText(cdp));
      await shot(cdp, 'place-error');
      await place(other);
      check('another folder: the results move there', fs.existsSync(moved) && JSON.parse(fs.readFileSync(moved, 'utf8')).questions.length === 3 &&
        (await panelText(cdp)).includes('other place'), await panelText(cdp));
      await shot(cdp, 'place');
      await place('');
      check('no folder: back next to the map', !fs.existsSync(moved) && record().length === 3, await panelText(cdp));
      await press(cdp, 'quiz-forget');
      check('Forget my results asks first', await has(cdp, 'quiz-forget-yes') && await has(cdp, 'quiz-forget-no') && record().length === 3);
      await shot(cdp, 'forget');
      await press(cdp, 'quiz-forget-yes');
      await until(cdp, '!document.querySelector("#panel [data-field=quiz-forget], #panel [data-field=quiz-forget-yes]")', 'the results to go');
      check('and then they are gone', !record().length && !/Last time/.test(await panelText(cdp)), await panelText(cdp));
    });
    forget();

    await part('the quiz stays', async () => {
      await start(cdp, address);
      await answer(cdp, 'typed and not sent');
      await click(cdp, 'Calvin cycle');
      check('selecting another node keeps the quiz and the typed text', (await step(cdp)) === 'answer' &&
        (await boxValue(cdp)) === 'typed and not sent', JSON.stringify([await step(cdp), await boxValue(cdp)]));
      await cdp.eval('document.getElementById("help").click()');
      await wait(200);
      check('Help comes first', (await cdp.eval('document.querySelector("#panel h2")?.textContent')) === 'Keys and mouse');
      await cdp.eval('document.getElementById("help").click()');
      await wait(200);
      check('after Help the quiz is back with the typed text', (await step(cdp)) === 'answer' &&
        (await boxValue(cdp)) === 'typed and not sent', JSON.stringify([await step(cdp), await boxValue(cdp)]));
    });

    await part('the delete question and the link form', async () => {
      await start(cdp, address);
      await answer(cdp, 'typed before them');
      const quizOn = () => cdp.eval(`!!${QUIZ}`);
      const back = async (after) => check('after ' + after + ' the quiz is back with the typed text', (await step(cdp)) === 'answer' &&
        (await boxValue(cdp)) === 'typed before them', JSON.stringify([await step(cdp), await boxValue(cdp)]));

      await click(cdp, 'Calvin cycle');
      await key(cdp, 'Delete', 'Delete', 46);
      check('the delete question comes first', !(await quizOn()) && await has(cdp, 'cancel-delete') && await has(cdp, 'delete-all'),
        await panelText(cdp));
      await shot(cdp, 'delete-question');
      await press(cdp, 'cancel-delete');
      await wait(300);
      await back('the delete question');

      await click(cdp, 'Calvin cycle');
      await key(cdp, 'l', 'KeyL', 76);
      check('the link form comes first', !(await quizOn()) && await has(cdp, 'link-to') && await has(cdp, 'link-cancel'),
        await panelText(cdp));
      await shot(cdp, 'link-form');
      await press(cdp, 'link-cancel');
      await wait(300);
      await back('the link form');
      check('neither left an unsaved change', !(await cdp.eval('docToMap.dirty()')));
    });

    await part('I don’t know', async () => {
      // The verdict's line says only the mark: nothing about what was right or what to fix.
      const unjudged = async (how) => {
        await waitStep(cdp, 'verdict');
        const line = await cdp.eval('document.querySelector("#panel .qverdict")?.textContent');
        const text = await panelText(cdp);
        check('I don’t know, ' + how + ': a result, with the answer and no judgement', (await result(cdp)) === 'skipped' &&
          text.includes('A model answer.') && text.includes('A sentence to remember.') &&
          !/The verdict\.|What was right\.|What to fix\./.test(text) && !/[✓✗~]/.test(line) && !(await hint(cdp)),
        JSON.stringify([await result(cdp), line, text]));
      };
      await start(cdp, address);
      await press(cdp, 'quiz-skip');
      await unjudged('pressed');
      await press(cdp, 'quiz-next');
      await waitStep(cdp, 'answer');
      await send(cdp, 'I don\'t know');
      await unjudged('typed');
      await shot(cdp, 'typed-dont-know');
    });

    forget();
    await part('errors', async () => {
      await open(cdp, address + '#light');
      fs.writeFileSync(failFlag, '');
      await press(cdp, 'quiz-me');
      await waitStep(cdp, 'choose');
      await press(cdp, 'quiz-start');
      await waitStep(cdp, 'error');
      check('a failing Claude gives an error with Try again', await has(cdp, 'quiz-retry'), await panelText(cdp));
      await shot(cdp, 'error');
      fs.rmSync(failFlag);
      await press(cdp, 'quiz-retry');
      await waitStep(cdp, 'answer');
      check('Try again gets the questions', (await panelText(cdp)).includes('Question 1?'));
      fs.writeFileSync(failFlag, '');
      await send(cdp, 'half');
      await waitStep(cdp, 'error');
      check('an error on an answer has Try again', await has(cdp, 'quiz-retry'), await panelText(cdp));
      fs.rmSync(failFlag);
      await press(cdp, 'quiz-retry');
      // The failed try didn't count, so half right still gives the hint.
      await until(cdp, `${QUIZ}?.dataset.step === 'answer' && !!document.querySelector('#panel .qhint')`, 'the hint');
      check('Try again sends the answer again, as a first try', (await boxValue(cdp)) === 'half', JSON.stringify(await boxValue(cdp)));
    });
    fs.rmSync(failFlag, { force: true });
    forget();

    await part('ending during a wait', async () => {
      await open(cdp, address + '#light');
      fs.writeFileSync(slowFlag, '');
      await press(cdp, 'quiz-me');
      await waitStep(cdp, 'choose');
      await press(cdp, 'quiz-start');
      check('a wait says what Claude is doing', (await step(cdp)) === 'asking' && /Claude/.test(await panelText(cdp)), await panelText(cdp));
      await shot(cdp, 'asking');
      await press(cdp, 'quiz-end');
      await wait(3500);
      check('a quiz ended while asking stays ended', (await step(cdp)) === null && await has(cdp, 'quiz-me'), await step(cdp));
      fs.rmSync(slowFlag);
      await begin(cdp);
      fs.writeFileSync(slowFlag, '');
      await send(cdp, 'right');
      check('judging shows while the verdict is on its way', (await step(cdp)) === 'judging', await step(cdp));
      await press(cdp, 'quiz-end');
      await wait(3500);
      check('a quiz ended while judging stays ended', (await step(cdp)) === null && await has(cdp, 'quiz-me'), await step(cdp));
    });
    fs.rmSync(slowFlag, { force: true });
    await wait(2500); // the last slow call may still save its verdict
    forget();

    await part('the plain file', async () => {
      const offered = () => cdp.eval('!!document.querySelector("dialog.offer[open]")');
      const link = () => cdp.eval('document.querySelector(".offer [data-field=quiz-open]")?.href ?? null');
      await open(cdp, pathToFileURL(page).href + '#light');
      await press(cdp, 'quiz-me');
      await until(cdp, '!!document.querySelector("dialog.offer[open]")', 'the box');
      offerText = await cdp.eval('document.querySelector(".offer")?.textContent ?? ""');
      check('a map opened as a file offers to open Claude Code', await offered() && /Open Claude Code/.test(offerText), offerText);
      check('the focus is on Open Claude Code', (await cdp.eval('document.activeElement.dataset.field')) === 'quiz-open');
      const to = new URL(await link()), asks = to.searchParams.get('q');
      const request = 'Quiz me with the doc-to-map skill: quiz "' + page + '" #light ';
      check('its link has the folder and the request with the file, the item and the level', to.protocol === 'claude-cli:' &&
        to.searchParams.get('cwd') === path.dirname(page) && asks.replace(/ tab=[23]\d{4}-[a-z2-9]{26}$/, '') === request + 'medium', to.href);
      await cdp.eval('document.querySelector(".offer [data-field=quiz-high]").click()');
      check('the link follows the level', new URL(await link()).searchParams.get('q') === asks.replace(' medium ', ' high '), await link());
      await shot(cdp, 'offer');
      // The page's keys rest under the box: Shift+? would open Help.
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: '?', code: 'Slash', text: '?', modifiers: 8, windowsVirtualKeyCode: 191 });
      check('the page’s keys do nothing under it', !/Keys and mouse/.test(await panelText(cdp)));

      await cdp.eval('navigator.clipboard.writeText = (t) => { window.__copied = t; return Promise.resolve(); }');
      await cdp.eval('document.querySelector(".offer [data-field=quiz-copy]").click()');
      await wait(100);
      const copied = await cdp.eval('window.__copied || ""');
      check('Copy for another AI copies the instructions and the branch', copied.startsWith('Quiz me on the text below') && /\b6\b/.test(copied) &&
        copied.includes('\n# Light reactions\n') && copied.includes('Water is split') && !copied.includes('Calvin cycle'), copied);
      check('and says so', /Copied/.test(await cdp.eval('[...document.querySelectorAll(".offer [role=status]")].pop().textContent')));
      await key(cdp, 'Escape', 'Escape', 27);
      check('Esc closes the box and the item is still there', !(await cdp.eval('!!document.querySelector(".offer")')) && await has(cdp, 'quiz-me'));

      await cdp.eval('navigator.clipboard.writeText = () => Promise.reject(new Error("no"))');
      await press(cdp, 'quiz-me');
      await cdp.eval('document.querySelector(".offer [data-field=quiz-copy]").click()');
      await wait(200);
      check('without a clipboard the text is in the panel to copy by hand', !(await offered()) &&
        (await cdp.eval('document.querySelector("#panel .copybox")?.value ?? ""')).startsWith('Quiz me on the text below'));
      check('the saved page doesn’t carry the box', !(await cdp.eval('docToMap.pageText().includes("<dialog")')));

      await press(cdp, 'close-copy');
      await press(cdp, 'add-child');
      await wait(300);
      await type(cdp, 'A new item');
      await enter(cdp);
      await click(cdp, 'Light reactions');
      await press(cdp, 'quiz-me');
      check('with unsaved changes it says to save first', await cdp.eval('docToMap.dirty()') &&
        /unsaved changes/.test(await cdp.eval('document.querySelector(".offer").textContent')));
      await shot(cdp, 'offer-unsaved');
      // A scheme nobody has, so that nothing opens here.
      cdp.dialogs = [];
      await cdp.eval('(() => { const a = document.querySelector(".offer [data-field=quiz-open]"); a.href = "nobody-has-this:x"; a.click(); })()');
      await wait(500);
      check('opening Claude Code doesn’t ask to leave the page', !cdp.dialogs.length && await offered(), cdp.dialogs.join());
      await cdp.eval('document.querySelector(".offer").close()');
      await wait(1000);
      await cdp.eval('(() => { const a = document.createElement("a"); a.href = "nobody-has-this:x"; document.body.append(a); a.click(); a.remove(); })()');
      await wait(500);
      check('any other way out still asks', cdp.dialogs.join() === 'beforeunload', cdp.dialogs.join());
    });

    await part('the same tab', async () => {
      const offered = () => cdp.eval('!!document.querySelector("dialog.offer[open]")');
      const said = () => cdp.eval('document.querySelector(".offer .way [role=status]")?.textContent ?? ""');
      // Quiz me, a level, and the tab's port and key from the link. Pressing it opens nothing here.
      const offer = async (level) => {
        await press(cdp, 'quiz-me');
        await until(cdp, '!!document.querySelector("dialog.offer[open]")', 'the box');
        await cdp.eval(`document.querySelector(".offer [data-field=quiz-${level}]").click()`);
        const link = await cdp.eval('document.querySelector(".offer [data-field=quiz-open]").href');
        return new URL(link).searchParams.get('q').split(' tab=')[1];
      };
      const pressOpen = () => cdp.eval('(() => { const a = document.querySelector(".offer [data-field=quiz-open]"); a.href = "nobody-has-this:x"; a.click(); })()');
      const file = pathToFileURL(page).href + '#light';
      await open(cdp, file);
      await press(cdp, 'add-child');
      await wait(300);
      await type(cdp, 'Not saved yet');
      await enter(cdp);
      await click(cdp, 'Light reactions');
      await cdp.eval('window.__same = true; document.hasFocus = () => false');
      const tab = await offer('low');
      await pressOpen();
      await wait(1500);
      check('while Claude Code starts, the box says what to do', await offered() && /Waiting for Claude Code/.test(await said()), await said());
      await shot(cdp, 'waiting');
      const where = await serve(exe, page, env, 'light', 'low', tab);
      check('quiz.py finds the open tab', where === 'in the tab where the map is open', where);
      await waitStep(cdp, 'answer');
      check('the quiz starts there, at the chosen level', !(await offered()) && /1\s*\/\s*3/.test(await count(cdp)) &&
        (await panelText(cdp)).includes('Question 1?'), await panelText(cdp));
      check('the page is the same one, with its unsaved change', await cdp.eval('window.__same === true && location.protocol === "file:" && docToMap.dirty()') &&
        (await cdp.eval('docToMap.data().nodes.some((n) => n.label === "Not saved yet")')), await cdp.eval('location.href'));
      check('the tab’s title calls the user', (await cdp.eval('document.title')).startsWith('Quiz ready · '), await cdp.eval('document.title'));
      await shot(cdp, 'same-tab');
      await cdp.eval('window.dispatchEvent(new Event("focus"))');
      check('until they come back', !(await cdp.eval('document.title')).includes('Quiz ready'), await cdp.eval('document.title'));
      await through('right');
      check('it goes to the end, and the results are kept', record().length === 3, JSON.stringify(record()));
      await press(cdp, 'quiz-end');
      await press(cdp, 'quiz-me');
      await waitStep(cdp, 'choose');
      check('another quiz starts without Claude Code', !(await offered()) && (await panelText(cdp)).includes('3 known'), await panelText(cdp));

      await open(cdp, file);
      await press(cdp, 'quiz-me');
      await waitStep(cdp, 'choose');
      check('also after a reload', !(await offered()) && await cdp.eval('location.protocol === "file:" && !window.__same'));
      await press(cdp, 'quiz-start');
      await waitStep(cdp, 'answer');
      const helper = helpers[helpers.length - 1], gone = new Promise((r) => helper.once('exit', r));
      helper.kill();
      await gone;
      await send(cdp, 'right');
      await waitStep(cdp, 'error');
      check('with Claude Code closed it says how to go on', /End the quiz, then press Quiz me/.test(await panelText(cdp)), await panelText(cdp));
      await press(cdp, 'quiz-end');
      const other = await offer('low');
      check('and Quiz me offers Claude Code again, with another key', await offered() && other !== tab, other);

      // Nobody waits in this tab: quiz.py gives an address for a new one, and a late page is told.
      const late = await serve(exe, page, env, 'light', 'low', other);
      check('with no tab that answers, there is an address for a new one', late.endsWith('/photo.map.html?quiz=low#light'), late);
      await pressOpen();
      await until(cdp, '/another tab/.test(document.querySelector(".offer .way [role=status]")?.textContent)', 'the other tab');
      check('and this tab says that the quiz is in another one', await offered() && (await step(cdp)) === null, await said());
      await shot(cdp, 'elsewhere');

      // Closing the box while waiting: nothing starts here any more.
      await open(cdp, file);
      const left = await offer('low');
      await pressOpen();
      await wait(300);
      await key(cdp, 'Escape', 'Escape', 27);
      const alone = await serve(exe, page, env, 'light', 'low', left);
      check('closed while waiting, the quiz doesn’t start here', alone.startsWith('http://') && (await step(cdp)) === null && !(await offered()), alone);
    });
    forget();

    await part('starting on an item', async () => {
      const asked = await serve(exe, page, env, 'light', 'high');
      check('--at gives an address that starts the quiz', asked.endsWith('/photo.map.html?quiz=high#light'), asked);
      await open(cdp, asked);
      await waitStep(cdp, 'answer');
      check('the quiz starts by itself on that item', (await panelText(cdp)).includes('Question 1?') &&
        (await panelText(cdp)).includes('Light reactions') && /1\s*\/\s*6/.test(await count(cdp)), await panelText(cdp));
      const now = await cdp.eval('location.href');
      check('and only once: the address no longer asks for it', now === asked.replace('?quiz=high', ''), now);
      await open(cdp, now);
      check('loading the page again doesn’t start another', (await step(cdp)) === null && await has(cdp, 'quiz-me'));
    });

    await part('Italian', async () => {
      const itAddress = await serve(exe, italian, env);
      await open(cdp, itAddress + '#light');
      const label = () => cdp.eval('document.querySelector("#panel [data-field=quiz-me]")?.textContent');
      check('Italian: the button is Interrogami', (await label()) === 'Interrogami', await label());
      await press(cdp, 'quiz-me');
      await waitStep(cdp, 'choose');
      const choice = await panelText(cdp);
      check('Italian: the choice isn’t in English', !/Low|High|Start|question|results/i.test(choice), choice);
      await shot(cdp, 'choose-italian');
      await press(cdp, 'quiz-start');
      await waitStep(cdp, 'answer');
      const buttons = await cdp.eval('["quiz-send", "quiz-skip", "quiz-end"].map((f) => document.querySelector(`#panel [data-field=${f}]`)?.textContent)');
      check('Italian: the quiz’s buttons aren’t in English', buttons.every((b) => b && !/Send|know|End quiz/.test(b)), JSON.stringify(buttons));
      await shot(cdp, 'italian');
      await open(cdp, pathToFileURL(italian).href + '#light');
      await press(cdp, 'quiz-me');
      const offer = await cdp.eval('document.querySelector(".offer")?.textContent ?? ""');
      check('Italian: the box is not in English', /Apri Claude Code/.test(offer) && !/Open|Copy|Close/.test(offer), offer);
      await shot(cdp, 'offer-italian');
    });

    await part('phone width', async () => {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
      const narrow = async (name) => {
        const over = await cdp.eval('document.documentElement.scrollWidth - window.innerWidth');
        const inside = await cdp.eval(`[...document.querySelectorAll('#panel .quiz[data-step] button, #panel .quiz[data-step] textarea')]
          .every((b) => { const r = b.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; })`);
        check('390px, ' + name + ': no sideways scroll', over <= 0 && inside, 'overflow ' + over + 'px, inside ' + inside);
        await cdp.eval(`${QUIZ}?.scrollIntoView()`);
        await shot(cdp, 'phone-' + name);
      };
      await open(cdp, pathToFileURL(page).href + '#light');
      await press(cdp, 'quiz-me');
      const fits = await cdp.eval('(() => { const r = document.querySelector(".offer").getBoundingClientRect(); return [r.left, innerWidth - r.right, r.top, innerHeight - r.bottom]; })()');
      check('390px, the box fits', fits.every((x) => x >= 0), JSON.stringify(fits));
      await shot(cdp, 'phone-offer');
      await open(cdp, address + '#light');
      await press(cdp, 'quiz-me');
      await waitStep(cdp, 'choose');
      await wait(400);
      await narrow('choose');
      await start(cdp, address);
      await narrow('question');
      for (let k = 0; k < 3; k++) {
        await send(cdp, 'wrong');
        await waitStep(cdp, 'verdict');
        if (!k) await narrow('verdict');
        await press(cdp, 'quiz-next');
        await waitStep(cdp, k < 2 ? 'answer' : 'done');
      }
      await narrow('done');
    });
    await cdp.send('Emulation.clearDeviceMetricsOverride');

    check('the map file is unchanged', before.equals(fs.readFileSync(page)));
    check('no errors in the console', cdp.errors.length === 0, cdp.errors.join('\n'));
  } finally {
    if (ws) ws.close();
    if (proc) proc.kill();
    helpers.forEach((h) => h.kill());
    await wait(300);
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* the browser may still hold the profile */ }
  }
  const failed = results.filter((ok) => !ok).length;
  console.log(failed ? failed + ' of ' + results.length + ' checks failed' : 'all ' + results.length + ' checks passed');
  return failed ? 1 : 0;
}

main().then((code) => process.exit(code), (e) => { console.error(e); process.exit(1); });
