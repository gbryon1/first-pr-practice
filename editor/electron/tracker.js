// Single-object motion tracker: normalised cross-correlation (NCC) template matching on grey frames.
// Coarse-to-fine: an exhaustive search on a half-resolution frame, then a small full-resolution search over
// three scales with sub-pixel refinement. The template adapts slowly to appearance changes while staying
// anchored to the original, and low correlation marks the object as lost (the track then holds and widens
// its search until the object is found again).
// Pure functions on { data, width, height } grey images, so it is unit-testable.

function downsample(img) {
  const w = img.width >> 1;
  const h = img.height >> 1;
  const out = new Float32Array(w * h);
  const s = img.data;
  const W = img.width;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * 2) * W + x * 2;
      out[y * w + x] = (s[i] + s[i + 1] + s[i + W] + s[i + W + 1]) * 0.25;
    }
  }
  return { data: out, width: w, height: h };
}

/** Bilinear sample of a (tw x th) patch centred at (cx, cy); `scale` = image px per patch px. */
function samplePatch(img, cx, cy, tw, th, scale = 1) {
  const out = new Float32Array(tw * th);
  const { data, width: W, height: H } = img;
  for (let j = 0; j < th; j++) {
    const fy = cy + (j - (th - 1) / 2) * scale;
    const y0 = Math.max(0, Math.min(H - 2, Math.floor(fy)));
    const ty = Math.max(0, Math.min(1, fy - y0));
    for (let i = 0; i < tw; i++) {
      const fx = cx + (i - (tw - 1) / 2) * scale;
      const x0 = Math.max(0, Math.min(W - 2, Math.floor(fx)));
      const tx = Math.max(0, Math.min(1, fx - x0));
      const k = y0 * W + x0;
      const a = data[k] + (data[k + 1] - data[k]) * tx;
      const b = data[k + W] + (data[k + W + 1] - data[k + W]) * tx;
      out[j * tw + i] = a + (b - a) * ty;
    }
  }
  return out;
}

/** Zero-mean, unit-variance copy of a patch. */
function normalise(p) {
  let m = 0;
  for (let i = 0; i < p.length; i++) m += p[i];
  m /= p.length;
  let v = 0;
  const out = new Float32Array(p.length);
  for (let i = 0; i < p.length; i++) { const d = p[i] - m; out[i] = d; v += d * d; }
  const sd = Math.sqrt(v / p.length);
  if (sd < 1e-3) return { p: out, flat: true };
  for (let i = 0; i < p.length; i++) out[i] /= sd;
  return { p: out, flat: false };
}

/** NCC (-1..1) of normalised template T against the image resampled at `scale` around (cx, cy). */
function ncc(img, T, tw, th, cx, cy, scale) {
  const n = normalise(samplePatch(img, cx, cy, tw, th, scale));
  if (n.flat) return -1;
  let st = 0;
  for (let i = 0; i < T.length; i++) st += n.p[i] * T[i];
  return st / T.length;
}

function search(img, T, tw, th, cx, cy, radius, scale, step = 1) {
  const rx = Math.round(cx);
  const ry = Math.round(cy);
  let best = { x: rx, y: ry, score: -2 };
  for (let dy = -radius; dy <= radius; dy += step) {
    for (let dx = -radius; dx <= radius; dx += step) {
      const v = ncc(img, T, tw, th, rx + dx, ry + dy, scale);
      if (v > best.score) best = { x: rx + dx, y: ry + dy, score: v };
    }
  }
  return best;
}

/** Best integer position within `radius`, then a parabola fit for sub-pixel accuracy. */
function refine(img, T, tw, th, cx, cy, radius, scale) {
  const b = search(img, T, tw, th, cx, cy, radius, scale);
  const f = (x, y) => ncc(img, T, tw, th, x, y, scale);
  const c = b.score;
  const l = f(b.x - 1, b.y);
  const r = f(b.x + 1, b.y);
  const u = f(b.x, b.y - 1);
  const d = f(b.x, b.y + 1);
  const ox = l - 2 * c + r < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (l - r)) / (l - 2 * c + r))) : 0;
  const oy = u - 2 * c + d < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (u - d)) / (u - 2 * c + d))) : 0;
  return { x: b.x + ox, y: b.y + oy, score: c };
}

