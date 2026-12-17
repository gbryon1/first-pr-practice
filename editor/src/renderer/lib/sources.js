// Frame sources for the compositor.
// PreviewSources plays real <video>/<audio> elements in sync with the playhead.
// ExportSources serves exact decoded frames fetched from FFmpeg in the main process.
import { TextCache } from './draw.js';
import { clipDuration, fadeAlpha, srcTimeAt, rateAt, hasCurve } from './project.js';

/** Automated volume (auto-ducking) at clip-local time lt. */
export function duckAt(c, lt) {
  const k = c.volumeKeys;
  if (!k || !k.length) return 1;
  if (lt <= k[0].t) return k[0].v;
  for (let i = 0; i < k.length - 1; i++) {
    if (lt <= k[i + 1].t) return k[i].v + ((k[i + 1].v - k[i].v) * (lt - k[i].t)) / Math.max(1e-6, k[i + 1].t - k[i].t);
  }
  return k[k.length - 1].v;
}

const ZOOMY = new Set(['zoomIn', 'zoomOut', 'pulse', 'swing', 'shake', 'fisheye', 'kaleido', 'split4', 'split9']);
const even = (n) => Math.max(2, Math.round(n / 2) * 2);

/** Size to decode a clip at for an output of W x H: big enough for its largest zoom, never above the source. */
export function decodeSize(clip, media, W, H) {
  const sw = media.width || W;
  const sh = media.height || H;
  let maxScale = Math.max(1, clip.transform?.scale || 1, ...(clip.keyframes?.scale || []).map((k) => k.v));
  if ((clip.effects || []).some((e) => ZOOMY.has(e.type))) maxScale *= 1.4;
  if (clip.fit === 'cover') maxScale *= 1.0;
  const k = Math.min(1, Math.max(W / sw, H / sh) * Math.min(maxScale, 3));
  return { width: even(sw * k), height: even(sh * k) };
}

function loadImage(url) {
  const img = new Image();
  img.src = url;
  return img;
}

export class PreviewSources {
  constructor() {
    this.els = new Map(); // key -> { el, used }
    this.images = new Map();
    this.text = new TextCache();
    this.H = 720;
    this.media = new Map();
  }

  setProject(project) { this.media = new Map(project.media.map((m) => [m.id, m])); }

  el(key, media, kind = 'video', muted = false) {
    let e = this.els.get(key);
    if (e && e.path !== media.path) { this.drop(key); e = null; }
    if (!e) {
      const el = document.createElement(kind);
      el.preload = 'auto';
      el.playsInline = true;
      el.muted = muted;
      el.src = window.api.mediaUrl(media.path);
      e = { el, path: media.path };
      this.els.set(key, e);
    }
    e.used = performance.now();
    return e.el;
  }

  drop(key) {
    const e = this.els.get(key);
    if (!e) return;
    e.el.pause();
    e.el.removeAttribute('src');
    e.el.load();
    this.els.delete(key);
  }

  image(media) {
    let img = this.images.get(media.id);
    if (!img || img.dataset.path !== media.path) {
      img = loadImage(window.api.mediaUrl(media.path));
      img.dataset.path = media.path;
      this.images.set(media.id, img);
    }
    return img;
  }

  frame(layer) {
    if (layer.kind === 'text') return { ...this.text.get(layer.clip, this.H, layer.reveal), key: `txt:${layer.id}` };
    if (layer.kind === 'image') {
      const img = this.image(layer.media);
      if (!img.complete || !img.naturalWidth) return null;
      return { source: img, width: img.naturalWidth, height: img.naturalHeight, version: img.dataset.path, key: `img:${layer.media.id}` };
    }
    const el = this.el(`vid:${layer.id}`, layer.media);
    // While seeking, keep showing the last good frame instead of flashing black.
    if (el.readyState < 2 || !el.videoWidth) return { stale: true, key: `vid:${layer.id}` };
    return { source: el, width: el.videoWidth, height: el.videoHeight, key: `vid:${layer.id}` };
  }

  matte(layer) {
    const m = this.media.get(layer.matteMediaId);
    if (!m) return null;
    const el = this.el(`matte:${layer.id}`, m, 'video', true);
    if (el.readyState < 2 || !el.videoWidth || el.seeking) return { stale: true, key: `matte:${layer.id}` };
    return { source: el, width: el.videoWidth, height: el.videoHeight, key: `matte:${layer.id}` };
  }

  static sync(el, desired, rate, playing, volume) {
    el.volume = Math.max(0, Math.min(1, volume));
    if (playing) {
      if (Math.abs(el.playbackRate - rate) > 1e-3) el.playbackRate = rate;
      if (el.paused) {
        if (Math.abs(el.currentTime - desired) > 0.05) el.currentTime = desired;
        el.play().catch(() => {});
      } else if (Math.abs(el.currentTime - desired) > 0.3) el.currentTime = desired;
    } else {
      if (!el.paused) el.pause();
      if (!el.seeking && Math.abs(el.currentTime - desired) > 0.02) el.currentTime = desired;
    }
  }

