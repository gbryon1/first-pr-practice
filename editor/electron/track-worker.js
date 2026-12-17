// Worker thread: decodes a clip with FFmpeg and runs the tracker forwards and backwards from the
// frame where the user drew the box. Posts { type: 'progress' } and finally { type: 'done', track }.
const { parentPort, workerData } = require('worker_threads');
const { spawn } = require('child_process');
const { createTracker, smoothTrack } = require('./tracker');

const { ffmpeg, path, tin, tout, t0, box, fps: srcFps, width: sw, height: sh } = workerData;
const fps = Math.min(30, Math.max(5, Math.round(srcFps || 30)));
const k = Math.min(1, 480 / Math.max(sw, sh));
const W = Math.max(32, Math.round((sw * k) / 2) * 2);
const H = Math.max(32, Math.round((sh * k) / 2) * 2);
const SIZE = W * H;
let cancelled = false;
const procs = new Set();
parentPort.on('message', (m) => { if (m === 'cancel') { cancelled = true; for (const p of procs) p.kill('SIGKILL'); } });

/** Grey frames of [start, end) at `fps`, as Uint8Arrays. */
async function* frames(start, end) {
  const p = spawn(ffmpeg, ['-v', 'error', '-ss', String(Math.max(0, start)), '-i', path, '-t', String(Math.max(0.01, end - start)),
    '-an', '-sn', '-vf', `fps=${fps},scale=${W}:${H}:flags=area,format=gray`, '-f', 'rawvideo', 'pipe:1'], { windowsHide: true });
  procs.add(p);
  let buf = Buffer.alloc(0);
  try {
    for await (const chunk of p.stdout) {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      while (buf.length >= SIZE) {
        yield new Uint8Array(buf.subarray(0, SIZE));
        buf = buf.subarray(SIZE);
      }
      if (cancelled) return;
    }
  } finally { procs.delete(p); p.kill('SIGKILL'); }
}

const img = (data) => ({ data, width: W, height: H });
const pxBox = { cx: box.x * W, cy: box.y * H, w: Math.max(6, box.w * W), h: Math.max(6, box.h * H) };
const toPoint = (t, r) => ({ t, x: r.cx / W, y: r.cy / H, s: r.scale, c: Math.round(r.confidence * 100) / 100, lost: r.lost || undefined });

async function run() {
  const total = Math.max(1, Math.round((tout - tin) * fps));
  let done = 0;
  const progress = () => parentPort.postMessage({ type: 'progress', progress: Math.min(1, done / total) });

  // Forwards from the box frame to the end of the clip.
  const fwd = [];
  let tracker = null;
  let first = null;
  let i = 0;
  for await (const f of frames(t0, tout)) {
    const t = t0 + i / fps;
    if (!tracker) {
      first = f;
      tracker = createTracker(img(f), pxBox);
      fwd.push(toPoint(t, { ...pxBox, scale: 1, confidence: 1 }));
    } else fwd.push(toPoint(t, tracker.step(img(f))));
    i += 1; done += 1;
    if (i % 10 === 0) progress();
    if (cancelled) return null;
  }

  // Backwards from the box frame to the start of the clip.
  // The backward tracker starts from exactly the same frame (and box) as the forward one.
  const back = [];
  if (first && t0 - tin > 1 / fps) {
    const seg = [];
    for await (const f of frames(tin, t0)) { seg.push(f); if (cancelled) return null; }
    // Only frames strictly before the box frame.
    while (seg.length && tin + (seg.length - 1) / fps > t0 - 0.5 / fps) seg.pop();
    if (seg.length) {
      tracker = createTracker(img(first), pxBox);
      for (let j = seg.length - 1; j >= 0; j--) {
        back.push(toPoint(tin + j / fps, tracker.step(img(seg[j]))));
        done += 1;
        if (j % 10 === 0) progress();
        if (cancelled) return null;
      }
    }
  }
  const points = smoothTrack([...back.reverse(), ...fwd]);
  return { fps, t0, w: box.w, h: box.h, x0: box.x, y0: box.y, points, lostFrames: points.filter((p) => p.lost).length };
}

run().then(
  (track) => parentPort.postMessage(cancelled ? { type: 'cancelled' } : { type: 'done', track }),
  (e) => parentPort.postMessage({ type: 'error', error: String(e && e.message ? e.message : e) }),
);
