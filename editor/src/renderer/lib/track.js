// Motion-track lookups. A track lives on the clip it was made from:
// clip.track = { points: [{ t, x, y, s, c }], w, h, ... } with t in source seconds and x, y in the
// clip's own normalised coordinates (0..1).

/** Tracked position at source time st (linear interpolation, held at the ends). */
export function trackAt(track, st) {
  const p = track && track.points;
  if (!p || !p.length) return null;
  if (st <= p[0].t) return p[0];
  if (st >= p[p.length - 1].t) return p[p.length - 1];
  let lo = 0;
  let hi = p.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (p[mid].t <= st) lo = mid; else hi = mid;
  }
  const a = p[lo];
  const b = p[hi];
  const k = (st - a.t) / Math.max(1e-6, b.t - a.t);
  return { t: st, x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, s: a.s + (b.s - a.s) * k, c: Math.min(a.c, b.c) };
}

/** Moves a point that was placed relative to the tracked object at `ref` to where the object is now (`p`). */
export function followPoint(pt, ref, p, scale = true) {
  const k = scale ? p.s / (ref.s || 1) : 1;
  return { x: p.x + (pt.x - ref.x) * k, y: p.y + (pt.y - ref.y) * k, k };
}