  /** Keeps media elements in step with the playhead and pauses everything else. */
  syncAll(scene, project, t, playing, { mute = false } = {}) {
    const gain = mute ? 0 : 1;
    const active = new Set();
    const mainVol = (i) => (scene.transition ? (i === 0 ? 1 - scene.transition.p : scene.transition.p) : 1);
    const visual = [...scene.main.map((l, i) => ({ l, v: mainVol(i) })), ...scene.layers.map((l) => ({ l, v: 1 }))];
    for (const { l, v } of visual) {
      if (l.kind !== 'video') continue;
      const key = `vid:${l.id}`;
      const el = this.el(key, l.media);
      active.add(key);
      const vol = l.media.hasAudio ? (l.clip.volume ?? 1) * fadeAlpha(l.lt, l.dur, l.clip.fadeIn, l.clip.fadeOut) * duckAt(l.clip, l.lt) * v : 0;
      PreviewSources.sync(el, l.srcTime, l.rate || 1, playing, vol * gain);
      if (l.matteMediaId) {
        const m = this.media.get(l.matteMediaId);
        if (m) {
          const mk = `matte:${l.id}`;
          active.add(mk);
          PreviewSources.sync(this.el(mk, m, 'video', true), l.srcTime, l.rate || 1, playing, 0);
        }
      }
    }
    for (const c of project.tracks.audio) {
      const dur = clipDuration(c);
      if (t < c.start || t >= c.start + dur) continue;
      const m = this.media.get(c.mediaId);
      if (!m) continue;
      const key = `aud:${c.id}`;
      active.add(key);
      const lt = t - c.start;
      PreviewSources.sync(this.el(key, m, 'audio'), srcTimeAt(c, lt), rateAt(c, lt), playing, c.volume * fadeAlpha(lt, dur, c.fadeIn, c.fadeOut) * duckAt(c, lt) * gain);
    }
    const now = performance.now();
    for (const [key, e] of this.els) {
      if (active.has(key)) continue;
      if (!e.el.paused) e.el.pause();
      if (now - e.used > 8000) this.drop(key);
    }
    this.text.prune(new Set(scene.layers.filter((l) => l.kind === 'text').map((l) => l.id)));
    return active;
  }

  /**
   * Gets videos that are about to appear ready: loads them and seeks them to their first frame while paused,
   * so cuts and transitions don't flash black while a video element starts up.
   */
  prime(sceneAhead, activeKeys, lookahead) {
    const ready = [];
    for (const l of [...sceneAhead.main, ...sceneAhead.layers]) {
      if (l.kind !== 'video') continue;
      const key = `vid:${l.id}`;
      if (activeKeys.has(key)) continue;
      const el = this.el(key, l.media);
      if (!el.paused) el.pause();
      // Seek once, to the frame the clip will show when it first appears (not a moving target).
      const target = srcTimeAt(l.clip, Math.max(0, l.lt - lookahead));
      if (!el.seeking && Math.abs(el.currentTime - target) > 0.04) el.currentTime = target;
      else if (!el.seeking && el.readyState >= 2 && el.videoWidth) ready.push({ key, el });
    }
    return ready;
  }

  dispose() { for (const k of [...this.els.keys()]) this.drop(k); }
}

export class ExportSources {
  constructor(project, W, H) {
    this.W = W;
    this.H = H;
    this.text = new TextCache();
    this.images = new Map();
    this.frames = new Map();
    this.mattes = new Map();
    this.version = 0;
    this.media = new Map(project.media.map((m) => [m.id, m]));
  }

  async preload(project) {
    const used = new Set([...project.tracks.main, ...project.tracks.overlay].map((c) => c.mediaId));
    await Promise.all([...used].map(async (id) => {
      const m = this.media.get(id);
      if (!m || m.type !== 'image') return;
      const img = loadImage(window.api.mediaUrl(m.path));
      await img.decode();
      this.images.set(id, img);
    }));
    await document.fonts.ready;
  }

  /** Frame requests for the video layers of a scene. */
  requests(scene, fps) {
    const reqs = [];
    for (const l of [...scene.main, ...scene.layers]) {
      if (l.kind !== 'video') continue;
      const size = decodeSize(l.clip, l.media, this.W, this.H);
      // Constant speed: decode at the timeline rate, frame k = local time k / fps. With a speed curve: decode the
      // source at its own rate and pick the frame for this exact source time (always moving forwards).
      const curve = hasCurve(l.clip);
      const dfps = curve ? Math.min(60, Math.max(1, Math.round(l.media.fps || 30))) : fps;
      const k = curve ? Math.max(0, Math.round((l.srcTime - l.clip.in) * dfps)) : Math.max(0, Math.round(l.lt * fps));
      const base = { in: l.clip.in, out: l.clip.out, speed: curve ? 1 : l.clip.speed || 1, fps: dfps, k };
      reqs.push({ layer: l.id, kind: 'frame', ...base, ...size, path: l.media.path, key: `${l.id}|${l.media.path}|${l.clip.in}|${l.clip.out}|${curve ? 'curve' : l.clip.speed}` });
      const mm = l.matteMediaId && this.media.get(l.matteMediaId);
      if (mm) reqs.push({ layer: l.id, kind: 'matte', ...base, ...size, path: mm.path, gray: true, key: `m|${l.id}|${mm.path}|${l.clip.in}|${l.clip.out}` });
    }
    return reqs;
  }

  accept(reqs, frames) {
    this.frames.clear();
    this.mattes.clear();
    reqs.forEach((r, i) => {
      if (!frames[i]) return;
      this.version += 1;
      const f = { data: frames[i], width: r.width, height: r.height, version: this.version };
      (r.kind === 'matte' ? this.mattes : this.frames).set(r.layer, f);
    });
  }

  frame(layer) {
    if (layer.kind === 'text') return { ...this.text.get(layer.clip, this.H, layer.reveal), key: `txt:${layer.id}` };
    if (layer.kind === 'image') {
      const img = this.images.get(layer.media.id);
      return img ? { source: img, width: img.naturalWidth, height: img.naturalHeight, version: 1, key: `img:${layer.media.id}` } : null;
    }
    const f = this.frames.get(layer.id);
    return f ? { ...f, key: `vid:${layer.id}` } : null;
  }

  matte(layer) {
    const f = this.mattes.get(layer.id);
    return f ? { ...f, key: `matte:${layer.id}` } : null;
  }
}
