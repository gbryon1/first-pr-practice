// The web version's stand-in for the desktop app's main process (window.api).
// Imported files are kept in this browser's IndexedDB so a project survives a reload.
import { probe, stillFrame, decodeAudio, wavBlob, seekTo } from './media.js';
import { smoothTrack } from '../../../electron/tracker.js';

const DESKTOP_ONLY = (what) => new Error(`${what} is available in the desktop app.`);
const DB = 'clipforge-web';
const files = new Map(); // id -> { file, url }
const pending = new Map(); // pathForFile key -> File
const listeners = new Set();
let db = null;
let seq = 0;
const id = () => `${Date.now().toString(36)}${(seq++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

function idb() {
  return new Promise((resolve) => {
    try {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore('files', { keyPath: 'id' });
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
}
const tx = (mode, fn) => new Promise((resolve) => {
  if (!db) { resolve(null); return; }
  try {
    const t = db.transaction('files', mode);
    const req = fn(t.objectStore('files'));
    t.oncomplete = () => resolve(req ? req.result : null);
    t.onerror = () => resolve(null);
  } catch { resolve(null); }
});

function register(fid, file) {
  const url = URL.createObjectURL(file);
  files.set(fid, { file, url });
  return `web:${fid}`;
}
const entry = (path) => (path && path.startsWith('web:') ? files.get(path.slice(4)) : null);

async function addFile(file) {
  const fid = id();
  const path = register(fid, file);
  tx('readwrite', (s) => s.put({ id: fid, name: file.name, type: file.type, blob: file }));
  try {
    return { ...(await probe(file, files.get(fid).url)), path };
  } catch (e) {
    return { path, name: file.name, error: e.message };
  }
}

function pickFiles(accept, multiple) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = multiple;
    input.style.display = 'none';
    document.body.appendChild(input);
    const done = (list) => { input.remove(); resolve(list); };
    input.addEventListener('change', () => done([...(input.files || [])]), { once: true });
    input.addEventListener('cancel', () => done([]), { once: true });
    input.click();
  });
}

let downloads;
async function saveBlob(filename, blob) {
  if (downloads === undefined) downloads = (await window.claude?.use?.('downloads')) || null;
  if (!downloads) throw new Error('Downloads are not available on this page.');
  await downloads.save({ filename, data: blob });
  return filename;
}

const progress = (taskId, p) => { for (const cb of listeners) cb({ taskId, ...(typeof p === 'number' ? { progress: p } : p) }); };

// ------------------------------------------------------------------ motion tracking in a worker
let trackCancel = false;
async function trackObject({ media, tin, tout, t0, box, taskId }) {
  trackCancel = false;
  const e = entry(media.path);
  if (!e) throw new Error('The file for this clip is missing. Import it again.');
  const v = document.createElement('video');
  v.muted = true;
  v.preload = 'auto';
  v.src = e.url;
  await new Promise((r, j) => { v.onloadeddata = r; v.onerror = () => j(new Error('Could not read the video')); });
  const k = Math.min(1, 480 / Math.max(v.videoWidth, v.videoHeight));
  const W = Math.max(32, Math.round((v.videoWidth * k) / 2) * 2);
  const H = Math.max(32, Math.round((v.videoHeight * k) / 2) * 2);
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const g = canvas.getContext('2d', { willReadFrequently: true });
  const fps = 30;
  const toGrey = () => {
    g.drawImage(v, 0, 0, W, H);
    const d = g.getImageData(0, 0, W, H).data;
    const out = new Uint8Array(W * H);
    for (let i = 0, j = 0; j < out.length; i += 4, j++) out[j] = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
    return out;
  };
  const grey = async (t) => {
    await seekTo(v, Math.max(0, Math.min(v.duration - 0.01, t + 0.3 / fps)));
    return toGrey();
  };
  // Fast path: play the video and grab each frame as it is shown (real time instead of a seek per frame).
  // Each frame carries its exact presentation time.
  v.style.cssText = 'position:fixed;left:-10px;top:-10px;width:2px;height:2px;opacity:0;pointer-events:none';
  document.body.appendChild(v);
  const capture = (from, to, onFrame) => new Promise((resolve, reject) => {
    if (!v.requestVideoFrameCallback) { resolve(false); return; }
    let last = -1;
    let stop = false;
    const tick = (_now, meta) => {
      if (stop) return;
      if (trackCancel) { stop = true; v.pause(); reject(new Error('Tracking cancelled')); return; }
      const t = meta.mediaTime;
      if (t > last + 1e-4 && t >= from - 1e-3) { last = t; onFrame(t, toGrey()); }
      if (t >= to - 0.5 / fps || v.ended) { stop = true; v.pause(); resolve(true); return; }
      v.requestVideoFrameCallback(tick);
    };
    seekTo(v, Math.max(0, from)).then(() => {
      v.requestVideoFrameCallback(tick);
      v.playbackRate = 1;
      v.play().catch(() => { stop = true; resolve(false); });
    });
    v.addEventListener('ended', () => { if (!stop) { stop = true; resolve(true); } }, { once: true });
  });
  const worker = new Worker(new URL('./trackWorker.js', import.meta.url), { type: 'module' });
  let n = 0;
  const call = (msg, transfer) => new Promise((resolve, reject) => {
    const tag = ++n;
    const h = (ev) => { if (ev.data.tag === tag) { worker.removeEventListener('message', h); ev.data.error ? reject(new Error(ev.data.error)) : resolve(ev.data.r); } };
    worker.addEventListener('message', h);
    worker.postMessage({ ...msg, tag, W, H }, transfer);
  });
  const pxBox = { cx: box.x * W, cy: box.y * H, w: Math.max(6, box.w * W), h: Math.max(6, box.h * H) };
  const toPoint = (t, r) => ({ t, x: r.cx / W, y: r.cy / H, s: r.scale, c: Math.round(r.confidence * 100) / 100, lost: r.lost || undefined });
  const total = Math.max(1, Math.round((tout - tin) * fps));
  let done = 0;
  try {
    const first = await grey(t0);
    await call({ type: 'init', frame: first.slice(), box: pxBox }, []);
    const fwd = [toPoint(t0, { ...pxBox, scale: 1, confidence: 1 })];
    const back = [];
    const step = async (list, t, f) => {
      list.push(toPoint(t, await call({ type: 'step', frame: f }, [f.buffer])));
      if (++done % 5 === 0) progress(taskId, Math.min(1, done / total));
    };
    // Every frame on a 1/fps grid between `from` and `to`: taken from playback where it kept up,
    // filled in by seeking where it skipped (slow computers), so no frame is ever missed.
    const framesBetween = async (from, to) => {
      const got = [];
      await capture(from, to, (t, f) => got.push({ t, f }));
      const out = [];
      let j = 0;
      for (let t = from; t <= to + 1e-6; t += 1 / fps) {
        if (trackCancel) throw new Error('Tracking cancelled');
        while (j < got.length && got[j].t < t - 0.5 / fps) j++;
        if (j < got.length && Math.abs(got[j].t - t) <= 0.5 / fps) out.push(got[j]);
        else out.push({ t, f: await grey(t) });
      }
      return out;
    };
    const forward = await framesBetween(t0 + 1 / fps, tout - 0.5 / fps);
    for (const { t, f } of forward) {
      if (trackCancel) throw new Error('Tracking cancelled');
      await step(fwd, t, f);
    }
    // Backwards: the frames before the box frame, tracked in reverse order from the same start.
    await call({ type: 'init', frame: first, box: pxBox }, [first.buffer]);
    if (t0 - tin > 0.5 / fps) {
      const earlier = await framesBetween(tin, t0 - 1 / fps);
      for (let i = earlier.length - 1; i >= 0; i--) {
        if (trackCancel) throw new Error('Tracking cancelled');
        await step(back, earlier[i].t, earlier[i].f);
      }
    }
    const points = smoothTrack([...back.reverse(), ...fwd]);
    return { fps, t0, w: box.w, h: box.h, x0: box.x, y0: box.y, points, lostFrames: points.filter((p) => p.lost).length };
  } finally {
    worker.terminate();
    v.pause();
    v.remove();
    v.removeAttribute('src');
    v.load();
  }
}

// ------------------------------------------------------------------ the api
export async function installWebApi() {
  db = await idb();
  const stored = (await tx('readonly', (s) => s.getAll())) || [];
  for (const rec of stored) {
    const file = rec.blob instanceof File ? rec.blob : new File([rec.blob], rec.name, { type: rec.type });
    register(rec.id, file);
  }
  window.api = {
    isWeb: true,
    importMedia: async () => {
      const list = await pickFiles('video/*,audio/*,image/*', true);
      const out = [];
      for (const f of list) out.push(await addFile(f));
      return out;
    },
    pathForFile: (file) => { const k = `pending:${id()}`; pending.set(k, file); return k; },
    importPaths: async (paths) => {
      const out = [];
      for (const p of paths) { const f = pending.get(p); pending.delete(p); if (f) out.push(await addFile(f)); }
      return out;
    },
    mediaUrl: (p) => entry(p)?.url || (p && p.startsWith('blob:') ? p : ''),
    fileFor: (p) => entry(p)?.file || null,
    saveProject: async (project) => {
      const name = `${(project.name || 'Untitled').replace(/[\\/:*?"<>|]+/g, '_')}.clipforge.json`;
      const { filePath, ...data } = project;
      return saveBlob(name, new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    },
    openProject: async () => {
      const [f] = await pickFiles('.json,application/json', false);
      return f ? JSON.parse(await f.text()) : null;
    },
    saveFile: saveBlob,
    saveRecording: async () => { throw DESKTOP_ONLY('Recording a voiceover'); },
    runTool: async ({ op, media, params = {} }) => {
      const e = entry(media.path);
      if (!e) throw new Error('The file for this clip is missing. Import it again.');
      const stem = media.name.replace(/\.[^.]+$/, '');
      if (op === 'freeze') {
        const blob = await stillFrame(e.url, params.time || 0);
        return addFile(new File([blob], `${stem} frame.png`, { type: 'image/png' }));
      }
      if (op === 'extractAudio') {
        const buf = await decodeAudio(e.file);
        if (!buf) throw new Error('This clip has no sound that the browser can read.');
        return addFile(new File([wavBlob(buf)], `${stem} audio.wav`, { type: 'audio/wav' }));
      }
      const names = { reverse: 'Reverse', stabilize: 'Stabilize', denoise: 'Noise reduction', removeBg: 'Background removal', smoothSlow: 'Smooth slow motion' };
      throw DESKTOP_ONLY(names[op] || 'The voice changer');
    },
    transcribe: async () => { throw DESKTOP_ONLY('Auto-captions'); },
    listEncoders: async () => [{ id: 'none', label: 'Browser encoder' }],
    greyFrames: async ({ path, start = 0, end, fps = 4, width = 160, height = 90 }) => {
      const e = entry(path);
      if (!e) throw new Error('The file for this clip is missing. Import it again.');
      const v = document.createElement('video');
      v.muted = true;
      v.preload = 'auto';
      v.src = e.url;
      await new Promise((r, j) => { v.onloadeddata = r; v.onerror = () => j(new Error('Could not read the video')); });
      const c = document.createElement('canvas');
      c.width = width;
      c.height = height;
      const g = c.getContext('2d', { willReadFrequently: true });
      const out = [];
      for (let t = start; t < Math.min(end, v.duration); t += 1 / fps) {
        await seekTo(v, t);
        g.drawImage(v, 0, 0, width, height);
        const d = g.getImageData(0, 0, width, height).data;
        const grey = new Uint8Array(width * height);
        for (let i = 0, j = 0; j < grey.length; i += 4, j++) grey[j] = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
        out.push({ t, data: grey, w: width, h: height });
      }
      v.removeAttribute('src');
      v.load();
      return out;
    },
    audioPcm: async ({ path, start = 0, end, rate = 8000 }) => {
      const e = entry(path);
      if (!e) throw new Error('The file for this clip is missing. Import it again.');
      const buf = await decodeAudio(e.file);
      if (!buf) return new Float32Array(0);
      const stop = Math.min(end ?? buf.duration, buf.duration);
      const len = Math.max(1, Math.ceil((stop - start) * rate));
      const ctx = new OfflineAudioContext(1, len, rate);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      src.start(0, start, stop - start);
      return (await ctx.startRendering()).getChannelData(0);
    },
    trackObject,
    cancelTracking: async () => { trackCancel = true; },
    showItem: async () => {},
    onTaskProgress: (cb) => { listeners.add(cb); return () => listeners.delete(cb); },
  };
}
