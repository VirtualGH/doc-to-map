// Browser smoke test for the map page: builds the example map, opens it in headless Chrome
// (or Edge/Brave) through the DevTools protocol, edits it with real keys and mouse moves,
// and checks the data, the saved page, the draft and the save checks.
// No dependencies: Node 22+ (built-in WebSocket and fetch) and a Chromium browser.
//
//   node tests/browser_smoke.mjs [--shots <folder>]
//
// CHROME=<path> picks the browser; PYTHON=<command> picks Python (default python3, or python on Windows).
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPTS = path.join(ROOT, 'plugins', 'doc-to-map', 'skills', 'doc-to-map', 'scripts');
const PY = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const shotsAt = process.argv.indexOf('--shots');
const SHOTS = shotsAt > 0 ? path.resolve(process.argv[shotsAt + 1]) : null;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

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
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (msg.id && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message)); else p.resolve(msg.result);
      } else if (msg.method === 'Page.javascriptDialogOpening') {
        // The "leave the page?" warning while there are unsaved changes.
        this.dialogs = (this.dialogs || 0) + 1;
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

const KEYS = {
  Tab: 9, Enter: 13, Escape: 27, ' ': 32, End: 35, Home: 36, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46, F2: 113
};
const MOD = { alt: 1, ctrl: 2, shift: 8 };

async function press(cdp, key, mods = []) {
  const modifiers = mods.reduce((a, m) => a | MOD[m], 0);
  const vk = KEYS[key] || key.toUpperCase().charCodeAt(0);
  const code = KEYS[key] ? (key === ' ' ? 'Space' : key) : 'Key' + key.toUpperCase();
  await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, modifiers });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers });
  await wait(60);
}

async function type(cdp, text) {
  await cdp.send('Input.insertText', { text });
  await wait(40);
}

// The centre of a node's button, by its label.
async function spot(cdp, label) {
  const r = await cdp.eval(`(() => {
    const w = [...document.querySelectorAll('.node')].find((x) => x.node && x.node.raw.label === ${JSON.stringify(label)} && !x.hidden);
    if (!w) return null;
    const b = w.querySelector('.sel').getBoundingClientRect();
    return [b.left + b.width / 2, b.top + b.height / 2];
  })()`);
  if (!r) throw new Error('no visible node labelled ' + label);
  return r;
}

async function mouse(cdp, type, [x, y], extra = {}) {
  await cdp.send('Input.dispatchMouseEvent', Object.assign({ type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 }, extra));
}

async function click(cdp, label) {
  const p = await spot(cdp, label);
  await mouse(cdp, 'mousePressed', p);
  await mouse(cdp, 'mouseReleased', p);
  await wait(300);
}

async function drag(cdp, fromLabel, toLabel) {
  const a = await spot(cdp, fromLabel), b = await spot(cdp, toLabel);
  await mouse(cdp, 'mousePressed', a);
  for (let i = 1; i <= 12; i++) {
    await mouse(cdp, 'mouseMoved', [a[0] + (b[0] - a[0]) * i / 12, a[1] + (b[1] - a[1]) * i / 12]);
    await wait(15);
  }
  await mouse(cdp, 'mouseReleased', b);
  await wait(400);
}

// Study is off in the page unless the address has ?study: the checks open maps with it on,
// except the one that checks it's off.
async function open(cdp, file, { study = true } = {}) {
  try { await cdp.eval('window.__leaving = true'); } catch (e) { /* no page yet */ }
  await cdp.send('Page.navigate', { url: pathToFileURL(file).href + (study ? '?study' : '') });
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
  fs.writeFileSync(path.join(SHOTS, name + '.png'), Buffer.from(r.data, 'base64'));
}

const results = [];
function check(name, ok, detail) {
  results.push(ok);
  console.log((ok ? '✔ ' : '✘ ') + name + (ok || detail === undefined ? '' : '\n    ' + detail));
}

