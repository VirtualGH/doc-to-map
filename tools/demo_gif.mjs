// Records the README demo GIF: builds the example map, drives it in headless Chrome
// (or Edge/Brave) through the DevTools protocol, takes frames while it works, and joins
// them with ffmpeg into one GIF.
// Needs Node 22+, a Chromium browser, Python and ffmpeg on PATH.
//
//   node tools/demo_gif.mjs [out.gif]        (default: examples/demo.gif)
//
// CHROME=<path> picks the browser; PYTHON=<command> picks Python.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPTS = path.join(ROOT, 'skills', 'doc-to-map', 'scripts');
const PY = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const OUT = path.resolve(process.argv[2] || path.join(ROOT, 'examples', 'demo.gif'));
const W = 1200, H = 740;          // the browser viewport
const GIF_W = 1200, FPS = 12;     // the GIF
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

function run(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(cmd + ' ' + args.join(' ') + ' failed:\n' + r.stderr);
  return r.stdout;
}

class Cdp {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map();
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (msg.id && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message)); else p.resolve(msg.result);
      } else if (msg.method === 'Page.javascriptDialogOpening') {
        this.send('Page.handleJavaScriptDialog', { accept: true });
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

// Frames: screenshots taken one after another for as long as the recorder runs.
class Recorder {
  constructor(cdp, dir) { this.cdp = cdp; this.dir = dir; this.frames = []; this.on = false; }
  start() {
    this.on = true;
    this.loop = (async () => {
      while (this.on) {
        const t = Date.now();
        const r = await this.cdp.send('Page.captureScreenshot', { format: 'png' });
        const file = path.join(this.dir, 'f' + String(this.frames.length).padStart(5, '0') + '.png');
        fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
        this.frames.push({ file, t });
        const left = 1000 / FPS - (Date.now() - t);
        if (left > 0) await wait(left);
      }
    })();
  }
  async stop() { this.on = false; await this.loop; this.frames.push({ t: Date.now() }); }
}

const KEYS = { Tab: 9, Enter: 13, Escape: 27, ArrowRight: 39 };

async function press(cdp, key) {
  const vk = KEYS[key] || key.toUpperCase().charCodeAt(0);
  const code = KEYS[key] ? key : /^\d$/.test(key) ? 'Digit' + key : 'Key' + key.toUpperCase();
  const text = KEYS[key] ? undefined : key;
  await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: vk });
  if (text) await cdp.send('Input.dispatchKeyEvent', { type: 'char', key, code, text });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk });
}

async function typeSlowly(cdp, text) {
  for (const ch of text) { await cdp.send('Input.insertText', { text: ch }); await wait(70); }
}

// A drawn pointer, since headless screenshots have none. It is never saved: nothing is saved here.
const POINTER = `(() => {
  const p = document.createElement('div');
  p.id = 'demoPointer';
  p.style.cssText = 'position:fixed;left:0;top:0;width:22px;height:22px;z-index:2147483647;pointer-events:none;' +
    'transition:transform .45s ease-in-out;transform:translate(${W / 2}px,${H / 2}px)';
  p.innerHTML = '<svg width="22" height="22" viewBox="0 0 22 22"><path d="M2 2 L2 18 L7 13.5 L10.5 20.5 L13 19.3 L9.6 12.4 L16 12.4 Z" fill="#111" stroke="#fff" stroke-width="1.4" stroke-linejoin="round"/></svg>';
  document.body.append(p);
})()`;

async function pointTo(cdp, [x, y]) {
  await cdp.eval(`document.getElementById('demoPointer').style.transform = 'translate(${x - 2}px,${y - 2}px)'`);
  await wait(550);
}

async function centre(cdp, expr) {
  const r = await cdp.eval(`(() => { const e = ${expr}; if (!e) return null; const b = e.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; })()`);
  if (!r) throw new Error('not on the page: ' + expr);
  return r;
}

const nodeEl = (label) => `[...document.querySelectorAll('.node')].find((x) => x.node && x.node.raw.label === ${JSON.stringify(label)} && !x.hidden)?.querySelector('.sel')`;
const buttonEl = (text) => `[...document.querySelectorAll('button')].find((b) => b.offsetParent && b.textContent.trim() === ${JSON.stringify(text)})`;

async function clickAt(cdp, expr) {
  const p = await centre(cdp, expr);
  await pointTo(cdp, p);
  const [x, y] = p;
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  await wait(250);
}

