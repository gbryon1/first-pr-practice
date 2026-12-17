// Auto reframe: where the subject is across a clip, from motion and detail, smoothed into a camera path.
import { trackAt } from './track.js';

/** Horizontal centre of interest (0..1) for each grey frame { t, data, w, h }. */
export function interestPath(frames) {
  const out = [];
  let prev = null;
  const median = (a) => Float32Array.from(a).sort()[a.length >> 1];
  for (const f of frames) {
    const { data, w, h } = f;
    const edgeCol = new Float32Array(w);
    const motionCol = new Float32Array(w);
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        edgeCol[x] += Math.abs(data[i + 1] - data[i - 1]) + Math.abs(data[i + w] - data[i - w]);
        if (prev) motionCol[x] += Math.abs(data[i] - prev[i]);
      }
    }
    // What stands out from the frame's own background: columns above the typical (median) level.
    const em = median(edgeCol);
    const mm = median(motionCol);
    let s = 0;
    let sx = 0;
    for (let x = 0; x < w; x++) {
      const v = Math.max(0, motionCol[x] - mm) * 3 + Math.max(0, edgeCol[x] - em) * 0.5;
      s += v * v;
      sx += v * v * x;
    }
    out.push({ t: f.t, x: s > 0 ? sx / s / (w - 1) : out.length ? out[out.length - 1].x : 0.5, weight: s });
    prev = data;
  }
  return out;
}

/** Gentle camera: moving average over ~1.5 s, then limits how fast it may pan. */
export function smoothPath(points, window = 1.5, maxSpeed = 0.35) {
  if (!points.length) return points;
  const sm = points.map((p) => {
    const near = points.filter((q) => Math.abs(q.t - p.t) <= window / 2);
    return { t: p.t, x: near.reduce((a, q) => a + q.x, 0) / near.length };
  });
  for (let i = 1; i < sm.length; i++) {
    const dt = sm[i].t - sm[i - 1].t;
    const lim = maxSpeed * dt;
    sm[i].x = Math.max(sm[i - 1].x - lim, Math.min(sm[i - 1].x + lim, sm[i].x));
  }
  return sm;
}

/**
 * Keyframes for a clip's x position so the subject's column `c` sits in the middle of a frame of aspect
 * `frameAspect`, with the clip filling the frame ('cover'). Returns { x: [{ t, v, ease }] } in clip-local time.
 */
export function reframeKeys(path, srcAspect, frameAspect, toLocal) {
  const k = Math.max(1, srcAspect / frameAspect); // how much wider the filled clip is than the frame
  const lim = (k - 1) / 2;
  const keys = [];
  let last = -Infinity;
  for (const p of path) {
    const lt = toLocal(p.t);
    if (lt < -1e-6 || lt - last < 0.4) continue;
    keys.push({ t: Math.max(0, lt), v: Math.round(Math.max(0.5 - lim, Math.min(0.5 + lim, 0.5 - (p.x - 0.5) * k)) * 10000) / 10000, ease: 'ease' });
    last = lt;
  }
  return keys;
}

/** The same path taken from a motion track (more precise when the user tracked the subject). */
export const trackPath = (track) => track.points.filter((_, i) => i % 3 === 0).map((p) => ({ t: p.t, x: p.x }));
export { trackAt };