async function main() {
  const chrome = findChrome();
  if (!chrome) { console.log('skipped: no Chrome, Edge or Brave found (set CHROME)'); return 0; }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dtm-smoke-'));
  const page = path.join(tmp, 'photo.map.html');
  python(path.join(SCRIPTS, 'build.py'), path.join(ROOT, 'examples', 'photosynthesis.outline.txt'), '-o', page, '--keep-outline');

  const profile = path.join(tmp, 'profile');
  const proc = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile,
    '--no-first-run', '--no-default-browser-check', '--window-size=1400,900', 'about:blank'], { stdio: 'ignore' });
  let port = null;
  for (let i = 0; i < 100 && !port; i++) {
    await wait(100);
    try { port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch (e) { /* not yet */ }
  }
  if (!port) throw new Error('the browser did not start');
  const targets = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  const cdp = new Cdp(ws);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');

  try {
    await open(cdp, page);
    const data = () => cdp.eval('docToMap.data()');
    const find = async (label) => (await data()).nodes.find((n) => n.label === label);
    const start = await data();
    console.log('  ' + (await cdp.eval('navigator.userAgent.match(/(Chrome|Edg)\\/[\\d.]+/g).join(" ")')) +
      ', save picker: ' + (await cdp.eval('typeof window.showSaveFilePicker')) +
      (await cdp.eval('!!(navigator.brave)') ? ' (Brave)' : ''));
    check('the map opens clean', !(await cdp.eval('docToMap.dirty()')) && !(await cdp.eval('document.title')).startsWith('•'));

    // Tab adds a child and names it; one undo takes both back.
    await click(cdp, 'Light reactions');
    check('a click selects and shows the panel', (await cdp.eval('document.querySelector("#panel h2").textContent')) === 'Light reactions');
    await press(cdp, 'Tab');
    check('Tab opens the name box', await cdp.eval('document.activeElement.classList.contains("rename")'));
    await type(cdp, 'Ask about C4');
    await press(cdp, 'Enter');
    await wait(300);
    let ask = await find('Ask about C4');
    check('the new node is the user’s, under its parent', ask && ask.origin === 'user' && ask.parent === 'light', JSON.stringify(ask));
    check('the page is marked unsaved', (await cdp.eval('document.title')).startsWith('• ') && (await cdp.eval('document.getElementById("saveState").textContent')) === 'Unsaved changes');
    await press(cdp, 'z', ['ctrl']);
    await wait(300);
    check('one Ctrl+Z removes the added and named node', !(await find('Ask about C4')) && (await data()).nodes.length === start.nodes.length);
    await press(cdp, 'y', ['ctrl']);
    await wait(300);
    check('Ctrl+Y brings it back', !!(await find('Ask about C4')));

    // Enter adds a sibling; Esc while naming takes it back.
    await click(cdp, 'Ask about C4');
    const count = (await data()).nodes.length;
    await press(cdp, 'Enter');
    await press(cdp, 'Escape');
    await wait(300);
    check('Esc on a new node removes it', (await data()).nodes.length === count && await cdp.eval('document.activeElement.classList.contains("sel")'));

    // F2 renames a source node: it's marked edited with the old label.
    await click(cdp, 'Light reactions');
    await press(cdp, 'F2');
    await type(cdp, 'Light stage');
    await press(cdp, 'Enter');
    await wait(300);
    const light = (await data()).nodes.find((n) => n.id === 'light');
    check('F2 renames and records the old label', light.label === 'Light stage' && light.edited.includes('label') && light.orig.label === 'Light reactions', JSON.stringify(light));

    // Delete, then Undo from the message.
    await click(cdp, 'Ask about C4');
    await press(cdp, 'Delete');
    await wait(300);
    const toastText = await cdp.eval('document.getElementById("toast").textContent');
    check('Delete removes the node and offers Undo', !(await find('Ask about C4')) && toastText === 'Deleted “Ask about C4”.Undo', toastText);
    await cdp.eval('[...document.querySelectorAll("#toast button")].find((b) => b.textContent === "Undo").click()');
    await wait(300);
    check('Undo in the message brings it back', !!(await find('Ask about C4')));

    // Drag a source node onto another: it moves there and is marked moved.
    await drag(cdp, 'Stroma', 'Calvin cycle');
    const stroma = await find('Stroma');
    check('dropping a node on another moves it there', stroma.parent === 'calvin' && stroma.edited.includes('parent') && stroma.orig.parent === 'chloroplasts', JSON.stringify(stroma));
    // Drag outward onto the empty board: it stays where it was dropped (an offset), no move.
    const before = await spot(cdp, 'Water');
    const out = (await cdp.eval('[...document.querySelectorAll(".node")].find((x) => x.node.raw.label === "Water").node.dir')) === 'left' ? -1 : 1;
    await mouse(cdp, 'mousePressed', before);
    for (let i = 1; i <= 6; i++) { await mouse(cdp, 'mouseMoved', [before[0] + out * i * 20, before[1] + i * 2]); await wait(15); }
    await mouse(cdp, 'mouseReleased', [before[0] + out * 120, before[1] + 12]);
    await wait(400);
    const pos = (await data()).view.positions || {};
    check('dropping on the board keeps an offset in view.positions', Array.isArray(pos.water) && pos.water[0] * out > 60 && (await find('Water')).parent === 'what-changes-the-rate', JSON.stringify(pos));

    // Alt+Up reorders among siblings.
    await click(cdp, 'Reduction');
    await press(cdp, 'ArrowUp', ['alt']);
    await wait(300);
    const calvinKids = (await data()).nodes.filter((n) => n.parent === 'calvin').map((n) => n.label);
    check('Alt+Up moves a node up among its siblings', calvinKids[0] === 'Reduction', calvinKids.join(', '));

    // The panel form: notes, status and tags.
    await click(cdp, 'Chloroplasts');
    await cdp.eval('document.querySelector("[data-field=edit]").click()');
    await wait(100);
    check('Edit shows the form with the label focused', await cdp.eval('document.activeElement.dataset.field === "label"'));
    await cdp.eval('document.querySelector("[data-field=notes]").focus()');
    await type(cdp, 'Look at the diagram on page 2');
    await press(cdp, 'Tab');
    await cdp.eval('(() => { const s = document.querySelector("[data-field=status]"); s.value = "done"; s.dispatchEvent(new Event("change")); })()');
    await cdp.eval('document.querySelector("[data-field=tags]").focus()');
    await type(cdp, 'exam, Exam, cells');
    await press(cdp, 'Tab');
    await wait(300);
    const chloro = await find('Chloroplasts');
    check('the form saves notes, status and tags', chloro.notes === 'Look at the diagram on page 2' && chloro.status === 'done' &&
      JSON.stringify(chloro.tags) === '["exam","cells"]' && JSON.stringify(chloro.edited) === '["status","tags"]', JSON.stringify(chloro));
    check('the form shows the cleaned value', (await cdp.eval('document.querySelector("[data-field=tags]").value')) === 'exam, cells');
    await shot(cdp, 'edit-form');

    // Colour: the item and what's inside it take it; Like its parent gives back its parent's.
    const colourOf = (label, parent) => cdp.eval(`(() => { const n = [...document.querySelectorAll('.node')].find((x) => x.node.raw.label === ${JSON.stringify(label)}).node;
      return (${parent ? 'n.parent' : 'n'}).el.style.getPropertyValue('--c'); })()`);
    await cdp.eval('document.querySelector("[data-field=colour-6]").click()');
    await wait(300);
    check('a swatch gives an item its colour, and what’s inside takes it', (await find('Chloroplasts')).color === 6 &&
      (await colourOf('Chloroplasts')) === 'var(--b6)' && (await colourOf('Thylakoids')) === 'var(--b6)' &&
      await cdp.eval('document.querySelector("[data-field=colour-6]").getAttribute("aria-pressed") === "true"'));
    await shot(cdp, 'colour');
    await cdp.eval('document.querySelector("[data-field=colour-parent]").click()');
    await wait(300);
    check('Like its parent gives the item its parent’s colour again', !('color' in await find('Chloroplasts')) &&
      (await colourOf('Chloroplasts')) === (await colourOf('Chloroplasts', true)) && (await colourOf('Thylakoids')) !== 'var(--b6)');
    await cdp.eval('document.getElementById("undo").click()');
    await wait(300);
    check('Undo brings the colour back', (await find('Chloroplasts')).color === 6 && (await colourOf('Thylakoids')) === 'var(--b6)');
    await cdp.eval('document.getElementById("redo").click()');
    await wait(300);
    await cdp.eval('document.querySelector("[data-field=done]").click()');
    await wait(100);
    check('Done goes back to reading, with the notes shown', await cdp.eval('!!document.querySelector("#panel .notes") && /You changed the status and tags/.test(document.getElementById("panel").textContent)'));

    await click(cdp, 'Chloroplasts');
    await press(cdp, '?');
    check('? shows the keys in the panel', (await cdp.eval('document.querySelector("#panel h2").textContent')) === 'Keys and mouse');
    await shot(cdp, 'help');
    await press(cdp, '?');
    check('? again goes back to the item', (await cdp.eval('document.querySelector("#panel h2").textContent')) === 'Chloroplasts');

    // Copy for Claude and the saved page.
    const changes = await cdp.eval('docToMap.changes()');
    check('the changes text lists every kind of change', ['Added by the user:', '"Ask about C4" under #light', 'label (was "Light reactions")',
      'now under #calvin "Calvin cycle" (was under #chloroplasts', 'Notes by the user:', 'Not saved yet'].every((s) => changes.includes(s)), changes);
    const saved = path.join(tmp, 'saved.map.html');
    fs.writeFileSync(saved, await cdp.eval('docToMap.pageText()'), 'utf8');
    const fromPy = python(path.join(SCRIPTS, 'read.py'), saved, '--changes');
    const fromPage = changes.replace('File: photo.map.html', 'File: saved.map.html').replace(/Not saved yet[^\n]*\n/, '');
    check('read.py --changes reads the saved page the same way', fromPy.replace(/\r\n/g, '\n') === fromPage, fromPy + '\n---\n' + fromPage);
    const edited = await data();
    python(path.join(SCRIPTS, 'build.py'), saved, '-o', path.join(tmp, 'rebuilt.map.html'));
    check('build.py rebuilds the saved page', fs.existsSync(path.join(tmp, 'rebuilt.map.html')));

    // The saved page opens with the edits, clean, and saves itself to the same text.
    await open(cdp, saved);
    check('leaving with unsaved changes asks first', cdp.dialogs === 1);
    check('the saved page opens with the edits and clean', JSON.stringify(await data()) === JSON.stringify(edited) && !(await cdp.eval('docToMap.dirty()')));
    check('saving an unchanged page gives the same file', (await cdp.eval('docToMap.pageText()')) === fs.readFileSync(saved, 'utf8'));
    await shot(cdp, 'saved-page');

    // The draft: reopening the original file restores the unsaved changes; Discard drops them.
    await open(cdp, page);
    const restoredMsg = await cdp.eval('document.getElementById("toast").textContent');
    check('reopening restores the draft', JSON.stringify(await data()) === JSON.stringify(edited) && /Restored your unsaved changes/.test(restoredMsg), restoredMsg);
    await cdp.eval('[...document.querySelectorAll("#toast button")].find((b) => b.textContent === "Discard").click()');
    await wait(300);
    check('Discard goes back to the file', JSON.stringify(await data()) === JSON.stringify(start) && !(await cdp.eval('docToMap.dirty()')));
    await open(cdp, page);
    check('a discarded draft stays gone', !(await cdp.eval('document.getElementById("toast").textContent')));

    // Save through a fake File System Access handle: the page checks the file before writing.
    await cdp.eval(`(() => {
      window.fakeFile = { text: ${JSON.stringify(fs.readFileSync(page, 'utf8'))} };
      const h = { name: 'photo.map.html', queryPermission: async () => 'granted', requestPermission: async () => 'granted',
        getFile: async () => ({ text: async () => window.fakeFile.text }),
        createWritable: async () => { let buf = ''; return { write: async (t) => { buf += t; }, close: async () => { window.fakeFile.text = buf; } }; } };
      window.showSaveFilePicker = async () => h;
    })()`);
    await click(cdp, 'Calvin cycle');
    await press(cdp, 'Tab');
    await type(cdp, 'Saved node');
    await press(cdp, 'Enter');
    await press(cdp, 's', ['ctrl']);
    await wait(400);
    const written = await cdp.eval('window.fakeFile.text');
    check('Ctrl+S writes the page with the new data', written.includes('"Saved node"') && !(await cdp.eval('docToMap.dirty()')) &&
      /Saved to photo.map.html/.test(await cdp.eval('document.getElementById("toast").textContent')));
    await cdp.eval('window.fakeFile.text = window.fakeFile.text.replace("Saved node", "Changed elsewhere")');
    await press(cdp, 'Tab');
    await type(cdp, 'Second');
    await press(cdp, 'Enter');
    await press(cdp, 's', ['ctrl']);
    await wait(300);
    check('a file changed on disk is not overwritten', (await cdp.eval('window.fakeFile.text')).includes('Changed elsewhere') &&
      /changed since you opened it/.test(await cdp.eval('document.getElementById("toast").textContent')));
    await cdp.eval('[...document.querySelectorAll("#toast button")].find((b) => b.textContent === "Save anyway").click()');
    await wait(300);
    check('Save anyway overwrites it', (await cdp.eval('window.fakeFile.text')).includes('"Second"'));
    await cdp.eval('window.fakeFile.text = window.fakeFile.text.replace(/"id": "[0-9a-f]{16}"/, \'"id": "another-map"\')');
    await press(cdp, 'Tab');
    await type(cdp, 'Third');
    await press(cdp, 'Enter');
    await press(cdp, 's', ['ctrl']);
    await wait(300);
    check('a different map is never overwritten', !(await cdp.eval('window.fakeFile.text')).includes('"Third"') &&
      /different map/.test(await cdp.eval('document.getElementById("toast").textContent')));

    // Deleting a node with items inside: keep them under the parent, or delete everything.
    const ref = path.join(tmp, 'refresh.map.html');
    python(path.join(SCRIPTS, 'build.py'), path.join(ROOT, 'examples', 'photosynthesis.outline.txt'), '-o', ref, '--keep-outline');
    await open(cdp, ref);
    const h2 = () => cdp.eval('document.querySelector("#panel h2").textContent');
    const panelText = () => cdp.eval('document.getElementById("panel").textContent');
    const toastNow = () => cdp.eval('document.getElementById("toast").textContent');
    const clickField = async (name) => { await cdp.eval(`document.querySelector("[data-field=${name}]").click()`); await wait(300); };
    await click(cdp, 'Photosystems');
    await press(cdp, 'Delete');
    check('Delete on a node with items inside asks first', (await h2()) === 'Delete “Photosystems”?' && !!(await find('Photosystems')));
    await shot(cdp, 'delete-ask');
    await clickField('keep-inside');
    let now = await data();
    const ps2 = now.nodes.find((n) => n.id === 'photosystem-ii');
    check('Keep what’s inside moves the items up to the parent', !now.nodes.some((n) => n.id === 'photosystems') &&
      ps2.parent === 'light' && ps2.orig.parent === 'photosystems' &&
      JSON.stringify(now.removed) === '[{"id":"photosystems","label":"Photosystems","parent":"light","into":"light"}]', JSON.stringify(now.removed));
    check('the message says where they went', /The 2 items inside are now under “Light reactions”/.test(await toastNow()), await toastNow());
    await cdp.eval('[...document.querySelectorAll("#toast button")].find((b) => b.textContent === "Undo").click()');
    await wait(300);
    check('Undo puts the node and its items back', !!(await find('Photosystems')) && (await find('Photosystem II')).parent === 'photosystems');
    await click(cdp, 'Photosystems');
    await press(cdp, 'Delete', ['shift']);
    check('Shift+Delete keeps what’s inside without asking', !(await find('Photosystems')) && (await find('Photosystem I')).parent === 'light');
    await press(cdp, 'z', ['ctrl']);
    await wait(300);
    check('and Ctrl+Z undoes it', !!(await find('Photosystems')));

    // A refresh: the user's edits, then Claude's fresh outline merged by merge.py.
    await click(cdp, 'Stroma');
    await press(cdp, 'F2');
    await type(cdp, 'Stroma fluid');
    await press(cdp, 'Enter');
    await click(cdp, 'Thylakoids');
    await press(cdp, 'Tab');
    await type(cdp, 'My sketch');
    await press(cdp, 'Enter');
    await wait(300);
    fs.writeFileSync(ref, await cdp.eval('docToMap.pageText()'), 'utf8');
    const outline = path.join(tmp, 'refresh.outline.txt');
    python(path.join(SCRIPTS, 'read.py'), ref, '--base', '-o', outline);
    let base = fs.readFileSync(outline, 'utf8');
    check('the base outline has Claude’s label and none of the user’s items', base.includes('- Stroma {#stroma}') && !base.includes('My sketch'));
    base = base.replace(/^ *- Thylakoids \{#thylakoids\}.*\n/m, '').replace(/^ *-> #thylakoids.*\n/m, '')
      .replace('- Stroma {#stroma}', '- Stroma (fluid) {#stroma}')
      .replace('Absorbs light and splits water.', 'Absorbs light at 680 nm and splits water.')
      .replace(/^( *- Making ATP .*\n)/m, '    - Light harvesting :: Antenna pigments pass the energy on.\n$1');
    fs.writeFileSync(outline, base, 'utf8');
    const report = python(path.join(SCRIPTS, 'merge.py'), ref, outline);
    check('merge.py refreshes the map and says what needs a look', /From the source: 1 new, 1 updated, 0 moved, 0 removed\./.test(report) &&
      /#thylakoids "Thylakoids": no longer in the source/.test(report) && /#stroma "Stroma fluid": the source changed the label/.test(report), report);

    await open(cdp, ref);
    const draftMsg = await toastNow();
    check('a draft from before the refresh warns that restoring it would undo the refresh',
      /made before Claude refreshed this map/.test(draftMsg) && /Copy for Claude/.test(draftMsg), draftMsg);
    await cdp.eval('[...document.querySelectorAll("#toast button")].find((b) => b.textContent === "Discard").click()');
    await wait(300);
    check('after a refresh the page opens on What changed', (await h2()) === 'What changed' &&
      (await cdp.eval('!document.getElementById("changes").hidden && document.getElementById("changes").textContent')) === 'What changed · 4');
    await shot(cdp, 'what-changed');
    const tags = await cdp.eval('[...document.querySelectorAll(".node")].filter((w) => w.querySelector(".ctag")).map((w) => w.node.id + "=" + w.querySelector(".ctag").textContent).sort().join(" ")');
    check('changed nodes carry a word tag', tags === 'light-harvesting=New photosystem-ii=Updated stroma=Check thylakoids=Not in source', tags);
    await click(cdp, 'Stroma fluid');
    check('the panel explains the conflict', /The source changed the label to “Stroma \(fluid\)”\. Yours is kept\./.test(await panelText()), await panelText());
    check('the What changed button shows the list is closed', (await cdp.eval('document.getElementById("changes").getAttribute("aria-pressed")')) === 'false');
    await shot(cdp, 'conflict');
    await clickField('use-source');
    const stromaNow = (await data()).nodes.find((n) => n.id === 'stroma');
    check('Use the source’s takes its label and settles it', stromaNow.label === 'Stroma (fluid)' && !stromaNow.edited && !(await data()).refresh.conflicts,
      JSON.stringify(stromaNow));
    await click(cdp, 'Photosystem II');
    check('an updated node shows its text before', /Updated from the source on/.test(await panelText()) && /Absorbs light and splits water\./.test(await panelText()));
    await click(cdp, 'Thylakoids');
    check('a stale node says why it was kept', /No longer in the source\. Kept because it has your changes\./.test(await panelText()));
    await clickField('adopt');
    const thyl = (await data()).nodes.find((n) => n.id === 'thylakoids');
    check('Keep as mine makes it the user’s own', thyl.origin === 'user' && !thyl.stale && !thyl.src, JSON.stringify(thyl));
    await cdp.eval('document.getElementById("changes").click()');
    await wait(200);
    await clickField('mark-seen');
    check('Mark all as seen clears the record and hides the button', !(await data()).refresh && await cdp.eval('document.getElementById("changes").hidden'));
    fs.writeFileSync(ref, await cdp.eval('docToMap.pageText()'), 'utf8');
    const back = JSON.parse(python(path.join(SCRIPTS, 'read.py'), ref, '--json'));
    check('the saved map keeps those choices', !back.refresh && back.nodes.find((n) => n.id === 'thylakoids').origin === 'user' &&
      back.nodes.find((n) => n.id === 'stroma').label === 'Stroma (fluid)');

    // All around: the layout menu, keys, dragging a branch round, and saving.
    const around = path.join(tmp, 'around.map.html');
    python(path.join(SCRIPTS, 'build.py'), path.join(ROOT, 'examples', 'photosynthesis.outline.txt'), '-o', around, '--keep-outline');
    await open(cdp, around);
    const pickLayout = async (v) => {
      await cdp.eval(`(() => { const s = document.getElementById('layoutPick'); s.value = '${v}'; s.dispatchEvent(new Event('change')); })()`);
      await wait(400);
    };
    const overlapsOnPage = () => cdp.eval(`(() => {
      const b = [...document.querySelectorAll('.node')].filter((w) => !w.hidden).map((w) => w.getBoundingClientRect());
      let n = 0;
      for (let i = 0; i < b.length; i++) for (let j = i + 1; j < b.length; j++) {
        if (b[i].left < b[j].right - 1 && b[j].left < b[i].right - 1 && b[i].top < b[j].bottom - 1 && b[j].top < b[i].bottom - 1) n++;
      }
      return n;
    })()`);
    const centreOf = (label) => cdp.eval(`(() => {
      const w = [...document.querySelectorAll('.node')].find((x) => x.node && x.node.raw.label === ${JSON.stringify(label)});
      const r = w.querySelector('.sel').getBoundingClientRect();
      return [r.left + r.width / 2, r.top + r.height / 2];
    })()`);
    const angleTo = ([x, y], [cx, cy]) => (Math.round(Math.atan2(x - cx, -(y - cy)) * 180 / Math.PI) + 360) % 360;
    const turn = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
    await pickLayout('around');
    check('the layout menu switches to All around, saved in the map', (await data()).view.layout === 'around' && await cdp.eval('docToMap.dirty()'));
    await cdp.eval('document.querySelector("#levels button[data-level=all]").click()');
    await wait(400);
    check('All around: no two items overlap, all open', (await overlapsOnPage()) === 0, (await overlapsOnPage()) + ' overlaps');
    const rootAt = await centreOf('Photosynthesis');
    const top = await cdp.eval(`(() => {
      const r = [...document.querySelectorAll('.node.d0')][0].getBoundingClientRect();
      return [...document.querySelectorAll('.node.d1')].filter((w) => { const b = w.getBoundingClientRect(); return b.bottom < r.top && b.right > r.left && b.left < r.right; }).length;
    })()`);
    check('a branch sits right above the root', top >= 1, top + ' branches above it');
    await click(cdp, 'Photosynthesis');
    await press(cdp, 'ArrowUp');
    const up = await cdp.eval('(() => { const n = document.activeElement.closest(".node").node; return { id: n.id, angle: n.angle, grow: n.grow }; })()');
    check('Up from the root goes to the branch above it', up.grow === 'up', JSON.stringify(up));
    await press(cdp, 'ArrowRight', ['alt']);
    check('Alt+Right turns that branch 15° clockwise', ((await data()).view.around.angles || {})[up.id] === (up.angle + 15) % 360, JSON.stringify((await data()).view.around));
    const calvinAt = await centreOf('Calvin cycle');
    // An empty spot of the map on a ring round the root, well away from where the branch is.
    const freeSpot = await cdp.eval(`(() => {
      const [cx, cy] = ${JSON.stringify(rootAt)}, from = ${angleTo(calvinAt, rootAt)};
      for (const r of [290, 250, 330]) for (let k = 0; k < 36; k++) {
        const a = (from + 180 + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 10 + 360) % 360;
        if (Math.abs(((a - from + 540) % 360) - 180) < 60) continue;
        const x = cx + r * Math.sin(a * Math.PI / 180), y = cy - r * Math.cos(a * Math.PI / 180);
        if (x < 20 || y < 20 || x > innerWidth - 20 || y > innerHeight - 20) continue;
        const el = document.elementFromPoint(x, y);
        if (el && !el.closest('.node') && el.closest('#map')) return [Math.round(x), Math.round(y)];
      }
      return null;
    })()`);
    const hitNode = !freeSpot, dropAt = freeSpot || [rootAt[0] - 250, rootAt[1] + 140];
    check('an empty spot of the map to drop the branch on', !hitNode);
    await mouse(cdp, 'mousePressed', calvinAt);
    for (let i = 1; i <= 12; i++) {
      await mouse(cdp, 'mouseMoved', [calvinAt[0] + (dropAt[0] - calvinAt[0]) * i / 12, calvinAt[1] + (dropAt[1] - calvinAt[1]) * i / 12]);
      await wait(15);
    }
    await mouse(cdp, 'mouseReleased', dropAt);
    await wait(400);
    const calvinAngle = ((await data()).view.around.angles || {}).calvin;
    check('dragging a branch round the root turns it to where it was dropped', !hitNode && calvinAngle !== undefined &&
      turn(calvinAngle, angleTo(dropAt, rootAt)) <= 12, calvinAngle + ' vs ' + angleTo(dropAt, rootAt));
    check('it moves there with no overlaps', (await overlapsOnPage()) === 0 && turn(angleTo(await centreOf('Calvin cycle'), await centreOf('Photosynthesis')), calvinAngle) <= 25);
    await shot(cdp, 'around');
    await drag(cdp, 'Calvin cycle', 'Photosynthesis');
    check('dropping it on the root lets the layout place it again', !((await data()).view.around.angles || {}).calvin);
    const aroundText = await cdp.eval('docToMap.pageText()');
    fs.writeFileSync(around, aroundText, 'utf8');
    const savedAround = JSON.parse(python(path.join(SCRIPTS, 'read.py'), around, '--json'));
    check('the saved map keeps the layout and the pinned angle', savedAround.view.layout === 'around' && savedAround.view.around.angles[up.id] === (up.angle + 15) % 360);
    await open(cdp, around);
    check('it opens again in All around', (await cdp.eval('document.getElementById("layoutPick").value')) === 'around' && (await overlapsOnPage()) === 0);
    await pickLayout('sides');
    const sidesView = (await data()).view;
    check('Two sides again: the angle is kept for next time', !sidesView.layout && sidesView.around.angles[up.id] === (up.angle + 15) % 360);

    // Links: add one by picking on the map, change it, delete it; a suggestion; focus mode.
    const linksPage = path.join(tmp, 'links.map.html');
    python(path.join(SCRIPTS, 'build.py'), path.join(ROOT, 'examples', 'photosynthesis.outline.txt'), '-o', linksPage, '--keep-outline');
    await open(cdp, linksPage);
    const linkOf = async (from, to) => (await data()).links.find((l) => l.from === from && l.to === to);
    const field = (name) => `document.querySelector('[data-field="${name}"]')`;
    const setField = (name, value, ev = 'change') => cdp.eval(`(() => { const c = ${field(name)}; c.value = ${JSON.stringify(value)}; c.dispatchEvent(new Event('${ev}')); })()`);
    const pressField = async (name) => { await cdp.eval(`${field(name)}.click()`); await wait(300); };
    // What the link labels on the map say right now.
    const labelOf = () => cdp.eval(`[...document.querySelectorAll('#linkEdges text.xlabel')].map((t) => t.textContent)`);
    await click(cdp, 'Light reactions');
    await press(cdp, 'l');
    check('L opens the link form, and the map waits for a pick', (await h2()) === 'Link from “Light reactions”' &&
      await cdp.eval('document.getElementById("map").classList.contains("picking")'));
    await click(cdp, 'Temperature');
    await shot(cdp, 'link-form');
    check('clicking an item picks it, without selecting it', (await cdp.eval(`${field('link-to')}.value`)) === 'temperature' &&
      (await h2()) === 'Link from “Light reactions”');
    await setField('link-type', 'contradicts');
    await setField('link-label', 'more heat, more light?', 'input');
    await pressField('link-add');
    let made = await linkOf('light', 'temperature');
    check('Add makes the user’s link, with its type and label', made && made.origin === 'user' && made.type === 'contradicts' &&
      made.label === 'more heat, more light?' && /Linked “Light reactions” to “Temperature”/.test(await toastNow()), JSON.stringify(made));
    check('the linked item gets a ring, and the label shows', await cdp.eval(`[...document.querySelectorAll('.node.linked')].map((w) => w.node.raw.label).includes('Temperature')`) &&
      (await labelOf()).includes('≠ more heat, more light?'), JSON.stringify(await labelOf()));
    await click(cdp, 'Exam tip');
    check('away from it, only the ≠ mark of a contradiction shows', (await labelOf()).includes('≠') && !(await labelOf()).some((t) => t.includes('more heat')));
    // The pointer over a link shows its label.
    const mid = await cdp.eval(`(() => {
      const o = [...document.querySelectorAll('#linkEdges path.xhit')][1];
      const p = o.getPointAtLength(o.getTotalLength() / 2), m = o.getScreenCTM();
      return [p.x * m.a + p.y * m.c + m.e, p.x * m.b + p.y * m.d + m.f];
    })()`);
    await mouse(cdp, 'mouseMoved', mid, { buttons: 0 });
    await wait(200);
    check('the pointer over a link shows its label', (await labelOf()).includes('needs ATP and NADPH'), JSON.stringify(await labelOf()));
    await mouse(cdp, 'mouseMoved', [5, 5], { buttons: 0 });
    // Edit mode: label, direction, delete and undo.
    await click(cdp, 'Light reactions');
    await pressField('edit');
    await cdp.eval('document.getElementById("panel").scrollTop = 1e6');
    await shot(cdp, 'link-edit');
    await setField('link-label-' + made.id, 'heat');
    await pressField('link-reverse-' + made.id);
    made = (await data()).links.find((l) => l.id === made.id);
    check('Edit changes the label and turns the link round', made.label === 'heat' && made.from === 'temperature' && made.to === 'light', JSON.stringify(made));
    await pressField('link-delete-' + made.id);
    check('× deletes it, with Undo in the message', !(await data()).links.some((l) => l.id === made.id) && /Deleted the link/.test(await toastNow()));
    await cdp.eval('[...document.querySelectorAll("#toast button")].find((b) => b.textContent === "Undo").click()');
    await wait(300);
    check('Undo brings it back', (await data()).links.some((l) => l.id === made.id));
    await pressField('done');
    // Claude's suggestion: Accept, undo, Reject.
    await click(cdp, 'Temperature');
    check('a suggestion says it’s Claude’s, with Accept and Reject', /Suggested by Claude/.test(await panelText()));
    const sug = (await data()).links.find((l) => l.suggested);
    await pressField('accept-' + sug.id);
    const acc = (await data()).links.find((l) => l.id === sug.id);
    check('Accept makes it the user’s link', acc.origin === 'user' && !acc.suggested, JSON.stringify(acc));
    await press(cdp, 'z', ['ctrl']);
    await wait(300);
    await pressField('reject-' + sug.id);
    const rej = await data();
    check('Reject removes it and remembers it', !rej.links.some((l) => l.id === sug.id) &&
      JSON.stringify(rej.removedLinks) === JSON.stringify([{ from: 'temperature', to: 'rubisco', type: 'relates', suggested: true }]), JSON.stringify(rej.removedLinks));
    // Focus mode.
    await click(cdp, 'Calvin cycle');
    await press(cdp, 'f');
    await wait(400);
    const dimmed = () => cdp.eval(`[...document.querySelectorAll('.node')].filter((w) => !w.hidden && w.classList.contains('dim')).map((w) => w.node.raw.label)`);
    let dim = await dimmed();
    check('F focuses: the rest dims, and linked items unfold and stay lit', dim.includes('Exam tip') && !dim.includes('Reduction') &&
      !dim.includes('Rubisco') && !dim.includes('Stroma') && dim.includes('Thylakoids') && !(await cdp.eval(`[...document.querySelectorAll('.node')].find((w) => w.node.raw.label === 'Rubisco').hidden`)) &&
      /Focus on “Calvin cycle”/.test(await cdp.eval('document.getElementById("result").textContent')), JSON.stringify(dim));
    await shot(cdp, 'focus');
    await click(cdp, 'Exam tip');
    dim = await dimmed();
    check('focus follows the selection', !dim.includes('Exam tip') && dim.includes('Reduction'), JSON.stringify(dim));
    await press(cdp, 'Escape');
    await press(cdp, 'Escape');
    await wait(300);
    check('Esc on the board leaves focus mode', (await dimmed()).length === 0 && !(await cdp.eval('document.getElementById("result").textContent')));
    // What Claude gets, and the saved file.
    const linkText = await cdp.eval('docToMap.changes()');
    check('Copy for Claude lists the links added and removed', linkText.includes('Links added by the user:\n- #temperature "Temperature" -> #light "Light reactions" · contradicts · "heat"') &&
      linkText.includes('- #temperature "Temperature" -> #rubisco "Rubisco" · relates (Claude\'s suggestion)'), linkText);
    fs.writeFileSync(linksPage, await cdp.eval('docToMap.pageText()'), 'utf8');
    const linkOutline = python(path.join(SCRIPTS, 'read.py'), linksPage);
    const baseLinks = python(path.join(SCRIPTS, 'read.py'), linksPage, '--base');
    check('read.py shows the user’s link, and the base remembers the rejected suggestion',
      linkOutline.includes('-> #light contradicts user :: heat') && !baseLinks.includes('-> #light contradicts') &&
      baseLinks.includes('// suggestion rejected by the user: #temperature -> #rubisco relates'), linkOutline + '\n---\n' + baseLinks);
    await pickLayout('around');
    check('All around: every link has a path', await cdp.eval(`[...document.querySelectorAll('#linkEdges path.xlink')].every((p) => p.style.display === 'none' || /^M[-\\d.]+ [-\\d.]+ C/.test(p.getAttribute('d')))`));
    await shot(cdp, 'links-around');

    // Themes: Auto follows the system; a pick is kept by the browser, never in the file.
    await open(cdp, page);
    const pickTheme = async (t) => {
      await cdp.eval(`(() => { const s = document.getElementById('themePick'); s.value = ${JSON.stringify(t)}; s.dispatchEvent(new Event('change')); })()`);
      await wait(100);
    };
    const themeNow = () => cdp.eval('document.documentElement.dataset.theme');
    await pickTheme('auto');
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    await wait(100);
    const autoDark = await themeNow();
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
    await wait(100);
    check('Auto follows the system, dark then light', autoDark === 'dark' && (await themeNow()) === 'light', autoDark);
    await pickTheme('blueprint');
    const dirtyAfterTheme = await cdp.eval('docToMap.dirty()');
    await open(cdp, page);
    check('a picked theme stays after a reload, and never makes unsaved changes', !dirtyAfterTheme &&
      (await themeNow()) === 'blueprint' && (await cdp.eval('document.getElementById("themePick").value')) === 'blueprint');
    await pickTheme('auto');
    await cdp.send('Emulation.setEmulatedMedia', { features: [] });

    // Levels of detail.
    const shownDepths = () => cdp.eval('[...document.querySelectorAll(".node")].filter((w) => !w.hidden).map((w) => w.node.depth)');
    const level = async (k) => { await cdp.eval(`document.querySelector('#levels button[data-level="${k}"]').click()`); await wait(400); };
    await level(1);
    let depths = await shownDepths();
    check('Levels 1 shows the branches only, and says so', depths.length > 1 && Math.max(...depths) === 1 &&
      (await cdp.eval(`document.querySelector('#levels button[data-level="1"]').getAttribute('aria-pressed')`)) === 'true');
    await cdp.eval('document.getElementById("map").focus()');
    await press(cdp, '2');
    await wait(300);
    depths = await shownDepths();
    check('key 2 on the board shows two levels', Math.max(...depths) === 2, JSON.stringify(depths));
    await level('all');
    check('All shows everything', (await shownDepths()).length === (await data()).nodes.length);

    // Zoomed out: bars and names at screen size.
    const far = await cdp.eval(`(() => {
      const m = document.getElementById('map'), r = m.getBoundingClientRect();
      let z = 1;
      for (let i = 0; i < 40 && z >= 0.3; i++) {
        m.dispatchEvent(new WheelEvent('wheel', { deltaY: 120, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, bubbles: true, cancelable: true }));
        z = Number(getComputedStyle(m).getPropertyValue('--z'));
      }
      const item = [...document.querySelectorAll('.node.item')].find((w) => !w.hidden && w.node.raw.label === 'Reduction');
      const text = [...item.querySelectorAll('.sel > span')].pop();
      return { z, far: m.classList.contains('far'), visibility: getComputedStyle(text).visibility, title: item.querySelector('.sel').title,
        names: [...document.querySelectorAll('.farlabel')].filter((e) => !e.hidden).map((e) => e.textContent),
        size: getComputedStyle(document.querySelector('.farlabel:not(.root)')).fontSize };
    })()`);
    check('zoomed out, items turn into bars, with the label as a tooltip', far.far && far.visibility === 'hidden' && far.title === 'Reduction', JSON.stringify(far));
    check('and the names of the centre and the branches show at screen size', far.names.includes('Photosynthesis') &&
      far.names.length >= 4 && far.size === '15px', JSON.stringify(far));
    await shot(cdp, 'far');
    await click(cdp, 'Reduction');
    check('a click on a bar selects it', (await cdp.eval('document.querySelector("#panel h2").textContent')) === 'Reduction');
    // The names have one place each for the layout and the zoom: every one shows, none overlap,
    // and moving the board (a click that wobbles is a small drag) never switches one on or off.
    const farNames = () => cdp.eval(`(() => {
      const list = [...document.querySelectorAll('.farlabel')].map((e) => ({ t: e.textContent, on: !e.hidden, r: e.getBoundingClientRect() }));
      const on = list.filter((a) => a.on);
      let over = 0;
      on.forEach((a, i) => on.slice(i + 1).forEach((b) => { if (a.r.left < b.r.right && b.r.left < a.r.right && a.r.top < b.r.bottom && b.r.top < a.r.bottom) over++; }));
      return { all: list.length, on: on.length, over, key: list.map((a) => (a.on ? 1 : 0)).join(''), at: on.map((a) => [Math.round(a.r.left), Math.round(a.r.top)]) };
    })()`);
    const farZoom = (z) => cdp.eval(`(() => {
      const m = document.getElementById('map'), r = m.getBoundingClientRect();
      const z0 = Number(getComputedStyle(m).getPropertyValue('--z'));
      m.dispatchEvent(new WheelEvent('wheel', { deltaY: -Math.log(${z} / z0) / 0.0015, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, bubbles: true, cancelable: true }));
    })()`);
    let names = await farNames();
    check('every name shows and none overlap', names.all === 7 && names.on === 7 && names.over === 0, JSON.stringify(names));
    const corner = await cdp.eval(`(() => { const r = document.getElementById('map').getBoundingClientRect(); return [r.left + 6, r.top + 6]; })()`);
    await mouse(cdp, 'mousePressed', corner);
    const steps = [];
    for (let i = 5; i <= 14; i++) {
      await mouse(cdp, 'mouseMoved', [corner[0] + i, corner[1]]);
      steps.push(await farNames());
    }
    await mouse(cdp, 'mouseReleased', [corner[0] + 14, corner[1]]);
    check('moving the board 1px at a time, no name switches on or off and each moves with it',
      steps.every((s) => s.key === names.key && s.at.every((p, k) => p[0] - steps[0].at[k][0] === steps.indexOf(s) && p[1] === steps[0].at[k][1])),
      JSON.stringify(steps.map((s) => s.key + ' ' + s.at.map((p) => p[0]).join(','))));
    // Folding a level animates the branches; their names go with them and none blinks.
    const blinks = await cdp.eval(`new Promise((done) => {
      const frames = [], t0 = performance.now();
      document.querySelector('#levels button[data-level="1"]').click();
      const tick = () => {
        frames.push([...document.querySelectorAll('.farlabel')].map((e) => (e.hidden ? 0 : 1)).join(''));
        if (performance.now() - t0 < 400) requestAnimationFrame(tick);
        else done(frames.filter((f, i) => i && f !== frames[i - 1]).length);
      };
      requestAnimationFrame(tick);
    })`);
    check('folding while zoomed out, no name blinks', blinks === 0, blinks + ' changes');
    await farZoom(0.12);
    await wait(100);
    names = await farNames();
    check('folded and far out (12%), every name still shows and none overlap', names.on === 7 && names.over === 0, JSON.stringify(names));
    await shot(cdp, 'far-folded');
    await level('all');
    await cdp.eval('document.getElementById("zoomFit").click()');
    check('Fit brings the text back', !(await cdp.eval('document.getElementById("map").classList.contains("far")')) &&
      (await cdp.eval('document.querySelectorAll(".farlabel").length')) === 0);

    // Outline view: the same items as a list. The panel, the folds and search work the same.
    const view = (v) => cdp.eval(`document.querySelector('#viewPick button[data-view="${v}"]').click()`);
    const rows = () => cdp.eval('[...document.querySelectorAll(".o-sel")].map((b) => b.textContent)');
    await view('outline');
    await wait(300);
    const outlineState = await cdp.eval(`({ shown: !document.getElementById('outline').hidden, inert: document.getElementById('map').inert,
      rows: document.querySelectorAll('.o-sel').length, focus: document.activeElement.textContent, tools: getComputedStyle(document.getElementById('zoomFit')).display })`);
    check('Outline shows the items as a list, on the selected one, without the map and its tools', outlineState.shown && outlineState.inert &&
      outlineState.rows > 20 && outlineState.focus === 'Reduction' && outlineState.tools === 'none', JSON.stringify(outlineState));
    await press(cdp, 'ArrowDown');
    check('Down goes to the next item and shows it in the panel', (await h2()) === 'Regeneration' &&
      (await cdp.eval('document.activeElement.textContent')) === 'Regeneration');
    await cdp.eval('document.querySelector("[data-field=edit]").click()');
    await setField('label', 'Regenerating RuBP');
    await wait(200);
    check('an edit in the panel shows in the outline', (await rows()).includes('Regenerating RuBP'), JSON.stringify(await rows()));
    await cdp.eval('document.querySelector("[data-field=done]").click()');
    await cdp.eval('document.getElementById("undo").click()');
    await wait(200);
    await cdp.eval(`document.querySelector('.o-sel[data-id="${(await find('Regeneration')).id}"]').focus()`);
    await press(cdp, 'ArrowLeft');
    const rowsBefore = (await rows()).length;
    await press(cdp, 'ArrowLeft');
    check('Left goes to the parent, then folds it', (await h2()) === 'Calvin cycle' && (await rows()).length === rowsBefore - 3, rowsBefore + ' → ' + (await rows()).length);
    await press(cdp, 'ArrowRight');
    await cdp.eval('(() => { const q = document.getElementById("search"); q.value = "rubisco"; q.dispatchEvent(new Event("input")); })()');
    await wait(300);
    const found = await rows();
    check('search leaves the matches and the way to them', found.includes('TERMRubisco') && found.includes('Carbon fixation') && found.length <= 7, JSON.stringify(found));
    await cdp.eval('(() => { const q = document.getElementById("search"); q.value = ""; q.dispatchEvent(new Event("input")); })()');
    await shot(cdp, 'outline');
    await open(cdp, page);
    check('the outline is kept after a reload', !(await cdp.eval('document.getElementById("outline").hidden')));
    await view('map');
    await wait(300);
    check('Map brings the map back', !(await cdp.eval('document.getElementById("map").inert')) && (await cdp.eval('document.getElementById("outline").hidden')) &&
      (await overlapsOnPage()) === 0);

    // Print: the map as shown on a landscape page (every label, never bars), then the outline.
    const farBefore = await cdp.eval(`(() => {
      const m = document.getElementById('map'), r = m.getBoundingClientRect();
      for (let i = 0; i < 10; i++) m.dispatchEvent(new WheelEvent('wheel', { deltaY: 120, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, bubbles: true, cancelable: true }));
      window.__print = null;
      window.addEventListener('beforeprint', () => {
        window.__print = { far: m.classList.contains('far'), items: document.querySelectorAll('.print-outline .o-node').length };
      }, { once: true });
      return m.classList.contains('far');
    })()`);
    const zBefore = await cdp.eval('getComputedStyle(document.getElementById("map")).getPropertyValue("--z")');
    const pdf = Buffer.from((await cdp.send('Page.printToPDF', { printBackground: true, preferCSSPageSize: true })).data, 'base64').toString('latin1');
    const printed = await cdp.eval('window.__print');
    const boxes = [...pdf.matchAll(/\/MediaBox\s*\[\s*0 0 ([\d.]+) ([\d.]+)\s*\]/g)].map((m) => Number(m[1]) > Number(m[2]) ? 'landscape' : 'portrait');
    check('Print: every label, no bars, and the whole outline after the map', farBefore && printed && !printed.far &&
      printed.items === (await data()).nodes.length, JSON.stringify({ farBefore, printed }));
    check('the map page is landscape and the outline pages portrait', boxes.includes('landscape') && boxes.includes('portrait') && boxes.length >= 2, JSON.stringify(boxes));
    check('after printing, the view is back as it was', (await cdp.eval('getComputedStyle(document.getElementById("map")).getPropertyValue("--z")')) === zBefore &&
      !(await cdp.eval('!!document.querySelector(".print-outline")')));
    // The worksheet: Print's menu; the leaves blank and numbered, the answers instead of the outline.
    await cdp.eval('document.getElementById("print").click()');
    await wait(150);
    const printMenu = await cdp.eval(`({ items: [...document.querySelectorAll('#printMenu button')].map((b) => b.dataset.format), focus: document.activeElement.dataset.format })`);
    await cdp.eval(`window.print = () => { window.__printCalls = (window.__printCalls || 0) + 1; };
      window.addEventListener('beforeprint', () => {
        const blanks = [...document.querySelectorAll('.node.blank')];
        window.__sheet = { sheet: document.body.classList.contains('worksheet'), blanks: blanks.map((b) => b.dataset.blank + ' ' + b.node.raw.label),
          labelColour: blanks.length ? getComputedStyle(blanks[0].querySelector('.sel')).color : '',
          answers: [...document.querySelectorAll('.print-answers li')].map((li) => li.textContent), outline: !!document.querySelector('.print-outline') };
      }, { once: true });
      document.querySelector('#printMenu [data-format=worksheet]').click();`);
    await cdp.send('Emulation.setEmulatedMedia', { media: 'print' });
    await cdp.send('Page.printToPDF', { printBackground: true, preferCSSPageSize: true });
    await cdp.send('Emulation.setEmulatedMedia', { media: '' });
    const sheet = await cdp.eval('window.__sheet');
    check('Print offers the map or a worksheet', printMenu.items.join() === 'map,worksheet' && printMenu.focus === 'map' &&
      (await cdp.eval('window.__printCalls')) === 1, JSON.stringify(printMenu));
    check('the worksheet blanks and numbers the leaves, with the answers after the map', sheet && sheet.sheet && !sheet.outline &&
      sheet.blanks.length === 15 && sheet.blanks[0] === '1 Thylakoids' && sheet.answers.length === 15 && sheet.answers[0] === 'Thylakoids' &&
      /rgba\(0, 0, 0, 0\)|transparent/.test(sheet.labelColour), JSON.stringify(sheet));
    check('after the worksheet, the map is back as it was', !(await cdp.eval('document.querySelector(".node.blank") || document.body.classList.contains("worksheet") || document.querySelector(".print-answers")')));
    await cdp.eval('document.getElementById("zoomFit").click()');

    // An Italian map: the page speaks Italian, the preset too, and the saved file keeps the template.
    const itOutline = path.join(tmp, 'italian.outline.txt');
    fs.writeFileSync(itOutline, fs.readFileSync(path.join(ROOT, 'examples', 'photosynthesis.outline.txt'), 'utf8').replace('lang: en', 'lang: it'));
    const itPage = path.join(tmp, 'italian.map.html');
    python(path.join(SCRIPTS, 'build.py'), itOutline, '-o', itPage);
    await open(cdp, itPage);
    const words = await cdp.eval(`({ lang: document.documentElement.lang, save: document.getElementById('save').textContent,
      saveTip: document.getElementById('save').title, levels: document.querySelector('#levels .cap').textContent,
      views: [...document.querySelectorAll('#viewPick button')].map((b) => b.textContent).join('/'),
      search: document.getElementById('search').placeholder, badges: [...document.querySelectorAll('.node .badge')].map((b) => b.textContent),
      panel: document.querySelector('#panel .kicker').textContent })`);
    check('an Italian map speaks Italian: buttons, tips, the panel and the preset', words.lang === 'it' && words.save === 'Salva' &&
      words.saveTip === 'Salva (Ctrl+S)' && words.levels === 'Livelli' && words.views === 'Mappa/Schema' && words.search === 'Cerca nella mappa' &&
      words.badges.includes('NOTA') && words.panel === 'Panoramica', JSON.stringify(words));
    await click(cdp, 'Photosynthesis');
    await press(cdp, 'Delete');
    check('a refused edit says why in Italian', /Il centro non si può eliminare/.test(await toastNow()), await toastNow());
    const itSaved = await cdp.eval('docToMap.pageText()');
    check('the saved file keeps the template as it is', itSaved.includes('data-t="save">Save</button>') && !itSaved.includes('>Salva<'));

    // Export: the menu lists every format; each downloads a file named after the map.
    const downloads = path.join(tmp, 'downloads');
    fs.mkdirSync(downloads);
    await cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
    await cdp.eval('document.getElementById("export").click()');
    await wait(150);
    const menu = await cdp.eval(`({ open: !document.getElementById('exportMenu').hidden, expanded: document.getElementById('export').getAttribute('aria-expanded'),
      items: [...document.querySelectorAll('#exportMenu button')].map((b) => b.textContent), focus: document.activeElement.dataset.format || null })`);
    check('Export opens a menu of the formats, in Italian, on the first one', menu.open && menu.expanded === 'true' && menu.items.length === 6 &&
      menu.items[0].startsWith('Markdown') && menu.items[1].includes('app di schemi') && menu.focus === 'markdown', JSON.stringify(menu));
    await shot(cdp, 'export-menu');
    await press(cdp, 'Escape');
    check('Esc closes the menu', await cdp.eval('document.getElementById("exportMenu").hidden'));
    const exported = {};
    for (const f of ['markdown', 'opml', 'canvas', 'mermaid', 'anki', 'json']) {
      await cdp.eval('document.getElementById("export").click()');
      await wait(100);
      await cdp.eval(`document.querySelector('#exportMenu [data-format="${f}"]').click()`);
      await wait(250);
      exported[f] = await cdp.eval('docToMap.lastExport()');
    }
    for (let i = 0; i < 30 && fs.readdirSync(downloads).filter((n) => !n.endsWith('.crdownload')).length < 6; i++) await wait(100);
    const files = fs.readdirSync(downloads).sort();
    check('each format downloads a file named after the map', JSON.stringify(files) ===
      JSON.stringify(['italian.anki.txt', 'italian.canvas', 'italian.json', 'italian.md', 'italian.mermaid.md', 'italian.opml']), JSON.stringify(files));
    const ankiLines = exported.anki.text.split('\n');
    check('the Anki file has Anki’s headers and every card, Claude’s questions too', ankiLines[0] === '#separator:tab' &&
      ankiLines.includes('#deck:Photosynthesis') &&
      ankiLines.some((l) => l.startsWith('<small>Photosynthesis</small><br>Where does the Calvin cycle happen?\tIn the stroma')) &&
      ankiLines.filter((l) => /\tdtm-[^\t]+$/.test(l)).length === 32, ankiLines.slice(0, 9).join('\n'));
    const canvasOut = JSON.parse(exported.canvas.text);
    check('the exports hold the map, in the map’s words', exported.markdown.text.startsWith('# Photosynthesis') &&
      /<outline text="Light reactions"/.test(exported.opml.text) && /mindmap\n {2}root\(\(Photosynthesis\)\)/.test(exported.mermaid.text) &&
      JSON.parse(exported.json.text).meta.title === 'Photosynthesis' && canvasOut.nodes.length === (await cdp.eval('docToMap.data().nodes.length')) &&
      canvasOut.nodes.filter((n) => /^#[0-9a-f]{6}$/.test(n.color || '')).length === canvasOut.nodes.length - 1 &&
      canvasOut.edges.some((e) => /^(è collegato a|dipende da)/.test(e.label || '')) && /Scaricato italian\.json/.test(await toastNow()),
      JSON.stringify(canvasOut.edges.filter((e) => e.label).map((e) => e.label)) + ' ' + (await toastNow()));
    const mermaidOutline = path.join(tmp, 'it-mermaid.outline.txt');
    fs.writeFileSync(mermaidOutline, fs.readFileSync(path.join(ROOT, 'examples', 'photosynthesis.outline.txt'), 'utf8').replace('lang: en', 'lang: it'));
    python(path.join(SCRIPTS, 'build.py'), mermaidOutline, '--mermaid', '--keep-outline');
    check('the Mermaid export is the same as build.py --mermaid',
      exported.mermaid.text === fs.readFileSync(path.join(tmp, 'it-mermaid.mermaid.md'), 'utf8'));
    check('exporting changes nothing in the map', !(await cdp.eval('docToMap.dirty()')));

    // The Preset menu in the root's panel: another preset clears the kinds it lacks; Undo brings them back.
    const presetState = () => cdp.eval(`({ id: docToMap.data().preset.id, was: docToMap.data().meta.presetWas || null,
      pick: (document.querySelector('#panel .preset-pick') || {}).textContent || null,
      value: (document.querySelector('#panel .preset-pick select') || {}).value || null,
      terms: docToMap.data().nodes.filter((n) => n.kind === 'term').length })`);
    const presetBefore = await presetState();
    await cdp.eval(`(() => { const s = document.querySelector('#panel .preset-pick select'); s.value = 'meeting'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await wait(300);
    const presetAfter = await presetState();
    check('the root’s panel has the Preset menu, in Italian', presetBefore.pick && presetBefore.pick.startsWith('Tipo di mappa') &&
      presetBefore.value === 'generic' && presetBefore.terms > 0, JSON.stringify(presetBefore));
    check('another preset clears the kinds it lacks, and says so', presetAfter.id === 'meeting' && presetAfter.was === 'generic' &&
      presetAfter.terms === 0 && presetAfter.value === 'meeting' && /Tipo di mappa: Riunione\. Tolti \d+ tipi e stati/.test(await toastNow()),
      JSON.stringify(presetAfter) + ' ' + (await toastNow()));
    const presetSaved = path.join(tmp, 'preset.map.html');
    fs.writeFileSync(presetSaved, await cdp.eval('docToMap.pageText()'), 'utf8');
    check('the saved page keeps the presets and reads back with the new preset', fs.readFileSync(presetSaved, 'utf8').includes('id="dtm-presets"') &&
      /^preset: meeting$/m.test(python(path.join(SCRIPTS, 'read.py'), presetSaved)) &&
      python(path.join(SCRIPTS, 'read.py'), presetSaved, '--changes').includes('- from generic to meeting'));
    await press(cdp, 'z', ['ctrl']);
    await wait(300);
    const presetUndone = await presetState();
    check('Undo brings the preset and the kinds back', presetUndone.id === 'generic' && presetUndone.terms === presetBefore.terms &&
      !presetUndone.was, JSON.stringify(presetUndone));
    const oldPage = path.join(tmp, 'old.map.html');
    fs.writeFileSync(oldPage, fs.readFileSync(itPage, 'utf8').replace(/<script type="application\/json" id="dtm-presets">.*?<\/script>\n/s, ''));
    await open(cdp, oldPage);
    await click(cdp, 'Photosynthesis');
    const oldState = await cdp.eval(`({ pick: !!document.querySelector('#panel .preset-pick'), block: !!document.getElementById('dtm-presets'),
      saved: docToMap.pageText().includes('id="dtm-presets"'), url: location.pathname.split('/').pop() })`);
    check('a map built before the presets were embedded shows no Preset menu', !oldState.pick && !oldState.block && !oldState.saved, JSON.stringify(oldState));

    // Study mode on a study-preset map: one card at a time, statuses and study data, one undo step.
    const studyOutline = path.join(tmp, 'study.outline.txt');
    fs.writeFileSync(studyOutline, fs.readFileSync(path.join(ROOT, 'examples', 'photosynthesis.outline.txt'), 'utf8').replace('lang: en', 'lang: en\npreset: study'));
    const studyPage = path.join(tmp, 'study.map.html');
    python(path.join(SCRIPTS, 'build.py'), studyOutline, '-o', studyPage);
    await open(cdp, studyPage);
    await click(cdp, 'Light reactions');
    const quizBox = await cdp.eval(`({ head: (document.querySelector('#panel .quiz h3') || {}).textContent,
      qs: [...document.querySelectorAll('#panel .quiz summary')].map((x) => x.textContent),
      open: [...document.querySelectorAll('#panel .quiz details')].some((d) => d.open) })`);
    check('the panel shows Claude’s questions under Check yourself, answers folded', quizBox.head === 'Check yourself' &&
      quizBox.qs.length === 1 && quizBox.qs[0] === 'What do the light reactions make?' && !quizBox.open, JSON.stringify(quizBox));
    const card = () => cdp.eval(`({ on: document.querySelector('.app').classList.contains('study-on'), hidden: document.getElementById('study').hidden,
      prog: (document.querySelector('.sprog') || {}).textContent, front: (document.querySelector('.sfront') || {}).textContent,
      path: (document.querySelector('.spath') || {}).textContent || '', by: !!document.querySelector('.sby'),
      back: (document.querySelector('.sback') || {}).textContent || null, panel: getComputedStyle(document.getElementById('panel')).display,
      buttons: [...document.querySelectorAll('.sbtns button')].map((b) => b.dataset.field) })`);
    const total = await cdp.eval('Study.items(docToMap.data(), null).length');
    await cdp.eval('document.getElementById("studyBtn").click()');
    await wait(200);
    const c1 = await card();
    check('Study shows one card in place of the board and the panel', c1.on && !c1.hidden && c1.panel === 'none' &&
      c1.prog === '1 / ' + total && c1.front === 'Where it happens' && c1.path === 'Photosynthesis' && c1.back === null &&
      c1.buttons.join() === 'check-answer,show-answer' && (await cdp.eval('document.activeElement.dataset.field')) === 'typed', JSON.stringify(c1));
    await shot(cdp, 'study-card');
    await press(cdp, 'Enter');
    const c1b = await card();
    check('Enter in an empty box shows the answer, with Not yet, Partly and Knew it', c1b.back === 'Mostly in leaf cells.' &&
      c1b.buttons.join() === 'not-yet,partly,knew-it', JSON.stringify(c1b));
    await press(cdp, '3');
    const c2 = await card();
    // A typed answer: Enter checks it against the map's answer and suggests a result.
    await type(cdp, 'organelles for photosynthesis');
    await press(cdp, 'Enter');
    const typedCard = await cdp.eval(`({ mine: (document.querySelector('.styped p') || {}).textContent,
      count: (document.querySelector('.scount') || {}).textContent, found: [...document.querySelectorAll('.sterm.found')].map((x) => x.textContent),
      missed: [...document.querySelectorAll('.sterm.missed')].map((x) => x.textContent), suggest: (document.querySelector('.ssuggest') || {}).textContent,
      marked: (document.querySelector('.sbtns .suggested') || {}).dataset?.field, focus: document.activeElement.dataset.field })`);
    check('Check shows your answer beside the map’s, the key terms found and missed, and the suggested result',
      typedCard.mine === 'organelles for photosynthesis' && typedCard.count === '2 of 3 key terms' &&
      typedCard.found.join() === '✓ organelles,✓ photosynthesis' && typedCard.missed.join() === 'happens' &&
      /The check suggests: Partly/.test(typedCard.suggest) && typedCard.marked === 'partly' && typedCard.focus === 'partly', JSON.stringify(typedCard));
    await shot(cdp, 'study-answer');
    await press(cdp, '1');
    await type(cdp, 'stacked membranes that hold chlorophyll, where the light reactions happen');
    await press(cdp, 'Enter');
    await press(cdp, '2');
    const studied = await cdp.eval(`(() => { const d = docToMap.data(), by = (l) => d.nodes.find((n) => n.label === l);
      const a = by('Where it happens'), b = by('Chloroplasts'), c = by('Thylakoids');
      return { a: [a.status, (a.edited || []).join(), d.study[a.id]], b: [b.status, d.study[b.id]], c: [c.status, d.study[c.id]], answers: d.answers }; })()`);
    check('Knew it, Not yet and Partly set Understood, To review and Unsure, and record the answers', c2.prog === '2 / ' + total &&
      c2.front === 'Chloroplasts' && studied.a[0] === 'understood' && studied.a[1] === 'status' && studied.a[2].seen === 1 &&
      studied.a[2].knew === 1 && studied.a[2].ok === true && /^\d{4}-\d\d-\d\d$/.test(studied.a[2].last) &&
      studied.b[0] === 'review' && studied.b[1].ok === false && studied.b[1].knew === 0 &&
      studied.c[0] === 'unsure' && studied.c[1].half === true && studied.c[1].partly === 1, JSON.stringify({ c2, studied }));
    check('the typed answers are kept for Claude, with your result and the check', studied.answers.length === 2 &&
      studied.answers[0].typed === 'organelles for photosynthesis' && studied.answers[0].said === 'not' && studied.answers[0].card === 't' &&
      studied.answers[0].front === 'Chloroplasts' && studied.answers[0].check.join() === '2,3' && studied.answers[1].said === 'partly', JSON.stringify(studied.answers));
    await press(cdp, 'z', ['ctrl']);
    check('Ctrl+Z does nothing in the middle of a session', (await cdp.eval('docToMap.data().nodes.find((n) => n.label === "Chloroplasts").status')) === 'review');
    await press(cdp, 'Escape');
    const after = await card();
    check('Esc ends the session: the board and the panel are back', !after.on && after.hidden && after.panel !== 'none' &&
      !(await cdp.eval('document.getElementById("map").inert')), JSON.stringify(after));
    await press(cdp, 'z', ['ctrl']);
    await wait(200);
    const undone = await cdp.eval(`(() => { const d = docToMap.data(); return { statuses: d.nodes.filter((n) => n.status).length, study: Object.keys(d.study || {}).length, answers: (d.answers || []).length }; })()`);
    check('one Undo takes back the whole session', undone.statuses === 0 && undone.study === 0 && undone.answers === 0, JSON.stringify(undone));
    await click(cdp, 'Calvin cycle');
    await cdp.eval('document.querySelector("#panel [data-field=study]").click()');
    await wait(200);
    const c3 = await card();
    check('Study this studies the item and what’s inside it, Claude’s questions first', c3.prog === '1 / 4' &&
      c3.front === 'Where does the Calvin cycle happen?' && c3.by && c3.path === 'Photosynthesis', JSON.stringify(c3));
    for (const k of ['3', '1', '3', '1']) { await press(cdp, 'Enter'); await press(cdp, k); }
    const end = await card();
    const endText = await cdp.eval('document.querySelector(".scard").textContent');
    check('the end says how it went, and offers the ones not known', /4 cards: 2 knew it, 0 partly, 2 not yet\./.test(endText) &&
      end.buttons.join() === 'study-again,close-study' && /Save the map to keep what you studied/.test(endText), endText);
    await cdp.eval('document.querySelector("[data-field=study-again]").click()');
    await wait(200);
    const again = await card();
    check('Study the 2 again starts a session of those two', again.prog === '1 / 2' && again.front === 'Carbon fixation', JSON.stringify(again));
    await press(cdp, 'Escape');
    const next = await cdp.eval('Study.pick(docToMap.data(), docToMap.data().nodes.find((n) => n.label === "Calvin cycle").id).front');
    check('next time the item shows its next card', next === 'What does it take from the light reactions?', next);
    const studySaved = path.join(tmp, 'studied.map.html');
    fs.writeFileSync(studySaved, await cdp.eval('docToMap.pageText()'), 'utf8');
    const studyRead = python(path.join(SCRIPTS, 'read.py'), studySaved);
    check('the saved map keeps the statuses and reads back', /- Calvin cycle \{[^}]*status=understood/.test(studyRead) &&
      /- Carbon fixation \{[^}]*status=review/.test(studyRead) && /\? What does Rubisco do\? :: /.test(studyRead), studyRead.slice(0, 400));
    // On a map with another preset, studying keeps the statuses.
    await open(cdp, page);
    await cdp.eval('document.getElementById("studyBtn").click()');
    await wait(150);
    await press(cdp, 'Enter');
    await press(cdp, '3');
    await press(cdp, 'Escape');
    const generic = await cdp.eval(`(() => { const d = docToMap.data(); return { statuses: d.nodes.filter((n) => n.status).map((n) => n.status), study: Object.values(d.study || {}) }; })()`);
    const genericBefore = (JSON.parse(python(path.join(SCRIPTS, 'read.py'), page, '--json')).nodes || []).filter((n) => n.status).map((n) => n.status);
    check('on a generic map studying records the answer but keeps the statuses', JSON.stringify(generic.statuses) === JSON.stringify(genericBefore) &&
      generic.study.length === 1 && generic.study[0].ok === true, JSON.stringify({ generic, genericBefore }));
    await press(cdp, 'z', ['ctrl']);

    // Claude grades the typed answers (/doc-to-map study): read.py --answers lists them, grade.py
    // adds the grades, and the page says so, shows the notes in the panel and on the card.
    await open(cdp, studyPage);
    const studyStroma = async () => {
      await cdp.eval('location.hash = "stroma"');
      await wait(300);
      await cdp.eval('document.querySelector("#panel [data-field=study]").click()');
      await wait(150);
    };
    await studyStroma();
    await type(cdp, 'the fluid around the thylakoids');
    await press(cdp, 'Enter');
    await press(cdp, '2');
    const waitingText = await cdp.eval('document.querySelector(".scard").textContent');
    await press(cdp, 'Escape');
    const toGrade = path.join(tmp, 'tograde.map.html');
    fs.writeFileSync(toGrade, await cdp.eval('docToMap.pageText()'), 'utf8');
    const listed = python(path.join(SCRIPTS, 'read.py'), toGrade, '--answers');
    check('read.py --answers lists the typed answer with the map’s answer', /@t1 · .* · on: Photosynthesis › Where it happens › Chloroplasts › Stroma/.test(listed) &&
      /the map says: The fluid around the thylakoids\./.test(listed) && /typed: "the fluid around the thylakoids"/.test(listed) && /the user said: partly/.test(listed), listed);
    const grades = path.join(tmp, 'tograde.grades.txt');
    fs.writeFileSync(grades, '@t1 knew :: Right: the fluid around the thylakoids.\n', 'utf8');
    const graded = python(path.join(SCRIPTS, 'grade.py'), toGrade, grades);
    check('grade.py adds the grade and says what changed', /Graded 1 of 1 answers in tograde\.map\.html: 1 knew it, 0 partly, 0 not yet\./.test(graded) &&
      /the user said partly, Claude knew it/.test(graded), graded);
    await open(cdp, toGrade);
    const gradedMsg = await cdp.eval('document.getElementById("toast").textContent');
    check('the page says what Claude graded', /Claude graded 1 of your answers: 1 knew it, 0 partly, 0 not yet\./.test(gradedMsg), gradedMsg);
    const gradedData = await cdp.eval(`(() => { const d = docToMap.data(), n = d.nodes.find((x) => x.label === 'Stroma'); return { status: n.status, rec: d.study[n.id] }; })()`);
    check('Claude’s grade counts: the item is Understood', gradedData.status === 'understood' && gradedData.rec.ok === true && !gradedData.rec.half, JSON.stringify(gradedData));
    await cdp.eval('location.hash = "stroma"');
    await wait(300);
    const answersPanel = await cdp.eval(`({ head: (document.querySelector('#panel .answers h3') || {}).textContent,
      grade: (document.querySelector('#panel .answers .a-grade') || {}).textContent, meta: (document.querySelector('#panel .answers .a-meta') || {}).textContent })`);
    check('the panel lists your answers with Claude’s note', answersPanel.head === 'Your answers' &&
      answersPanel.grade === 'Claude: Knew it. Right: the fluid around the thylakoids.' && /you said partly/.test(answersPanel.meta), JSON.stringify(answersPanel));
    await cdp.eval('document.querySelector("#panel [data-field=study]").click()');
    await wait(150);
    await press(cdp, 'Enter');
    const onCard = await cdp.eval('(document.querySelector(".sclaude") || {}).textContent');
    check('the card shows Claude’s note on your last answer', onCard === 'Claude on your last answer: Knew it. Right: the fluid around the thylakoids.', onCard);
    await press(cdp, 'Escape');
    check('before grading, the end of a session says the answers wait for Claude', /1 answer is kept for Claude/.test(waitingText), waitingText);

    // Study is switched off unless the address has ?study: no button, no Study this, no answers,
    // no graded message, no help entry; the map's study data stays as it is.
    await open(cdp, toGrade, { study: false });
    const offMsg = await cdp.eval('document.getElementById("toast").textContent');
    await cdp.eval('location.hash = "stroma"');
    await wait(300);
    await cdp.eval('document.getElementById("help").click()');
    await wait(150);
    const off = await cdp.eval(`({ btn: document.getElementById('studyBtn').getClientRects().length, field: !!document.querySelector('#panel [data-field=study]'),
      answers: !!document.querySelector('#panel .answers'), help: [...document.querySelectorAll('dt')].some((d) => d.textContent === 'Study'),
      kept: !!docToMap.data().study, page: docToMap.pageText().includes('id="studyBtn"') })`);
    check('without ?study, Study is hidden: no button, Study this, answers, graded message or help entry; its data and the saved button stay',
      off.btn === 0 && !off.field && !off.answers && !off.help && !/Claude graded/.test(offMsg) && off.kept && off.page, JSON.stringify(Object.assign({ offMsg }, off)));
    await open(cdp, toGrade);

    // Present: full screen without the tools, one step at a time; the map isn't changed.
    await click(cdp, 'Photosynthesis');
    await cdp.eval('document.getElementById("map").focus()');
    await press(cdp, 'p');
    await wait(500);
    const pres = () => cdp.eval(`({ on: document.querySelector('.app').classList.contains('present-on'), cap: !document.getElementById('caption').hidden,
      title: (document.querySelector('.caption h2') || {}).textContent, count: (document.querySelector('.pcount') || {}).textContent,
      tools: document.querySelector('.tools').getClientRects().length, panel: getComputedStyle(document.getElementById('panel')).display,
      dim: [...document.querySelectorAll('.node.dim')].map((n) => n.node.raw.label), nodes: docToMap.data().nodes.length,
      shown: [...document.querySelectorAll('.node')].filter((n) => !n.hidden).length })`);
    const p1 = await pres();
    check('P presents: no tools or panel, the centre first, with its caption', p1.on && p1.cap && p1.tools === 0 && p1.panel === 'none' &&
      p1.title === 'Photosynthesis' && p1.count === '1 / ' + p1.shown && p1.dim.length === 0, JSON.stringify(p1));
    await shot(cdp, 'present-centre');
    await press(cdp, 'ArrowRight');
    await wait(500);
    const p2 = await pres();
    check('→ goes to the next item in outline order and dims the rest', p2.title === 'Where it happens' && p2.count === '2 / ' + p1.shown &&
      p2.dim.includes('Calvin cycle') && !p2.dim.includes('Where it happens') && !p2.dim.includes('Photosynthesis'), JSON.stringify(p2));
    await shot(cdp, 'present-step');
    await press(cdp, 'Tab');
    await press(cdp, 'Delete');
    await press(cdp, 'End');
    const p3 = await pres();
    await press(cdp, 'Home');
    await wait(600); // the board glides to each step: click where it ends
    const p4 = await pres();
    await click(cdp, 'Calvin cycle');
    const p5 = await pres();
    check('End, Home and a click go to that step; editing keys do nothing', p3.count === p1.shown + ' / ' + p1.shown && p4.title === 'Photosynthesis' &&
      p5.title === 'Calvin cycle' && p5.nodes === p1.nodes && !(await cdp.eval('docToMap.dirty()')), JSON.stringify({ p3, p4, p5 }));
    // A long caption scrolls under the wheel, with its buttons in view; the map keeps its zoom.
    await wait(600);
    const capAt = await cdp.eval(`(() => { const c = document.getElementById('caption');
      const b = c.querySelector('.pbody'); for (let i = 0; i < 30; i++) b.append(Object.assign(document.createElement('p'), { textContent: 'Line ' + i }));
      const r = c.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
    const zoomBefore = await cdp.eval(`document.querySelector('.stage').style.transform`);
    await mouse(cdp, 'mouseWheel', capAt, { deltaX: 0, deltaY: 400, buttons: 0 });
    await wait(300);
    const capScroll = await cdp.eval(`(() => { const c = document.getElementById('caption'), bar = c.querySelector('.pbar').getBoundingClientRect(), r = c.getBoundingClientRect();
      return { top: c.scrollTop, barIn: bar.top >= r.top - 1 && bar.bottom <= r.bottom + 1, zoom: document.querySelector('.stage').style.transform }; })()`);
    check('the wheel scrolls a long caption, keeps its buttons in view and leaves the map', capScroll.top > 0 && capScroll.barIn && capScroll.zoom === zoomBefore,
      JSON.stringify(Object.assign({ zoomBefore }, capScroll)));
    await press(cdp, 'ArrowLeft');
    check('the next step starts at the top of its caption', (await cdp.eval(`document.getElementById('caption').scrollTop`)) === 0);
    await press(cdp, 'Escape');
    await wait(300);
    const p6 = await pres();
    check('Esc ends it: the tools are back and nothing is dimmed', !p6.on && !p6.cap && p6.tools > 0 && p6.dim.length === 0 &&
      !(await cdp.eval('docToMap.dirty()')), JSON.stringify(p6));

    // Ask Claude: the form (A), a quick request, the mark on the item, Copy for Claude; then ask.py's answers.
    await open(cdp, page);
    await click(cdp, 'Calvin cycle');
    await press(cdp, 'a');
    await wait(100);
    const askForm = await cdp.eval(`(() => { const t = document.querySelector('[data-field="ask-text"]');
      return { focus: document.activeElement === t, quick: [...document.querySelectorAll('.askform .chips button')].map((b) => b.textContent) }; })()`);
    check('A opens Ask Claude in the panel, with the quick requests', askForm.focus && askForm.quick.length === 4, JSON.stringify(askForm));
    await shot(cdp, 'ask-form');
    await cdp.eval(`document.querySelector('[data-field="ask-example"]').click()`);
    await press(cdp, 'Enter');
    await wait(100);
    const asked = await cdp.eval(`(() => { const d = docToMap.data();
      const w = [...document.querySelectorAll('.node')].find((x) => x.node && x.node.raw.label === 'Calvin cycle');
      return { inbox: d.inbox, mark: !!w.querySelector('.askmark'), list: [...document.querySelectorAll('.asks li')].map((li) => li.firstChild.textContent),
        dirty: docToMap.dirty() }; })()`);
    check('a quick request goes in the inbox, with a mark on the item and a line in the panel', asked.inbox.length === 1 &&
      asked.inbox[0].ask === 'Give an example.' && asked.mark && asked.list[0] === 'Give an example.' && asked.dirty, JSON.stringify(asked));
    check('Copy for Claude lists the request', (await cdp.eval('docToMap.changes()'))
      .includes('Requests to Claude (answer them with /doc-to-map ask):\n- @a1 on #calvin "Calvin cycle": "Give an example."'));
    await click(cdp, 'Light reactions');
    await press(cdp, 'a');
    await type(cdp, 'Why is it slow?');
    await press(cdp, 'Enter');
    await click(cdp, 'Calvin cycle');
    await cdp.eval(`document.querySelector('[data-field="ask-remove"]').click()`);
    await wait(100);
    const askLeft = await cdp.eval('docToMap.data().inbox.map((x) => x.id + " " + x.ask)');
    check('× takes a request back', JSON.stringify(askLeft) === JSON.stringify(['a2 Why is it slow?']), JSON.stringify(askLeft));
    const askSaved = path.join(tmp, 'asked.map.html'), answersFile = path.join(tmp, 'asked.answers.txt');
    fs.writeFileSync(askSaved, await cdp.eval('docToMap.pageText()'), 'utf8');
    fs.writeFileSync(answersFile, "@a2\n- Slow on purpose? :: The notes don't say.\n  - It also grabs O2\n", 'utf8');
    const askOut = python(path.join(SCRIPTS, 'ask.py'), askSaved, answersFile);
    await cdp.eval('localStorage.clear()');
    await open(cdp, askSaved);
    const answered = await cdp.eval(`(() => ({ groups: [...document.querySelectorAll('#panel h3')].map((h) => h.textContent),
      tags: [...document.querySelectorAll('.ctag.answer')].map((t) => t.closest('.node').node.raw.label), inbox: docToMap.data().inbox.length }))()`);
    check('after ask.py the page opens on Claude’s answers, tagged Answer on the map', answered.groups.includes('Claude’s answers') &&
      JSON.stringify(answered.tags) === '["Slow on purpose?"]' && answered.inbox === 0, JSON.stringify(answered) + '\n' + askOut);
    await shot(cdp, 'answers');
    await click(cdp, 'Slow on purpose?');
    const answerPanel = await cdp.eval(`({ text: document.getElementById('panel').textContent,
      dashed: [...document.querySelectorAll('.node')].find((x) => x.node && x.node.raw.label === 'Slow on purpose?').classList.contains('by-claude') })`);
    check('an answer is dashed as Claude’s, and its panel says what it answers', answerPanel.dashed &&
      answerPanel.text.includes('Claude’s answer to “Why is it slow?”'), answerPanel.text.slice(0, 300));
    await cdp.eval('document.getElementById("changes").click()');
    await cdp.eval(`document.querySelector('[data-field="mark-seen"]').click()`);
    await wait(100);
    const seenNow = await cdp.eval(`({ answered: docToMap.data().answered || null, tags: document.querySelectorAll('.ctag.answer').length,
      button: document.getElementById('changes').hidden })`);
    check('Mark all as seen clears the answers and their tags', seenNow.answered === null && seenNow.tags === 0 && seenNow.button, JSON.stringify(seenNow));

    // The other layouts: each one's shape, every line drawn, no overlaps; keys, offsets of its own, saving.
    const shapes = path.join(tmp, 'shapes.map.html');
    python(path.join(SCRIPTS, 'build.py'), path.join(ROOT, 'examples', 'photosynthesis.outline.txt'), '-o', shapes, '--keep-outline');
    await cdp.eval('localStorage.clear()');
    await open(cdp, shapes);
    await cdp.eval('document.querySelector("#levels button[data-level=all]").click()');
    await wait(300);
    for (const mode of ['tree', 'org', 'timeline', 'fishbone']) {
      await pickLayout(mode);
      await wait(300);
      const shape = await cdp.eval(`(() => {
        const ns = [...document.querySelectorAll('.node')].filter((w) => !w.hidden).map((w) => w.node);
        const r = ns.find((n) => n.depth === 0), b = ns.filter((n) => n.depth === 1);
        const paths = [...document.querySelectorAll('path.tree')].filter((p) => p.style.display !== 'none' && /^M/.test(p.getAttribute('d') || ''));
        return { layout: docToMap.data().view.layout, paths: paths.length, shown: ns.length,
          right: b.every((n) => n.cx >= r.cx + r.w), below: b.every((n) => n.cy - n.h / 2 > r.cy + r.h / 2),
          head: b.every((n) => n.cx + n.w <= r.cx), sides: b.map((n) => Math.sign(n.cy - r.cy)) }; })()`);
      const turns = shape.sides.every((sgn, i) => sgn === (i % 2 ? 1 : -1));
      const ok = { tree: shape.right, org: shape.below, timeline: shape.right && turns, fishbone: shape.head && turns }[mode];
      const over = await overlapsOnPage();
      check(mode + ': its shape, every line drawn, no overlaps', shape.layout === mode && ok && shape.paths === shape.shown - 1 && over === 0,
        JSON.stringify(shape) + ' overlaps ' + over);
      await shot(cdp, 'layout-' + mode);
    }
    await pickLayout('org');
    await click(cdp, 'Photosynthesis');
    await press(cdp, 'ArrowDown');
    const orgKey1 = await cdp.eval('document.activeElement.closest(".node").node.depth');
    await press(cdp, 'ArrowDown');
    const orgKey2 = await cdp.eval('document.activeElement.closest(".node").node.depth');
    await press(cdp, 'ArrowUp');
    const orgKey3 = await cdp.eval('document.activeElement.closest(".node").node.depth');
    check('Org chart: Down goes from the root to a branch and into it, Up comes back', orgKey1 === 1 && orgKey2 === 2 && orgKey3 === 1,
      [orgKey1, orgKey2, orgKey3].join(' '));
    const tipAt = await centreOf('Exam tip');
    await mouse(cdp, 'mousePressed', tipAt);
    for (let i = 1; i <= 8; i++) { await mouse(cdp, 'mouseMoved', [tipAt[0] + i * 10, tipAt[1] + i * 3]); await wait(15); }
    await mouse(cdp, 'mouseReleased', [tipAt[0] + 80, tipAt[1] + 24]);
    await wait(400);
    const orgView = (await data()).view;
    check('Org chart: a drag on the board is kept in its own offsets', !!(orgView.org && orgView.org.positions && orgView.org.positions['exam-tip']) &&
      !(orgView.positions && orgView.positions['exam-tip']), JSON.stringify(orgView));
    await cdp.eval('document.getElementById("resetLayout").click()');
    await wait(300);
    check('Reset layout clears the org chart’s offsets', !(await data()).view.org, JSON.stringify((await data()).view));
    await pickLayout('timeline');
    const shapesSaved = path.join(tmp, 'shapes-saved.map.html');
    fs.writeFileSync(shapesSaved, await cdp.eval('docToMap.pageText()'), 'utf8');
    check('the saved map keeps its layout', /\nlayout: timeline\n/.test(python(path.join(SCRIPTS, 'read.py'), shapesSaved).replace(/\r\n/g, '\n')));

    // The library: a card per map, one search across them, and a result opens its map at the item.
    const libDir = path.join(tmp, 'library');
    fs.mkdirSync(path.join(libDir, 'week 2'), { recursive: true });
    python(path.join(SCRIPTS, 'build.py'), path.join(ROOT, 'examples', 'photosynthesis.outline.txt'), '-o', path.join(libDir, 'photosynthesis.map.html'), '--keep-outline');
    fs.writeFileSync(path.join(libDir, 'week 2', 'cells.outline.txt'), 'title: Cells\n---\n- Cells\n  - ATP synthase {#synth} :: Makes ATP in the mitochondria.\n  - Stroma\n', 'utf8');
    python(path.join(SCRIPTS, 'build.py'), path.join(libDir, 'week 2', 'cells.outline.txt'));
    python(path.join(SCRIPTS, 'library.py'), libDir, '--recursive', '--title', 'Biology');
    await cdp.eval('window.__leaving = true');
    await cdp.send('Page.navigate', { url: pathToFileURL(path.join(libDir, 'library.html')).href });
    for (let i = 0; i < 50; i++) {
      await wait(100);
      try { if (await cdp.eval('!window.__leaving && document.querySelectorAll(".card").length > 0')) break; } catch (e) { /* loading */ }
    }
    const lib = await cdp.eval(`({ cards: document.querySelectorAll('.card').length, title: document.title,
      shared: [...document.querySelectorAll('.ideas > li strong')].map((s) => s.textContent) })`);
    check('the library shows a card per map and the ideas they share', lib.cards === 2 && lib.title === 'Biology' &&
      lib.shared.includes('ATP synthase') && lib.shared.includes('Stroma'), JSON.stringify(lib));
    await cdp.eval(`(() => { const b = document.getElementById('search'); b.focus(); b.value = 'atp MITOCHONDRIA'; b.dispatchEvent(new Event('input')); })()`);
    await wait(200);
    const hits = await cdp.eval(`[...document.querySelectorAll('#results li a')].map((a) => a.getAttribute('href'))`);
    check('a search matches every word, in any case', hits.length === 1 && hits[0] === 'week%202/cells.map.html#synth', JSON.stringify(hits));
    await cdp.eval(`(() => { const b = document.getElementById('search'); b.value = 'reduction'; b.dispatchEvent(new Event('input')); })()`);
    await wait(200);
    await shot(cdp, 'library');
    await cdp.eval('window.__leaving = true');
    await cdp.eval(`[...document.querySelectorAll('#results li a')].find((a) => a.getAttribute('href').endsWith('#reduction')).click()`);
    for (let i = 0; i < 100; i++) {
      await wait(100);
      try { if (await cdp.eval('!window.__leaving && !!window.docToMap')) break; } catch (e) { /* loading */ }
    }
    await wait(400);
    const landed = await cdp.eval(`(() => { const s = document.querySelector('.node.selected'); return { id: s && s.node.id, focus: document.activeElement.closest('.node') && document.activeElement.closest('.node').node.id }; })()`);
    check('a search result opens its map at the item', landed.id === 'reduction' && landed.focus === 'reduction', JSON.stringify(landed));
    await cdp.eval('document.querySelector("#levels button[data-level=\'1\']").click()');
    await wait(400);
    const folded = await cdp.eval(`[...document.querySelectorAll('.node')].find((w) => w.node.id === 'atp-synthase' || w.node.raw.label === 'ATP synthase').hidden`);
    await cdp.eval(`location.hash = (docToMap.data().nodes.find((n) => n.label === 'ATP synthase') || {}).id`);
    await wait(500);
    const opened = await cdp.eval(`(() => { const w = document.querySelector('.node.selected'); const r = w.getBoundingClientRect(), m = document.getElementById('map').getBoundingClientRect();
      return { label: w.node.raw.label, hidden: w.hidden, inView: r.left >= m.left && r.right <= m.right && r.top >= m.top && r.bottom <= m.bottom }; })()`);
    check('a new #id unfolds the branches that hide the item and shows it', folded && opened.label === 'ATP synthase' && !opened.hidden && opened.inView,
      folded + ' ' + JSON.stringify(opened));

    // Joining: the map with Claude's answers and the one with All around offsets, as one map.
    const joined = path.join(tmp, 'joined.map.html');
    python(path.join(SCRIPTS, 'join.py'), askSaved, shapesSaved, '-o', joined, '--title', 'Both');
    await open(cdp, joined);
    const j = await cdp.eval(`(() => { const d = docToMap.data(); const kids = d.nodes.filter((n) => n.parent === 'root');
      return { branches: kids.map((n) => n.id), inbox: d.inbox.length, answered: !!d.answered, ok: (() => { try { Edit.check(d); return true; } catch (e) { return e.message; } })(),
        shown: [...document.querySelectorAll('.node')].filter((w) => !w.hidden).length, title: document.getElementById('heading').textContent }; })()`);
    check('a joined map opens: each map a branch, the page’s checks pass', j.branches.length === 2 && j.branches.every((id, i) => id.startsWith('m' + (i + 1) + '-')) &&
      j.ok === true && !j.answered && j.shown > 2 && j.title === 'Both', JSON.stringify(j));

    // Formulas: a map with one carries KaTeX, and items, the panel and Study show them as math.
    const mathOutline = path.join(tmp, 'circles.outline.txt');
    fs.writeFileSync(mathOutline, ['title: Circles', 'lang: en', '---', '- Circles :: Round things.',
      '  - Area $A = \\pi r^2$ {#area} :: For a radius $r$:', '    > $$A = \\pi r^2 = \\frac{\\pi d^2}{4}$$',
      '    ? What is the area of a circle of radius $r$? :: $\\pi r^2$', '  - Prices {#price} :: From $20 to $30 a kilo.', ''].join('\n'));
    const mathPage = path.join(tmp, 'circles.map.html');
    python(path.join(SCRIPTS, 'build.py'), mathOutline, '-o', mathPage);
    await open(cdp, mathPage);
    await cdp.eval('document.fonts.ready.then(() => true)');
    await wait(300);
    const mathItem = await cdp.eval(`(() => {
      const w = [...document.querySelectorAll('.node')].find((x) => x.node && x.node.id === 'area');
      const box = w.querySelector('.sel').getBoundingClientRect(), k = w.querySelector('.sel .katex');
      const kb = k ? k.getBoundingClientRect() : null;
      return { katex: typeof katex, inItem: !!k, measured: w.node.w === w.offsetWidth,
        inside: !!kb && kb.left >= box.left - 1 && kb.right <= box.right + 1 && kb.top >= box.top - 1 && kb.bottom <= box.bottom + 1,
        raw: w.querySelector('.sel').textContent.includes('$') }; })()`);
    check('a map with a formula carries KaTeX, and an item shows its formula as math inside its box',
      mathItem.katex === 'object' && mathItem.inItem && mathItem.measured && mathItem.inside && !mathItem.raw, JSON.stringify(mathItem));
    await click(cdp, 'Area $A = \\pi r^2$');
    const mathPanel = await cdp.eval(`(() => { const p = document.getElementById('panel');
      return { title: !!p.querySelector('h2 .katex'), inline: p.querySelectorAll('p .katex').length, display: !!p.querySelector('.katex-display'),
        quiz: !!p.querySelector('.quiz summary .katex') && !!p.querySelector('.quiz details p .katex') }; })()`);
    check('the panel shows the title, the text, a formula on its own line and the questions as math',
      mathPanel.title && mathPanel.inline >= 2 && mathPanel.display && mathPanel.quiz, JSON.stringify(mathPanel));
    await shot(cdp, 'math');
    await click(cdp, 'Prices');
    const prices = await cdp.eval(`(() => { const p = document.getElementById('panel'); return { math: !!p.querySelector('.katex'), text: p.textContent.includes('From $20 to $30 a kilo.') }; })()`);
    check('prices stay text', !prices.math && prices.text, JSON.stringify(prices));
    const mathSaved = await cdp.eval(`(() => { const t = docToMap.pageText(); return { licence: t.includes('Khan Academy'), fonts: t.includes('font-family:KaTeX_Main'), code: t.includes('katex') }; })()`);
    check('the page saves itself with KaTeX in it', mathSaved.licence && mathSaved.fonts && mathSaved.code, JSON.stringify(mathSaved));
    await cdp.eval('document.getElementById("studyBtn").click()');
    await wait(200);
    await press(cdp, ' ');
    await wait(200);
    const mathStudy = await cdp.eval(`document.getElementById('study').querySelectorAll('.katex').length`);
    check('Study shows formulas as math', mathStudy > 0, String(mathStudy));
    await press(cdp, 'Escape');
    await wait(200);

    // A web source: the panel's source line links to the item's page, at its heading.
    const webOutline = path.join(tmp, 'web.outline.txt');
    fs.writeFileSync(webOutline, ['title: Book', 'source: https://doc.rust-lang.org/book/', '---', '- Book',
      '  - Stack {url=ch04-01-what-is-ownership.html h="The Stack and the Heap"} :: Last in, first out.', ''].join('\n'));
    const webPage = path.join(tmp, 'web.map.html');
    python(path.join(SCRIPTS, 'build.py'), webOutline, '-o', webPage);
    await open(cdp, webPage);
    await click(cdp, 'Stack');
    const web = await cdp.eval(`(() => { const p = document.querySelector('#panel .source'), a = p && p.querySelector('a.open-page');
      return { line: p && p.textContent, href: a && a.href, blank: a && a.target === '_blank' && a.rel.includes('noopener') }; })()`);
    check('a web source links to the item\'s page at its heading',
      web.href === 'https://doc.rust-lang.org/book/ch04-01-what-is-ownership.html#:~:text=The%20Stack%20and%20the%20Heap' &&
      web.blank && web.line.includes('ch04-01-what-is-ownership.html') && web.line.endsWith('Open the page'), JSON.stringify(web));

    // Code: `inline code` as chips, code blocks coloured with a Copy button, wherever an item's text shows.
    const codeOutline = path.join(tmp, 'rust.outline.txt');
    const rustCode = ['#[derive(Debug)]', 'struct Rectangle {', '    width: u32,', '    height: u32,', '}', '',
      'impl Rectangle {', '    fn area(&self) -> u32 {', '        self.width * self.height // the area, in square pixels of the window it is drawn in', '    }', '}'];
    fs.writeFileSync(codeOutline, ['title: Rust', 'source: https://doc.rust-lang.org/book/', '---', '- Rust :: The book.',
      '  - Structs', '    - Method syntax {#methods kind=example url=ch05-03-method-syntax.html} :: Define `area` in an `impl` block.',
      '      ```rust', ...rustCode.map((l) => (l ? '      ' + l : '')), '      ```', '      + `&self` borrows; `$x:expr` stays text',
      '    - `impl` blocks :: Several are allowed.', ''].join('\n'));
    const codePage = path.join(tmp, 'rust.map.html');
    python(path.join(SCRIPTS, 'build.py'), codeOutline, '-o', codePage);
    await open(cdp, codePage);
    await cdp.eval('document.fonts.ready.then(() => true)');
    await wait(200);
    const codeBoard = await cdp.eval(`(() => { const w = (id) => [...document.querySelectorAll('.node')].find((x) => x.node && x.node.id === id);
      const m = w('methods'), i = w('impl-blocks');
      return { katex: typeof katex, mark: !!m.querySelector('.sel .codemark'), aria: m.querySelector('.sel').getAttribute('aria-label'),
        chip: i.querySelector('.sel code.ic') && i.querySelector('.sel code.ic').textContent, raw: i.querySelector('.sel').textContent.includes('\`'),
        measured: i.node.w === i.offsetWidth }; })()`);
    check('code on the board: a mark on items with code, `inline code` as a chip in the label, no KaTeX for $ in code',
      codeBoard.katex === 'undefined' && codeBoard.mark && /has code/.test(codeBoard.aria) && codeBoard.chip === 'impl' && !codeBoard.raw && codeBoard.measured,
      JSON.stringify(codeBoard));
    await click(cdp, 'Method syntax');
    const codePanel = await cdp.eval(`(() => { const p = document.getElementById('panel'), f = p.querySelector('figure.code'), pre = f && f.querySelector('pre');
      return { blocks: p.querySelectorAll('figure.code').length, example: f && f.classList.contains('example'), lang: f && f.querySelector('.code-lang').textContent,
        text: pre && pre.textContent, kw: [...p.querySelectorAll('.tk-kw')].map((e) => e.textContent).slice(0, 3),
        ty: !!p.querySelector('.tk-ty'), at: p.querySelector('.tk-at') && p.querySelector('.tk-at').textContent, com: !!p.querySelector('.tk-com'),
        chips: [...p.querySelectorAll('code.ic')].map((e) => e.textContent), copy: !!f.querySelector('button.code-copy'),
        scrolls: pre.scrollWidth > pre.clientWidth, whole: pre.scrollHeight <= pre.clientHeight + 1, panelFits: p.scrollWidth <= p.clientWidth,
        colours: [...new Set([...p.querySelectorAll('pre [class^=tk-]')].map((e) => getComputedStyle(e).color))].length }; })()`);
    check('the panel shows the code block: coloured, as written, with its language, Example and Copy',
      codePanel.blocks === 1 && codePanel.example && codePanel.lang === 'Example · Rust' && codePanel.text === rustCode.join('\n') &&
      codePanel.kw.join() === 'struct,impl,fn' && codePanel.ty && codePanel.at === '#[derive(Debug)]' && codePanel.com && codePanel.copy &&
      codePanel.colours >= 4, JSON.stringify(codePanel));
    check('`inline code` in the text and list shows as chips, and $ in code stays text',
      codePanel.chips.join() === 'area,impl,&self,$x:expr', JSON.stringify(codePanel.chips));
    check('a long line scrolls inside the code block, not the panel; the block shows every line', codePanel.scrolls && codePanel.whole && codePanel.panelFits,
      JSON.stringify(codePanel));
    await cdp.eval(`Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { window.copiedCode = t; } } })`);
    await cdp.eval(`document.querySelector('#panel figure.code .code-copy').click()`);
    await wait(100);
    const copied = await cdp.eval(`({ text: window.copiedCode, button: document.querySelector('#panel figure.code .code-copy').textContent })`);
    check('Copy puts the code on the clipboard and says so', copied.text === rustCode.join('\n') && copied.button === 'Copied', JSON.stringify(copied));
    await shot(cdp, 'code');
    await view('outline');
    await wait(300);
    const codeOutlineView = await cdp.eval(`(() => { const o = document.getElementById('outline');
      return { blocks: o.querySelectorAll('figure.code').length, copy: o.querySelectorAll('figure.code .code-copy').length, chips: o.querySelectorAll('code.ic').length }; })()`);
    check('Outline shows the code block and the chips', codeOutlineView.blocks === 1 && codeOutlineView.copy === 1 && codeOutlineView.chips >= 4,
      JSON.stringify(codeOutlineView));
    await view('map');
    await cdp.eval(`window.dispatchEvent(new Event('beforeprint'))`);
    const codePrint = await cdp.eval(`(() => { const o = document.querySelector('.print-outline');
      return { blocks: o.querySelectorAll('figure.code').length, copy: o.querySelectorAll('.code-copy').length, tokens: o.querySelectorAll('figure.code .tk-kw').length }; })()`);
    await cdp.eval(`window.dispatchEvent(new Event('afterprint'))`);
    check('the printed outline has the code, without a Copy button', codePrint.blocks === 1 && codePrint.copy === 0 && codePrint.tokens > 0, JSON.stringify(codePrint));
    await cdp.eval('document.getElementById("studyBtn").click()');
    await wait(200);
    let codeFront = '';
    for (let k = 0; k < 4; k++) {
      codeFront = await cdp.eval(`document.querySelector('#study .sfront').textContent`);
      if (codeFront === 'Method syntax') break;
      await cdp.eval(`document.querySelector('#study [data-field="show-answer"]').click()`);
      await wait(150);
      await cdp.eval(`document.querySelector('#study [data-field="knew-it"]').click()`);
      await wait(200);
    }
    await cdp.eval(`document.querySelector('#study [data-field="show-answer"]').click()`);
    await wait(200);
    const codeStudy = await cdp.eval(`(() => { const s = document.getElementById('study');
      return { blocks: s.querySelectorAll('.sback figure.code').length, text: s.querySelector('.sback pre') && s.querySelector('.sback pre').textContent }; })()`);
    check('Study shows the code on the back of the item’s card', codeFront === 'Method syntax' && codeStudy.blocks === 1 && codeStudy.text === rustCode.join('\n'),
      codeFront + ' ' + JSON.stringify(codeStudy));
    await press(cdp, 'Escape');
    await wait(200);
    await cdp.eval('document.getElementById("presentBtn").click()');
    await wait(600);
    let capLabel = '';
    for (let k = 0; k < 6 && capLabel !== 'Method syntax'; k++) {
      capLabel = await cdp.eval(`(document.querySelector('#caption h2') || {}).textContent || ''`);
      if (capLabel !== 'Method syntax') { await press(cdp, 'ArrowRight'); await wait(600); }
    }
    const codeCaption = await cdp.eval(`document.querySelectorAll('#caption figure.code').length`);
    check('Present shows the code under the item’s text', capLabel === 'Method syntax' && codeCaption === 1, capLabel + ' ' + codeCaption);
    await shot(cdp, 'code-present');
    // Long code: one scroller, the caption; scrolled to its end, the whole code block shows.
    const longCode = await cdp.eval(`(() => { const c = document.getElementById('caption'), pre = c.querySelector('figure.code pre');
      pre.append('\\n' + Array.from({ length: 60 }, (_, i) => 'line ' + i).join('\\n'));
      c.scrollTop = c.scrollHeight;
      const f = c.querySelector('figure.code').getBoundingClientRect(), r = c.getBoundingClientRect();
      return { preScrolls: pre.scrollHeight > pre.clientHeight + 1, capScrolls: c.scrollHeight > c.clientHeight, endIn: f.bottom <= r.bottom + 1 }; })()`);
    check('long code in Present: only the caption scrolls, and its end shows the whole block', !longCode.preScrolls && longCode.capScrolls && longCode.endIn,
      JSON.stringify(longCode));
    await shot(cdp, 'code-present-long');
    await press(cdp, 'Escape');
    await wait(300);

    // A formula typed into a map without KaTeX shows as written, with a word on how to see it as math.
    await open(cdp, page);
    const rootLabel = (await data()).nodes[0].label;
    await click(cdp, rootLabel);
    await press(cdp, 'F2');
    await cdp.eval('document.activeElement.select()');
    await type(cdp, 'Light $h\\nu$');
    await press(cdp, 'Enter');
    await wait(300);
    const hint = await cdp.eval(`(() => { const w = [...document.querySelectorAll('.node')].find((x) => x.node && x.node.depth === 0);
      return { katex: typeof katex, shown: w.querySelector('.sel').textContent, toast: document.getElementById('toast').textContent }; })()`);
    check('without KaTeX a formula shows as written, and the page says how to see it as math',
      hint.katex === 'undefined' && hint.shown.includes('Light $h\\nu$') && hint.toast.includes('rebuild'), JSON.stringify(hint));

    // The panel's width: drag the bar between the map and the panel.
    await open(cdp, page);
    const widths = () => cdp.eval(`({ panel: document.getElementById('panel').getBoundingClientRect().width,
      map: document.getElementById('map').getBoundingClientRect().width })`);
    const base0 = await widths();
    const bar = await cdp.eval(`(() => { const r = document.getElementById('splitter').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
    await mouse(cdp, 'mousePressed', bar);
    for (let i = 1; i <= 10; i++) { await mouse(cdp, 'mouseMoved', [bar[0] - 20 * i, bar[1]]); await wait(15); }
    await mouse(cdp, 'mouseReleased', [bar[0] - 200, bar[1]]);
    await wait(300);
    const wider = await widths();
    check('dragging the bar makes the panel wider and the map narrower, and the browser keeps the width',
      Math.abs(wider.panel - base0.panel - 200) <= 4 && Math.abs(base0.map - wider.map - 200) <= 4 &&
      Number(await cdp.eval('localStorage.getItem("doc-to-map:panel-width")')) === Math.round(wider.panel), JSON.stringify([base0, wider]));
    await mouse(cdp, 'mousePressed', [bar[0] - 200, bar[1]], { clickCount: 2 });
    await mouse(cdp, 'mouseReleased', [bar[0] - 200, bar[1]], { clickCount: 2 });
    await wait(200);
    check('a double click puts the panel back to its width', (await widths()).panel === base0.panel && !(await cdp.eval('localStorage.getItem("doc-to-map:panel-width")')));
    await cdp.eval('document.getElementById("splitter").focus()');
    await press(cdp, 'ArrowLeft');
    check('← on the bar widens the panel', (await widths()).panel === base0.panel + 30);
    await press(cdp, 'Enter');

    // Pop out: the panel moves to its own window, follows the selection, and comes back.
    await cdp.eval('(() => { const o = window.open; window.open = (...a) => (window.__pop = o.apply(window, a)); })()');
    await cdp.eval('document.getElementById("popOut").click()');
    await wait(400);
    const popped = await cdp.eval(`(() => { const d = window.__pop && window.__pop.document;
      return { inPop: !!(d && d.getElementById('panel')), inPage: !!document.getElementById('panel'),
        map: document.getElementById('map').getBoundingClientRect().width, theme: d && d.documentElement.dataset.theme,
        styled: d && getComputedStyle(d.getElementById('panel')).borderRadius }; })()`);
    check('pop out moves the panel to its own window, styled, and the map takes the room',
      popped.inPop && !popped.inPage && popped.map > base0.map + 300 && popped.theme === 'light' && popped.styled === '14px', JSON.stringify(popped));
    await click(cdp, 'Calvin cycle');
    check('the panel in its window follows the selection',
      (await cdp.eval('window.__pop.document.querySelector("#panel h2").textContent')) === 'Calvin cycle');
    await cdp.eval('window.__pop.document.querySelector(".popbar button").click()');
    await wait(300);
    check('Put back docks the panel and closes the window',
      await cdp.eval('!!document.querySelector(".work > #panel") && window.__pop.closed && !document.querySelector(".app.panel-out")'));
    await cdp.eval('document.getElementById("popOut").click()');
    await wait(400);
    await cdp.eval('window.__pop.close()');
    await wait(400);
    check('closing the window docks the panel too', await cdp.eval('!!document.querySelector(".work > #panel") && !document.querySelector(".app.panel-out")'));

    // Phone width.
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await open(cdp, page);
    const overflow = await cdp.eval('document.documentElement.scrollWidth - window.innerWidth');
    check('no sideways scroll at 390px', overflow <= 0, 'overflow ' + overflow + 'px');
    await shot(cdp, 'phone');
    await cdp.eval('document.getElementById("export").click()');
    await wait(150);
    const phoneMenu = await cdp.eval(`(() => { const r = document.getElementById('exportMenu').getBoundingClientRect(),
      b = [...document.querySelectorAll('.filebar .btn')].map((x) => x.getBoundingClientRect());
      return { left: r.left, right: r.right, width: innerWidth, buttons: b.every((x) => x.left >= 0 && x.right <= innerWidth) }; })()`);
    check('on a phone the toolbar wraps and the Export menu stays inside the window', phoneMenu.left >= 0 && phoneMenu.right <= phoneMenu.width &&
      phoneMenu.buttons, JSON.stringify(phoneMenu));
    await shot(cdp, 'phone-export');
    await press(cdp, 'Escape');
    await view('outline');
    await wait(300);
    const overflowOutline = await cdp.eval('document.documentElement.scrollWidth - window.innerWidth');
    check('Outline: no sideways scroll at 390px', overflowOutline <= 0, 'overflow ' + overflowOutline + 'px');
    await shot(cdp, 'phone-outline');
    await view('map');
    await cdp.eval('document.getElementById("studyBtn").click()');
    await wait(200);
    await press(cdp, ' ');
    const phoneStudy = await cdp.eval(`({ over: document.documentElement.scrollWidth - window.innerWidth,
      buttons: [...document.querySelectorAll('.sbtns .btn')].every((b) => { const r = b.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.height >= 44; }) })`);
    check('Study on a phone: no sideways scroll, buttons big enough to tap', phoneStudy.over <= 0 && phoneStudy.buttons, JSON.stringify(phoneStudy));
    await shot(cdp, 'phone-study');
    await press(cdp, 'Escape');
    await cdp.eval('document.getElementById("presentBtn").click()');
    await wait(700);
    const phonePresent = await cdp.eval(`(() => { const c = document.getElementById('caption').getBoundingClientRect(), m = document.getElementById('map').getBoundingClientRect();
      return { over: document.documentElement.scrollWidth - window.innerWidth, cap: c.left >= 0 && c.right <= innerWidth && c.bottom <= innerHeight, mapH: Math.round(m.height), h: innerHeight }; })()`);
    check('Present on a phone fills the screen, the caption inside it', phonePresent.over <= 0 && phonePresent.cap && phonePresent.mapH >= phonePresent.h - 2,
      JSON.stringify(phonePresent));
    await shot(cdp, 'phone-present');
    await press(cdp, 'Escape');
    await open(cdp, around);
    await pickLayout('around');
    const overflowAround = await cdp.eval('document.documentElement.scrollWidth - window.innerWidth');
    check('All around: no sideways scroll at 390px', overflowAround <= 0 && (await overlapsOnPage()) === 0, 'overflow ' + overflowAround + 'px');
    await shot(cdp, 'phone-around');
    await cdp.send('Emulation.clearDeviceMetricsOverride');

    check('no errors in the console', cdp.errors.length === 0, cdp.errors.join('\n'));
  } finally {
    ws.close();
    proc.kill();
    await wait(300);
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* the browser may still hold the profile */ }
  }
  const failed = results.filter((ok) => !ok).length;
  console.log(failed ? failed + ' of ' + results.length + ' checks failed' : 'all ' + results.length + ' checks passed');
  return failed ? 1 : 0;
}

main().then((code) => process.exit(code), (e) => { console.error(e); process.exit(1); });
