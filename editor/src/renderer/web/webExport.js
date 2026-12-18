// Web version export: the same compositor draws every frame, WebCodecs encodes it, mp4-muxer writes the file.
import { Muxer, ArrayBufferTarget } from 'mp4-muxer';
import { Compositor } from '../lib/gl/compositor.js';
import { buildScene } from '../lib/scene.js';
import { PreviewSources } from '../lib/sources.js';
import { layoutMain, mainDuration, clipDuration, hasCurve } from '../lib/project.js';
import { segments } from '../../../electron/speedcurve.js';
import { seekTo, decodeAudio } from './media.js';

/** Frame source that seeks a video element per clip to the exact time of each exported frame. */
class SeekSources extends PreviewSources {
  async prepare(scene) {
    const jobs = [];
    for (const l of [...scene.main, ...scene.layers]) {
      if (l.kind === 'image') {
        const img = this.image(l.media);
        if (!img.complete) jobs.push(img.decode().catch(() => {}));
      }
      if (l.kind !== 'video') continue;
      const el = this.el(`vid:${l.id}`, l.media, 'video', true);
      // A hair past the frame's start time, so the seek lands on that frame and not the one before.
      jobs.push(this.ready(el).then(() => seekTo(el, Math.min(l.srcTime + 0.004, (el.duration || l.srcTime) - 0.001))));
      if (l.matteMediaId) {
        const m = this.media.get(l.matteMediaId);
        if (m) { const me = this.el(`matte:${l.id}`, m, 'video', true); jobs.push(this.ready(me).then(() => seekTo(me, l.srcTime))); }
      }
    }
    await Promise.all(jobs);
  }

  ready(el) {
    if (el.readyState >= 2) return Promise.resolve();
    return new Promise((r) => { el.addEventListener('loadeddata', r, { once: true }); el.addEventListener('error', r, { once: true }); });
  }
}

/** Every clip with sound, mixed offline: same placement, speed, volume and fades as the desktop export. */
async function mixAudio(project, total) {
  const media = new Map(project.media.map((m) => [m.id, m]));
  const layout = layoutMain(project);
  const items = [];
  layout.forEach((l, i) => {
    const prev = layout[i - 1];
    items.push({ ...l.clip, start: l.start, fadeIn: Math.max(l.clip.fadeIn || 0, prev ? prev.transitionOut : 0), fadeOut: Math.max(l.clip.fadeOut || 0, l.transitionOut) });
  });
  items.push(...project.tracks.overlay, ...project.tracks.audio);
  const sources = items.filter((c) => { const m = media.get(c.mediaId); return m && m.hasAudio && m.type !== 'image' && (c.volume ?? 1) > 0 && c.start < total; });
  if (!sources.length) return null;
  const rate = 48000;
  const ctx = new OfflineAudioContext(2, Math.ceil(total * rate), rate);
  const cache = new Map();
  for (const c of sources) {
    const m = media.get(c.mediaId);
    if (!cache.has(m.id)) { const f = window.api.fileFor(m.path); cache.set(m.id, f ? await decodeAudio(f) : null); }
    const buf = cache.get(m.id);
    if (!buf) continue;
    const dur = Math.min(clipDuration(c), total - c.start);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const s = c.start;
    const e = s + dur;
    if (hasCurve(c)) {
      // Speed ramp: automate the playback rate along the curve.
      for (const g of segments(c, 48)) if (g.t0 < dur) src.playbackRate.setValueAtTime((g.s1 - g.s0) / Math.max(1e-6, g.t1 - g.t0), s + g.t0);
    } else src.playbackRate.value = c.speed || 1;
    const g = ctx.createGain();
    const vol = c.volume ?? 1;
    g.gain.setValueAtTime(c.fadeIn > 0 ? 0 : vol, s);
    if (c.fadeIn > 0) g.gain.linearRampToValueAtTime(vol, s + Math.min(c.fadeIn, dur));
    if (c.fadeOut > 0) { g.gain.setValueAtTime(vol, Math.max(s, e - c.fadeOut)); g.gain.linearRampToValueAtTime(0, e); }
    let node = src.connect(g);
    const vk = (c.volumeKeys || []).filter((k) => k.t <= dur);
    if (vk.length) {
      const duck = ctx.createGain();
      duck.gain.setValueAtTime(vk[0].v, s);
      for (const k of vk) duck.gain.linearRampToValueAtTime(k.v, s + k.t);
      node = node.connect(duck);
    }
    node.connect(ctx.destination);
    src.start(s, c.in);
    src.stop(e);
  }
  return ctx.startRendering();
}

