// Speed curves (speed ramping). Shared by the renderer (preview, export, timeline) and the desktop main
// process (audio mix), so it is plain CommonJS.
//
// clip.speedCurve = { preset, points: [{ x, y }] } where x is the position through the clip's source range
// (0..1) and y is the playback speed there (0.1..10). Between points the speed eases smoothly in log space.
// A clip with a curve lasts (out - in) * mean(1 / speed) on the timeline.

const PRESETS = {
  montage: { name: 'Montage', points: [[0, 2.5], [0.3, 2.5], [0.45, 0.4], [0.6, 0.4], [0.75, 2.5], [1, 2.5]] },
  hero: { name: 'Hero', points: [[0, 1], [0.35, 1], [0.45, 0.2], [0.65, 0.2], [0.75, 1], [1, 1]] },
  bullet: { name: 'Bullet', points: [[0, 4], [0.4, 4], [0.5, 0.15], [0.6, 4], [1, 4]] },
  jumpcut: { name: 'Jump Cut', points: [[0, 0.5], [0.3, 0.5], [0.4, 6], [0.6, 6], [0.7, 0.5], [1, 0.5]] },
  flashIn: { name: 'Flash In', points: [[0, 6], [0.3, 4], [0.6, 1], [1, 1]] },
  flashOut: { name: 'Flash Out', points: [[0, 1], [0.4, 1], [0.7, 4], [1, 6]] },
};

const MIN = 0.1;
const MAX = 10;
const N = 256; // integration steps
const cache = new WeakMap();

const clampSpeed = (y) => Math.max(MIN, Math.min(MAX, y));

/** Speed at source position u (0..1). */
function speedAt(curve, u) {
  const p = curve.points;
  if (!p || !p.length) return 1;
  if (u <= p[0].x) return clampSpeed(p[0].y);
  if (u >= p[p.length - 1].x) return clampSpeed(p[p.length - 1].y);
  for (let i = 0; i < p.length - 1; i++) {
    const a = p[i];
    const b = p[i + 1];
    if (u >= a.x && u <= b.x) {
      let k = (u - a.x) / Math.max(1e-6, b.x - a.x);
      k = k * k * (3 - 2 * k);
      return clampSpeed(Math.exp(Math.log(clampSpeed(a.y)) + (Math.log(clampSpeed(b.y)) - Math.log(clampSpeed(a.y))) * k));
    }
  }
  return 1;
}

/** Cumulative timeline time T(u) for a unit-length source range, sampled at N+1 points. */
function table(curve) {
  let t = cache.get(curve);
  if (t) return t;
  t = new Float64Array(N + 1);
  for (let i = 1; i <= N; i++) {
    const u0 = (i - 1) / N;
    const u1 = i / N;
    const inv = 0.5 * (1 / speedAt(curve, u0) + 1 / speedAt(curve, u1));
    t[i] = t[i - 1] + inv / N;
  }
  cache.set(curve, t);
  return t;
}

const hasCurve = (c) => !!(c && c.speedCurve && c.speedCurve.points && c.speedCurve.points.length > 1);

/** Timeline length of a clip. */
function clipDuration(c) {
  const L = c.out - c.in;
  if (!hasCurve(c)) return L / (c.speed || 1);
  return L * table(c.speedCurve)[N];
}

/** Source time shown at clip-local timeline time lt. */
function srcTimeAt(c, lt) {
  if (!hasCurve(c)) return c.in + lt * (c.speed || 1);
  const L = c.out - c.in;
  const T = table(c.speedCurve);
  const target = Math.max(0, Math.min(T[N], lt / Math.max(L, 1e-9)));
  let lo = 0;
  let hi = N;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (T[m] <= target) lo = m; else hi = m; }
  const k = (target - T[lo]) / Math.max(1e-12, T[hi] - T[lo]);
  return c.in + L * ((lo + k) / N);
}

/** Playback speed at clip-local time lt. */
function rateAt(c, lt) {
  if (!hasCurve(c)) return c.speed || 1;
  const L = c.out - c.in;
  return speedAt(c.speedCurve, (srcTimeAt(c, lt) - c.in) / Math.max(L, 1e-9));
}

/** The highest speed a clip reaches (for decode sizing and audio). */
function maxSpeed(c) {
  if (!hasCurve(c)) return c.speed || 1;
  return Math.max(...c.speedCurve.points.map((p) => clampSpeed(p.y)));
}

/** Splits the clip's timeline span into n parts with their source ranges (audio is mixed per part). */
function segments(c, n = 24) {
  const D = clipDuration(c);
  const out = [];
  for (let i = 0; i < n; i++) {
    const t0 = (D * i) / n;
    const t1 = (D * (i + 1)) / n;
    out.push({ t0, t1, s0: srcTimeAt(c, t0), s1: srcTimeAt(c, t1) });
  }
  return out;
}

/** The part of a curve covering source positions u0..u1, re-scaled to 0..1 (used when splitting a clip). */
function sliceCurve(curve, u0, u1) {
  const pts = [];
  const n = 12;
  for (let i = 0; i <= n; i++) {
    const u = u0 + ((u1 - u0) * i) / n;
    pts.push({ x: i / n, y: Math.round(speedAt(curve, u) * 100) / 100 });
  }
  return { preset: 'custom', points: pts };
}

const presetCurve = (id) => ({ preset: id, points: PRESETS[id].points.map(([x, y]) => ({ x, y })) });

module.exports = { PRESETS, speedAt, clipDuration, srcTimeAt, rateAt, maxSpeed, segments, sliceCurve, presetCurve, hasCurve, MIN, MAX };