/**
 * Creates a tracker for an object whose box (pixels of the analysis frames: cx, cy, w, h) is given on `first`.
 * Call step(frame) for each following frame; returns { cx, cy, w, h, scale, confidence, lost }.
 */
function createTracker(first, box) {
  // Template of at most ~40 px a side so big objects stay fast; k = frame px per template px.
  const k = Math.max(1, Math.max(box.w, box.h) / 40);
  const tw = Math.max(9, Math.round(box.w / k)) | 1;
  const th = Math.max(9, Math.round(box.h / k)) | 1;
  const orig = normalise(samplePatch(first, box.cx, box.cy, tw, th, k)).p;
  let tmpl = orig.slice();
  let st = { cx: box.cx, cy: box.cy, scale: 1, vx: 0, vy: 0, lostFor: 0 };

  function step(frame) {
    const s = st.scale * k;
    const px = st.cx + st.vx;
    const py = st.cy + st.vy;
    const extent = Math.max(tw, th) * s;
    const radius = Math.round(Math.min(80, Math.max(12, extent * (st.lostFor ? 1.5 : 0.7))));

    const half = downsample(frame);
    const hr = Math.ceil(radius / 2);
    const coarse = search(half, tmpl, tw, th, px / 2, py / 2, hr, s / 2, hr > 12 ? 2 : 1);
    const c2 = hr > 12 ? refine(half, tmpl, tw, th, coarse.x, coarse.y, 1, s / 2) : coarse;

    let best = { score: -2 };
    for (const ds of [0.96, 1, 1.04]) {
      const r = refine(frame, tmpl, tw, th, c2.x * 2, c2.y * 2, 2, s * ds);
      const score = ds === 1 ? r.score + 0.005 : r.score; // slight preference for no scale change
      if (score > best.score) best = { ...r, score, ds };
    }
    const confidence = Math.max(0, Math.min(1, best.score));
    const lost = confidence < 0.5;
    if (!lost) {
      st = {
        cx: best.x,
        cy: best.y,
        scale: Math.max(0.2, Math.min(5, st.scale * (0.6 + 0.4 * best.ds))),
        vx: 0.7 * (best.x - st.cx) + 0.3 * st.vx,
        vy: 0.7 * (best.y - st.cy) + 0.3 * st.vy,
        lostFor: 0,
      };
      if (confidence > 0.8) {
        const cur = normalise(samplePatch(frame, st.cx, st.cy, tw, th, st.scale * k)).p;
        for (let i = 0; i < tmpl.length; i++) tmpl[i] = 0.85 * tmpl[i] + 0.1 * cur[i] + 0.05 * orig[i];
        tmpl = normalise(tmpl).p;
      }
    } else {
      st = { ...st, vx: st.vx * 0.5, vy: st.vy * 0.5, lostFor: st.lostFor + 1 };
    }
    return { cx: st.cx, cy: st.cy, w: box.w * st.scale, h: box.h * st.scale, scale: st.scale, confidence, lost };
  }

  return { step };
}

/** Light 3-tap smoothing of a finished track to remove jitter. */
function smoothTrack(points) {
  if (points.length < 3) return points;
  return points.map((p, i) => {
    if (i === 0 || i === points.length - 1) return p;
    const a = points[i - 1];
    const b = points[i + 1];
    return { ...p, x: (a.x + 2 * p.x + b.x) / 4, y: (a.y + 2 * p.y + b.y) / 4, s: (a.s + 2 * p.s + b.s) / 4 };
  });
}

module.exports = { createTracker, smoothTrack, samplePatch, normalise, ncc };