async function pickVideoCodec(W, H, fps, bitrate) {
  const level = W * H > 2048 * 1088 ? '33' : '2a';
  const options = [
    { mux: 'avc', codec: `avc1.6400${level}`, avc: { format: 'avc' } },
    { mux: 'avc', codec: `avc1.4d00${level}`, avc: { format: 'avc' } },
    { mux: 'vp9', codec: 'vp09.00.51.08' },
  ];
  for (const o of options) {
    const cfg = { codec: o.codec, width: W, height: H, bitrate, framerate: fps, ...(o.avc ? { avc: o.avc } : {}) };
    try { if ((await VideoEncoder.isConfigSupported(cfg)).supported) return { cfg, mux: o.mux }; } catch { /* next */ }
  }
  throw new Error('This browser cannot encode video. Use Chrome or Edge, or the desktop app.');
}

async function pickAudioCodec() {
  for (const [codec, mux] of [['mp4a.40.2', 'aac'], ['opus', 'opus']]) {
    const cfg = { codec, sampleRate: 48000, numberOfChannels: 2, bitrate: 192000 };
    try { if ((await AudioEncoder.isConfigSupported(cfg)).supported) return { cfg, mux }; } catch { /* next */ }
  }
  return null;
}

export async function exportWeb(project, opts, onProgress, control = {}) {
  if (!('VideoEncoder' in window)) throw new Error('This browser cannot export video. Use Chrome or Edge, or the desktop app.');
  const { width: W, height: H, fps } = opts;
  const total = mainDuration(project);
  if (total <= 0) throw new Error('The main track is empty: add a clip before exporting.');
  const frames = Math.max(1, Math.round(total * fps));
  const bpp = opts.crf <= 18 ? 0.2 : opts.crf <= 21 ? 0.12 : 0.07;
  const started = performance.now();

  const video = await pickVideoCodec(W, H, fps, Math.round(W * H * fps * bpp));
  const audioBuf = await mixAudio(project, frames / fps);
  const audio = audioBuf ? await pickAudioCodec() : null;
  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: { codec: video.mux, width: W, height: H, frameRate: fps },
    ...(audio ? { audio: { codec: audio.mux, sampleRate: 48000, numberOfChannels: 2 } } : {}),
    fastStart: 'in-memory',
  });
  let failure = null;
  const venc = new VideoEncoder({ output: (c, m) => muxer.addVideoChunk(c, m), error: (e) => { failure = e; } });
  venc.configure(video.cfg);

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const comp = new Compositor(canvas);
  const sources = new SeekSources();
  sources.setProject(project);
  sources.H = H;
  try {
    for (let f = 0; f < frames; f++) {
      if (control.cancelled) return { canceled: true };
      if (failure) throw failure;
      const scene = buildScene(project, f / fps);
      await sources.prepare(scene);
      comp.render(scene, sources, { W, H, background: project.settings.background, toScreen: true });
      const frame = new VideoFrame(canvas, { timestamp: Math.round((f * 1e6) / fps), duration: Math.round(1e6 / fps) });
      venc.encode(frame, { keyFrame: f % (fps * 2) === 0 });
      frame.close();
      while (venc.encodeQueueSize > 6) await new Promise((r) => setTimeout(r, 2));
      if (f % 3 === 0 || f === frames - 1) {
        const secs = (performance.now() - started) / 1000;
        onProgress({ progress: ((f + 1) / frames) * 0.95, frame: f + 1, frames, fps: (f + 1) / Math.max(secs, 1e-3) });
      }
      if (f % 60 === 0) comp.gc(30);
    }
    await venc.flush();
    if (audio) {
      const aenc = new AudioEncoder({ output: (c, m) => muxer.addAudioChunk(c, m), error: (e) => { failure = e; } });
      aenc.configure(audio.cfg);
      const L = audioBuf.getChannelData(0);
      const R = audioBuf.numberOfChannels > 1 ? audioBuf.getChannelData(1) : L;
      const N = 4096;
      for (let i = 0; i < audioBuf.length; i += N) {
        const n = Math.min(N, audioBuf.length - i);
        const data = new Float32Array(n * 2);
        data.set(L.subarray(i, i + n), 0);
        data.set(R.subarray(i, i + n), n);
        const ad = new AudioData({ format: 'f32-planar', sampleRate: 48000, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round((i * 1e6) / 48000), data });
        aenc.encode(ad);
        ad.close();
      }
      await aenc.flush();
    }
    if (failure) throw failure;
    muxer.finalize();
    onProgress({ progress: 0.98, frame: frames, frames, fps: frames / ((performance.now() - started) / 1000) });
    const name = opts.suggestedName || 'export.mp4';
    const blob = new Blob([target.buffer], { type: 'video/mp4' });
    await window.api.saveFile(name, blob);
    return { outPath: name, seconds: (performance.now() - started) / 1000, size: blob.size };
  } finally {
    try { venc.close(); } catch { /* closed */ }
    sources.dispose();
    comp.dispose();
  }
}