async function pick(cdp, id, value) {
  await pointTo(cdp, await centre(cdp, `document.getElementById('${id}')`));
  await cdp.eval(`(() => { const s = document.getElementById('${id}'); s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await wait(300);
}

async function main() {
  const chrome = findChrome();
  if (!chrome) throw new Error('no Chrome, Edge or Brave found (set CHROME)');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dtm-demo-'));
  const frames = path.join(tmp, 'frames');
  fs.mkdirSync(frames);
  const page = path.join(tmp, 'photosynthesis.map.html');
  run(PY, [path.join(SCRIPTS, 'build.py'), path.join(ROOT, 'examples', 'photosynthesis.outline.txt'), '-o', page, '--keep-outline']);

  const profile = path.join(tmp, 'profile');
  const proc = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile,
    '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', `--window-size=${W},${H}`, 'about:blank'], { stdio: 'ignore' });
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
  await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });

  const rec = new Recorder(cdp, frames);
  try {
    await cdp.send('Page.navigate', { url: pathToFileURL(page).href });
    for (let i = 0; i < 100; i++) {
      await wait(100);
      try { if (await cdp.eval('document.readyState === "complete" && !!window.docToMap')) break; } catch (e) { /* loading */ }
    }
    await wait(600);
    await cdp.eval(POINTER);

    rec.start();
    await wait(1800);                                      // the map as built
    await clickAt(cdp, nodeEl('Light reactions'));         // select: the panel shows the node
    await wait(1300);
    await press(cdp, 'Tab');                               // add a child and name it
    await wait(300);
    await typeSlowly(cdp, 'My own example');
    await press(cdp, 'Enter');
    await wait(1400);
    await clickAt(cdp, nodeEl('Light reactions'));
    await wait(400);
    await clickAt(cdp, buttonEl('Focus'));                 // focus mode
    await wait(1900);
    await clickAt(cdp, buttonEl('Focus'));
    await wait(500);
    await clickAt(cdp, nodeEl('Calvin cycle'));            // Ask Claude: a request for the next run
    await wait(500);
    await clickAt(cdp, `document.querySelector('[data-field=ask]')`);
    await wait(900);
    await clickAt(cdp, `document.querySelector('[data-field=ask-example]')`);
    await wait(1000);
    await clickAt(cdp, `document.querySelector('[data-field=ask-add]')`);
    await wait(1600);
    await pick(cdp, 'layoutPick', 'around');               // layouts: All around, Org chart, Timeline
    await wait(1700);
    await pick(cdp, 'layoutPick', 'org');
    await wait(1500);
    await pick(cdp, 'layoutPick', 'timeline');
    await wait(1500);
    await pick(cdp, 'layoutPick', 'sides');
    await wait(600);
    await clickAt(cdp, buttonEl('1'));                     // levels
    await wait(1200);
    await clickAt(cdp, buttonEl('All'));
    await wait(1000);
    await clickAt(cdp, buttonEl('Present'));               // present, one item at a time
    await wait(1600);
    await press(cdp, 'ArrowRight');
    await wait(1500);
    await press(cdp, 'ArrowRight');
    await wait(1500);
    await press(cdp, 'Escape');
    await wait(700);
    await clickAt(cdp, buttonEl('Study'));                 // study: a card, its answer
    await wait(1300);
    await clickAt(cdp, `document.querySelector('[data-field=show-answer]')`);
    await wait(1400);
    await clickAt(cdp, `document.querySelector('[data-field=knew-it]')`);
    await wait(1300);
    await clickAt(cdp, `document.querySelector('[data-field=end-study]')`);
    await wait(700);
    await pick(cdp, 'themePick', 'dark');                  // themes
    await wait(1300);
    await pick(cdp, 'themePick', 'blueprint');
    await wait(1300);
    await clickAt(cdp, buttonEl(await cdp.eval(`[...document.querySelectorAll('#viewPick button')].find((b) => b.dataset.view === 'outline').textContent.trim()`)));
    await wait(2000);                                      // outline view
    await rec.stop();
  } finally {
    ws.close();
    proc.kill();
  }

  // ffmpeg: each frame lasts until the next one, then a two-pass palette for a clean GIF. The browser
  // sends the odd frame with an alpha channel; -reinit_filter 0 keeps one pixel format throughout
  // (ffmpeg 9 fails on a change of format between frames).
  const list = rec.frames.slice(0, -1).map((f, i) =>
    `file '${f.file.replace(/\\/g, '/')}'\nduration ${((rec.frames[i + 1].t - f.t) / 1000).toFixed(3)}`).join('\n') +
    `\nfile '${rec.frames[rec.frames.length - 2].file.replace(/\\/g, '/')}'\n`;
  const listFile = path.join(tmp, 'frames.txt');
  fs.writeFileSync(listFile, list);
  const vf = `fps=${FPS},scale=${GIF_W}:-1:flags=lanczos`;
  const pal = path.join(tmp, 'palette.png');
  run('ffmpeg', ['-y', '-v', 'error', '-reinit_filter', '0', '-f', 'concat', '-safe', '0', '-i', listFile, '-vf', vf + ',palettegen=stats_mode=diff', pal]);
  run('ffmpeg', ['-y', '-v', 'error', '-reinit_filter', '0', '-f', 'concat', '-safe', '0', '-i', listFile, '-i', pal,
    '-lavfi', vf + ' [x]; [x][1:v] paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle', OUT]);
  console.log(`${OUT}: ${rec.frames.length - 1} frames, ${(fs.statSync(OUT).size / 1048576).toFixed(1)} MB`);
  fs.rmSync(tmp, { recursive: true, force: true });
}

main().catch((e) => { console.error(e); process.exit(1); });
