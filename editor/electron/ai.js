// Main-process side of the AI features: owns the worker, splits work into frames and assembles results.
const { Worker } = require('worker_threads');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const { FFMPEG, renderAudioMix, cacheName, cached } = require('./ffmpeg');

let worker = null;
let seq = 0;
const pending = new Map();

function getWorker(cacheDir) {
  if (worker) return worker;
  const file = path.join(__dirname, 'ai-worker.mjs').replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
  worker = new Worker(file, { workerData: { cacheDir } });
  worker.on('message', (m) => {
    const p = pending.get(m.id);
    if (!p) return;
    if (m.type === 'progress') p.onProgress && p.onProgress(m);
    else {
      pending.delete(m.id);
      if (m.type === 'done') p.resolve(m.result);
      else p.reject(new Error(m.error));
    }
  });
  worker.on('error', (e) => {
    for (const p of pending.values()) p.reject(e);
    pending.clear();
    worker = null;
  });
  return worker;
}

function call(cacheDir, msg, onProgress, transfer) {
  const w = getWorker(cacheDir);
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, onProgress });
    w.postMessage({ ...msg, id }, transfer || []);
  });
}

/** Splits long Whisper segments into short caption lines, sharing time out by length. */
function toCaptions(chunks, maxWords = 7) {
  const out = [];
  for (const c of chunks || []) {
    const [s, e0] = c.timestamp || [];
    const text = String(c.text || '').trim();
    if (!text || s === undefined || s === null) continue;
    const e = e0 ?? s + 2;
    const words = text.split(/\s+/);
    const groups = [];
    for (let i = 0; i < words.length; i += maxWords) groups.push(words.slice(i, i + maxWords).join(' '));
    const totalLen = groups.reduce((n, g) => n + g.length, 0) || 1;
    let t = s;
    for (const g of groups) {
      const d = ((e - s) * g.length) / totalLen;
      out.push({ start: t, end: t + d, text: g });
      t += d;
    }
  }
  return out;
}

async function transcribeProject({ project, total, model, language, cacheDir }, onProgress) {
  const audio = await renderAudioMix(project, total);
  const result = await call(cacheDir, { type: 'transcribe', audio, model, language }, onProgress, [audio.buffer]);
  return toCaptions(result.chunks);
}

/**
 * Background removal: writes a grayscale matte video with the same timing as the source.
 * White = keep, black = transparent. The compositor uses it as the clip's alpha.
 */
async function removeBackground({ info, model, cacheDir }, onProgress) {
  const out = cacheName(info.path, `matte-${model}`, '.mp4');
  return cached(out, async (tmp) => {
    const k = Math.min(1, 512 / Math.max(info.width, info.height));
    const w = Math.max(2, Math.round((info.width * k) / 2) * 2);
    const h = Math.max(2, Math.round((info.height * k) / 2) * 2);
    const fps = Math.min(60, Math.max(1, info.fps || 30));
    const size = w * h * 4;
    const dec = spawn(FFMPEG, ['-v', 'error', '-i', info.path, '-an', '-vf', `fps=${fps},scale=${w}:${h},format=rgba`,
      '-f', 'rawvideo', 'pipe:1'], { windowsHide: true });
    const enc = spawn(FFMPEG, ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${w}x${h}`, '-r', String(fps),
      '-i', 'pipe:0', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '12', '-pix_fmt', 'yuv420p', tmp], { windowsHide: true });
    let encErr = '';
    enc.stderr.on('data', (d) => { encErr += d; });
    const encDone = new Promise((res, rej) => enc.on('close', (c) => (c === 0 ? res() : rej(new Error(`Matte encode failed: ${encErr}`)))));
    const totalFrames = Math.max(1, Math.round(info.duration * fps));
    let buf = Buffer.alloc(0);
    let n = 0;
    for await (const chunk of dec.stdout) {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      while (buf.length >= size) {
        const frame = Uint8Array.from(buf.subarray(0, size));
        buf = buf.subarray(size);
        const mask = await call(cacheDir, { type: 'segment', data: frame, width: w, height: h, model },
          (m) => onProgress && onProgress({ stage: m.stage, progress: m.progress }), [frame.buffer]);
        if (!enc.stdin.write(Buffer.from(mask.buffer, mask.byteOffset, mask.byteLength))) {
          await new Promise((r) => enc.stdin.once('drain', r));
        }
        n += 1;
        if (onProgress) onProgress({ stage: 'Removing background', progress: Math.min(1, n / totalFrames) });
      }
    }
    enc.stdin.end();
    await encDone;
  });
}

function shutdown() { if (worker) { worker.terminate(); worker = null; } }

module.exports = { transcribeProject, removeBackground, toCaptions, shutdown };
