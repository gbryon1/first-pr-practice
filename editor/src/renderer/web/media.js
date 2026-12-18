// Browser-side media handling for the web version: probing, thumbnails, filmstrips and waveforms.

const once = (el, ev) => new Promise((resolve, reject) => {
  const ok = () => { cleanup(); resolve(); };
  const bad = () => { cleanup(); reject(new Error(`Could not read this file (${ev})`)); };
  const cleanup = () => { el.removeEventListener(ev, ok); el.removeEventListener('error', bad); };
  el.addEventListener(ev, ok, { once: true });
  el.addEventListener('error', bad, { once: true });
});

export async function seekTo(video, t) {
  if (Math.abs(video.currentTime - t) < 1e-4 && video.readyState >= 2) return;
  const p = once(video, 'seeked');
  video.currentTime = t;
  await p;
}

export function kindOf(file) {
  const t = file.type || '';
  const n = (file.name || '').toLowerCase();
  if (t.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp)$/.test(n)) return 'image';
  if (t.startsWith('audio/') || /\.(mp3|wav|m4a|aac|ogg|opus|flac|weba)$/.test(n)) return 'audio';
  if (t.startsWith('video/') || /\.(mp4|mov|m4v|webm|mkv|avi)$/.test(n)) return 'video';
  return null;
}

let audioCtx = null;
const ctx = () => (audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)());

/** Decoded audio of a file, or null if it has none (or is too big to decode here). */
export async function decodeAudio(file) {
  if (file.size > 600 * 1024 * 1024) return null;
  try { return await ctx().decodeAudioData(await file.arrayBuffer()); } catch { return null; }
}

function waveImage(buffer, w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d');
  const data = buffer.getChannelData(0);
  const step = Math.max(1, Math.floor(data.length / w));
  g.fillStyle = '#5eead4';
  for (let x = 0; x < w; x++) {
    let peak = 0;
    const start = x * step;
    for (let i = start; i < start + step && i < data.length; i += 4) peak = Math.max(peak, Math.abs(data[i]));
    const bh = Math.max(1, peak * h);
    g.fillRect(x, (h - bh) / 2, 1, bh);
  }
  return c.toDataURL('image/png');
}

function frameTo(video, w, h, canvas = document.createElement('canvas')) {
  canvas.width = w;
  canvas.height = h;
  canvas.getContext('2d').drawImage(video, 0, 0, w, h);
  return canvas;
}

/** Same shape as the desktop importer's result: { name, type, duration, width, height, fps, hasAudio, thumb, strip, wave }. */
export async function probe(file, url) {
  const type = kindOf(file);
  if (!type) throw new Error('Unsupported file type');
  const base = { name: file.name, type, fps: 30 };
  if (type === 'image') {
    const img = new Image();
    img.src = url;
    await img.decode();
    const k = 320 / img.naturalWidth;
    const c = document.createElement('canvas');
    c.width = 320;
    c.height = Math.max(2, Math.round(img.naturalHeight * k));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return { ...base, duration: 5, width: img.naturalWidth, height: img.naturalHeight, hasAudio: false, thumb: c.toDataURL('image/jpeg', 0.8) };
  }
  if (type === 'audio') {
    const buf = await decodeAudio(file);
    let duration = buf ? buf.duration : 0;
    if (!buf) {
      const a = document.createElement('audio');
      a.preload = 'metadata';
      a.src = url;
      await once(a, 'loadedmetadata');
      duration = a.duration;
    }
    return { ...base, duration, width: 0, height: 0, hasAudio: true, thumb: null, wave: buf ? waveImage(buf, 1200, 120) : null };
  }
  const v = document.createElement('video');
  v.preload = 'auto';
  v.muted = true;
  v.playsInline = true;
  v.src = url;
  await once(v, 'loadeddata');
  const { duration, videoWidth: width, videoHeight: height } = v;
  const th = Math.max(2, Math.round((320 * height) / width));
  await seekTo(v, Math.min(1, duration / 2));
  const thumb = frameTo(v, 320, th).toDataURL('image/jpeg', 0.8);
  // 12-frame filmstrip for the timeline
  const n = 12;
  const fh = 72;
  const fw = Math.max(2, Math.round((fh * width) / height));
  const strip = document.createElement('canvas');
  strip.width = fw * n;
  strip.height = fh;
  const sg = strip.getContext('2d');
  for (let i = 0; i < n; i++) {
    await seekTo(v, Math.min(duration - 0.05, ((i + 0.5) * duration) / n));
    sg.drawImage(v, i * fw, 0, fw, fh);
  }
  const buf = await decodeAudio(file);
  v.removeAttribute('src');
  v.load();
  return {
    ...base, duration, width, height, hasAudio: !!buf, thumb,
    strip: strip.toDataURL('image/jpeg', 0.75), wave: buf ? waveImage(buf, 1200, 60) : null,
  };
}

/** A still frame of a video at time t, as a PNG blob. */
export async function stillFrame(url, t) {
  const v = document.createElement('video');
  v.muted = true;
  v.preload = 'auto';
  v.src = url;
  await once(v, 'loadeddata');
  await seekTo(v, Math.max(0, Math.min(v.duration - 0.03, t)));
  const c = frameTo(v, v.videoWidth, v.videoHeight);
  return new Promise((r) => c.toBlob(r, 'image/png'));
}

/** WAV file (16-bit PCM) of an AudioBuffer. */
export function wavBlob(buffer) {
  const ch = Math.min(2, buffer.numberOfChannels);
  const len = buffer.length;
  const out = new DataView(new ArrayBuffer(44 + len * ch * 2));
  const w = (o, s) => { for (let i = 0; i < s.length; i++) out.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); out.setUint32(4, 36 + len * ch * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, ch, true);
  out.setUint32(24, buffer.sampleRate, true); out.setUint32(28, buffer.sampleRate * ch * 2, true);
  out.setUint16(32, ch * 2, true); out.setUint16(34, 16, true); w(36, 'data'); out.setUint32(40, len * ch * 2, true);
  const chans = [...Array(ch)].map((_, i) => buffer.getChannelData(i));
  let o = 44;
  for (let i = 0; i < len; i++) {
    for (let c = 0; c < ch; c++) {
      const s = Math.max(-1, Math.min(1, chans[c][i]));
      out.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      o += 2;
    }
  }
  return new Blob([out], { type: 'audio/wav' });
}
