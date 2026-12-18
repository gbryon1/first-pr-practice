// Pro colour tools: RGB curves (monotone cubic, baked to a 256-entry lookup) and 3D LUTs from .cube files.

export const HSL_BANDS = [
  ['red', '#ef4444'], ['orange', '#f97316'], ['yellow', '#eab308'], ['green', '#22c55e'],
  ['aqua', '#06b6d4'], ['blue', '#3b82f6'], ['purple', '#8b5cf6'], ['magenta', '#d946ef'],
];
export const IDENTITY = [{ x: 0, y: 0 }, { x: 1, y: 1 }];
export const CURVE_CHANNELS = ['master', 'r', 'g', 'b'];

/** Monotone cubic (Fritsch–Carlson) interpolation through points sorted by x. */
export function curveEval(points, x) {
  const p = points && points.length >= 2 ? points : IDENTITY;
  if (x <= p[0].x) return p[0].y;
  if (x >= p[p.length - 1].x) return p[p.length - 1].y;
  const n = p.length;
  const d = [];
  const m = [];
  for (let i = 0; i < n - 1; i++) d.push((p[i + 1].y - p[i].y) / Math.max(1e-6, p[i + 1].x - p[i].x));
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
    const a = m[i] / d[i];
    const b = m[i + 1] / d[i];
    const s = a * a + b * b;
    if (s > 9) { const t = 3 / Math.sqrt(s); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
  }
  let i = 0;
  while (i < n - 2 && x > p[i + 1].x) i++;
  const h = p[i + 1].x - p[i].x;
  const t = (x - p[i].x) / h;
  const t2 = t * t;
  const t3 = t2 * t;
  return (2 * t3 - 3 * t2 + 1) * p[i].y + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * p[i + 1].y + (t3 - t2) * h * m[i + 1];
}

const isIdentity = (pts) => !pts || (pts.length === 2 && pts[0].x === 0 && pts[0].y === 0 && pts[1].x === 1 && pts[1].y === 1);
export const curvesActive = (c) => !!c && CURVE_CHANNELS.some((k) => !isIdentity(c[k]));

/** 256 RGBA texels: channel = its own curve applied after the master curve. */
export function curveTable(curves) {
  const out = new Uint8Array(256 * 4);
  for (let i = 0; i < 256; i++) {
    const m = Math.max(0, Math.min(1, curveEval(curves.master, i / 255)));
    out[i * 4] = Math.round(255 * Math.max(0, Math.min(1, curveEval(curves.r, m))));
    out[i * 4 + 1] = Math.round(255 * Math.max(0, Math.min(1, curveEval(curves.g, m))));
    out[i * 4 + 2] = Math.round(255 * Math.max(0, Math.min(1, curveEval(curves.b, m))));
    out[i * 4 + 3] = 255;
  }
  return out;
}

export const hslActive = (h) => !!h && h.some((b) => b && (b[0] || b[1] || b[2]));

/** Parses a .cube 3D LUT into { size, data: base64 of RGB bytes (red fastest) }. */
export function parseCube(text) {
  let size = 0;
  const vals = [];
  let min = [0, 0, 0];
  let max = [1, 1, 1];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s+/);
    if (/^LUT_3D_SIZE$/i.test(parts[0])) size = Number(parts[1]);
    else if (/^DOMAIN_MIN$/i.test(parts[0])) min = parts.slice(1, 4).map(Number);
    else if (/^DOMAIN_MAX$/i.test(parts[0])) max = parts.slice(1, 4).map(Number);
    else if (/^LUT_1D_SIZE$/i.test(parts[0])) throw new Error('1D LUTs are not supported; use a 3D .cube LUT.');
    else if (/^[-+.\d]/.test(parts[0]) && parts.length >= 3) vals.push(Number(parts[0]), Number(parts[1]), Number(parts[2]));
  }
  if (!size || size < 2 || size > 128) throw new Error('This file has no LUT_3D_SIZE line.');
  if (vals.length < size ** 3 * 3) throw new Error(`Expected ${size ** 3} colours, found ${Math.floor(vals.length / 3)}.`);
  const bytes = new Uint8Array(size ** 3 * 3);
  for (let i = 0; i < bytes.length; i++) {
    const c = i % 3;
    bytes[i] = Math.round(255 * Math.max(0, Math.min(1, (vals[i] - min[c]) / Math.max(1e-6, max[c] - min[c]))));
  }
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { size, data: btoa(bin) };
}

export function decodeLut(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
