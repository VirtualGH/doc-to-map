// Colour maths for the theme test: CSS colours, WCAG contrast, colour-blindness simulation and
// colour distance. Not a test file itself (node --test runs only *.test.js).
'use strict';

// '#abc', '#aabbcc' or 'rgb(r, g, b)' -> [r, g, b] in 0..1 (sRGB)
function parse(text) {
  const s = String(text).trim().toLowerCase();
  let m = /^#([0-9a-f]{3})$/.exec(s);
  if (m) return m[1].split('').map((c) => parseInt(c + c, 16) / 255);
  m = /^#([0-9a-f]{6})$/.exec(s);
  if (m) return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255);
  m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/.exec(s);
  if (m) return [m[1], m[2], m[3]].map((v) => Number(v) / 255);
  if (s === 'white') return [1, 1, 1];
  if (s === 'black') return [0, 0, 0];
  throw new Error('not a colour: ' + text);
}

const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
const toGamma = (c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);
const clamp = (c) => Math.min(1, Math.max(0, c));

function luminance(rgb) {
  const [r, g, b] = rgb.map(toLinear);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// WCAG 2 contrast ratio, 1..21
function contrast(a, b) {
  const la = luminance(a), lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

// color-mix(in srgb, a p%, b): a straight mix of the sRGB values
function mix(a, b, p) {
  return a.map((v, i) => v * p + b[i] * (1 - p));
}

// Colour-blindness simulation, full severity (Machado, Oliveira and Fernandes 2009), on linear RGB.
const CVD = {
  protanopia: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deuteranopia: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.011820, 0.042940, 0.968881]],
  tritanopia: [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.303900]]
};

function simulate(rgb, kind) {
  const m = CVD[kind];
  if (!m) return rgb;
  const lin = rgb.map(toLinear);
  return m.map((row) => toGamma(clamp(row[0] * lin[0] + row[1] * lin[1] + row[2] * lin[2])));
}

function lab(rgb) {
  const [r, g, b] = rgb.map(toLinear);
  const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
  const y = 0.2126729 * r + 0.7151522 * g + 0.0721750 * b;
  const z = (0.0193339 * r + 0.1191920 * g + 0.9503041 * b) / 1.08883;
  const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
}

// CIEDE2000 colour difference: about 1 is just noticeable; 10 or more reads as clearly different.
function de2000([L1, a1, b1], [L2, a2, b2]) {
  const rad = Math.PI / 180;
  const C1 = Math.hypot(a1, b1), C2 = Math.hypot(a2, b2), Cm = (C1 + C2) / 2;
  const G = 0.5 * (1 - Math.sqrt(Math.pow(Cm, 7) / (Math.pow(Cm, 7) + Math.pow(25, 7))));
  const ap1 = a1 * (1 + G), ap2 = a2 * (1 + G);
  const Cp1 = Math.hypot(ap1, b1), Cp2 = Math.hypot(ap2, b2);
  const hp = (a, b) => (a === 0 && b === 0 ? 0 : (Math.atan2(b, a) / rad + 360) % 360);
  const hp1 = hp(ap1, b1), hp2 = hp(ap2, b2);
  const dL = L2 - L1, dC = Cp2 - Cp1;
  let dh = 0;
  if (Cp1 * Cp2 !== 0) { dh = hp2 - hp1; if (dh > 180) dh -= 360; else if (dh < -180) dh += 360; }
  const dH = 2 * Math.sqrt(Cp1 * Cp2) * Math.sin(dh / 2 * rad);
  const Lm = (L1 + L2) / 2, Cpm = (Cp1 + Cp2) / 2;
  let hm = hp1 + hp2;
  if (Cp1 * Cp2 !== 0) hm = Math.abs(hp1 - hp2) > 180 ? (hp1 + hp2 + (hp1 + hp2 < 360 ? 360 : -360)) / 2 : (hp1 + hp2) / 2;
  const T = 1 - 0.17 * Math.cos((hm - 30) * rad) + 0.24 * Math.cos(2 * hm * rad) + 0.32 * Math.cos((3 * hm + 6) * rad) - 0.2 * Math.cos((4 * hm - 63) * rad);
  const dTheta = 30 * Math.exp(-Math.pow((hm - 275) / 25, 2));
  const Rc = 2 * Math.sqrt(Math.pow(Cpm, 7) / (Math.pow(Cpm, 7) + Math.pow(25, 7)));
  const Sl = 1 + 0.015 * Math.pow(Lm - 50, 2) / Math.sqrt(20 + Math.pow(Lm - 50, 2));
  const Sc = 1 + 0.045 * Cpm, Sh = 1 + 0.015 * Cpm * T;
  const Rt = -Math.sin(2 * dTheta * rad) * Rc;
  return Math.sqrt(Math.pow(dL / Sl, 2) + Math.pow(dC / Sc, 2) + Math.pow(dH / Sh, 2) + Rt * (dC / Sc) * (dH / Sh));
}
const deltaE = (c1, c2) => de2000(lab(c1), lab(c2));

// The custom properties of each theme block in a stylesheet: { selector: { '--bg': '#fff', ... } }.
// Only plain declarations; values are kept as written.
function themeBlocks(css) {
  const out = {};
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(clean))) {
    const body = m[2];
    if (!/--[\w-]+\s*:/.test(body)) continue;
    const props = {};
    body.split(';').forEach((decl) => {
      const d = /^\s*(--[\w-]+)\s*:\s*([\s\S]+?)\s*$/.exec(decl);
      if (d) props[d[1]] = d[2];
    });
    out[m[1].trim()] = props;
  }
  return out;
}

// A token's colour, following var() and color-mix(in srgb, ...) through the props.
function resolve(props, value, depth) {
  depth = depth || 0;
  if (depth > 20) throw new Error('var() loop at ' + value);
  const v = String(value).trim();
  let m = /^var\((--[\w-]+)\)$/.exec(v);
  if (m) {
    if (!(m[1] in props)) throw new Error('unknown token ' + m[1]);
    return resolve(props, props[m[1]], depth + 1);
  }
  m = /^color-mix\(in srgb,\s*(.+?)\s+(var\(--[\w-]+\)|[\d.]+%),\s*(.+?)\)$/.exec(v);
  if (m) return mix(resolve(props, m[1], depth + 1), resolve(props, m[3], depth + 1), percent(props, m[2]) / 100);
  return parse(v);
}

// '14%', or var(--x) holding one
function percent(props, value) {
  const m = /^var\((--[\w-]+)\)$/.exec(value);
  const v = m ? props[m[1]] : value;
  if (!/^[\d.]+%$/.test(String(v).trim())) throw new Error('not a percentage: ' + value);
  return parseFloat(v);
}

module.exports = { parse, luminance, contrast, mix, simulate, lab, de2000, deltaE, themeBlocks, resolve, CVD: Object.keys(CVD) };
