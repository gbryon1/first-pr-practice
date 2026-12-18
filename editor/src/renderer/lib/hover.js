// Hover previews.
// 1. applyHover(): a temporary copy of the project with the hovered effect / transition / filter / text /
//    sticker / animation applied, plus the time window the main player loops while the mouse is over it.
// 2. Demo: a small shared renderer that animates the same thing on a built-in sample scene for the tiles.
import {
  layoutMain, findClip, clipStart, freeDuration, makeMainClip, makeTextClip, makeSticker, maxTransition,
  DEFAULT_ADJUST, FILTER_PRESETS, TEXT_PRESETS, DEFAULT_TRANSFORM,
} from './project.js';
import { buildScene } from './scene.js';
import { Compositor } from './gl/compositor.js';
import { TextCache } from './draw.js';

const LOOP = 2.5;

const swapClip = (project, track, id, fn) => ({
  ...project,
  tracks: { ...project.tracks, [track]: project.tracks[track].map((c) => (c.id === id ? fn({ ...c }) : c)) },
});

function visualTarget(project, time, selectedId) {
  const f = selectedId && findClip(project, selectedId);
  if (f && (f.track === 'main' || f.track === 'overlay')) return f;
  const l = layoutMain(project).find((x) => time >= x.start && time < x.end);
  return l ? { track: 'main', index: l.index, clip: l.clip } : null;
}

function clipWindow(project, f, time) {
  const cs = clipStart(project, f.clip.id);
  const dur = freeDuration(f.track, f.clip);
  const len = Math.min(LOOP, dur);
  const t0 = Math.max(cs, Math.min(time, cs + dur - len));
  return [t0, t0 + len - 0.02];
}

/**
 * @param hover { kind: 'effect'|'transition'|'filter'|'text'|'sticker'|'anim', ... }
 * @returns {{ project, window: [number, number] | null, time: number } | null}
 */
export function applyHover(project, hover, { time, selectedId }) {
  if (!hover) return null;
  switch (hover.kind) {
    case 'effect': {
      const f = visualTarget(project, time, selectedId);
      if (!f) return null;
      const p = swapClip(project, f.track, f.clip.id, (c) => ({ ...c, effects: [...(c.effects || []), { id: 'hover', type: hover.id, amount: 0.7, speed: 1 }] }));
      return { project: p, window: clipWindow(project, f, time), time };
    }
    case 'filter': {
      const f = visualTarget(project, time, selectedId);
      if (!f) return null;
      const p = swapClip(project, f.track, f.clip.id, (c) => ({ ...c, adjust: { ...DEFAULT_ADJUST, ...FILTER_PRESETS[hover.id] } }));
      return { project: p, window: null, time };
    }
    case 'transition': {
      const main = project.tracks.main;
      if (main.length < 2) return null;
      const sel = selectedId && findClip(project, selectedId);
      let i = sel && sel.track === 'main' && sel.index < main.length - 1 ? sel.index : -1;
      if (i < 0) {
        const lay = layoutMain(project);
        let best = Infinity;
        lay.slice(0, -1).forEach((l) => { const d = Math.abs(l.end - time); if (d < best) { best = d; i = l.index; } });
      }
      const max = maxTransition(main, i);
      const dur = Math.max(0.2, Math.min(main[i].transition?.duration ?? 0.8, max));
      const p = swapClip(project, 'main', main[i].id, (c) => ({ ...c, transition: { type: hover.id, duration: dur } }));
      const next = layoutMain(p)[i + 1];
      return { project: p, window: [Math.max(0, next.start - 0.5), next.start + dur + 0.5], time };
    }
    case 'text':
    case 'sticker': {
      // Nothing under the playhead to put it on: let the player show the demo clip instead.
      if (!visualTarget(project, time, null)) return null;
      const c = hover.kind === 'text' ? makeTextClip(time, hover.preset, null) : makeSticker(hover.emoji, time, null);
      c.id = 'hover-text';
      c.row = 99;
      if (hover.kind === 'text') c.anim = { in: { type: 'pop', duration: 0.45 }, out: null, loop: null };
      const p = { ...project, tracks: { ...project.tracks, text: [...project.tracks.text, c] } };
      return { project: p, window: [time, time + 2.2], time };
    }
    case 'anim': {
      const f = selectedId && findClip(project, selectedId);
      if (!f || f.track === 'audio') return null;
      const cs = clipStart(project, f.clip.id);
      const dur = freeDuration(f.track, f.clip);
      const ad = hover.slot === 'loop' ? 1 : 0.5;
      const anim = { ...(f.clip.anim || {}), [hover.slot]: hover.type ? { type: hover.type, duration: f.clip.anim?.[hover.slot]?.duration || ad } : null };
      const p = swapClip(project, f.track, f.clip.id, (c) => ({ ...c, anim }));
      const d = anim[hover.slot]?.duration || ad;
      let w;
      if (hover.slot === 'in') w = [cs, cs + Math.min(dur, d + 0.8)];
      else if (hover.slot === 'out') w = [Math.max(cs, cs + dur - d - 0.8), cs + dur - 0.02];
      else w = [cs, cs + Math.min(dur, Math.max(LOOP, d * 2))];
      return { project: p, window: w, time };
    }
    default:
      return null;
  }
}

/** Loop time inside a window for a hover that started at wall-clock `since`. */
export function loopTime(win, since, now) {
  const len = Math.max(0.1, win[1] - win[0]);
  return win[0] + (((now - since) / 1000) % len);
}

// ------------------------------------------------------------------ demo renderer for tiles
const DW = 320;
const DH = 180;

// The built-in demo clip: two animated scenes (a sunny landscape and a night city), drawn live so effects,
// transitions and animations always have moving footage to show, even with nothing imported.
const SW = 640;
const SH = 360;
const hash = (n) => { const x = Math.sin(n * 127.1) * 43758.5453; return x - Math.floor(x); };

function drawDay(g, t) {
  const sky = g.createLinearGradient(0, 0, 0, SH);
  sky.addColorStop(0, '#38bdf8');
  sky.addColorStop(1, '#fde68a');
  g.fillStyle = sky;
  g.fillRect(0, 0, SW, SH);
  g.fillStyle = '#fb923c';
  g.beginPath(); g.arc(480, 95 + 8 * Math.sin(t * 0.8), 44, 0, Math.PI * 2); g.fill();
  g.fillStyle = 'rgba(255,255,255,0.9)';
  for (let i = 0; i < 3; i++) {
    const x = ((i * 260 + t * (30 + i * 12)) % (SW + 240)) - 120;
    const y = 50 + i * 38;
    g.beginPath();
    g.ellipse(x, y, 52, 18, 0, 0, Math.PI * 2);
    g.ellipse(x + 34, y - 10, 34, 18, 0, 0, Math.PI * 2);
    g.ellipse(x - 30, y - 6, 28, 14, 0, 0, Math.PI * 2);
    g.fill();
  }
  g.fillStyle = '#15803d';
  g.beginPath(); g.moveTo(0, 300); g.lineTo(160, 170); g.lineTo(300, 280); g.lineTo(440, 150); g.lineTo(640, 290); g.lineTo(640, 360); g.lineTo(0, 360); g.fill();
  g.fillStyle = '#166534';
  g.beginPath(); g.moveTo(0, 340); g.lineTo(240, 250); g.lineTo(520, 330); g.lineTo(640, 300); g.lineTo(640, 360); g.lineTo(0, 360); g.fill();
  // a bouncing ball, so there is always something moving
  const bx = ((70 + t * 110) % (SW + 60)) - 30;
  const by = 318 - Math.abs(Math.sin(t * 3.2)) * 120;
  g.fillStyle = 'rgba(0,0,0,0.25)';
  g.beginPath(); g.ellipse(bx, 336, 20, 5, 0, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#ef4444';
  g.beginPath(); g.arc(bx, by, 18, 0, Math.PI * 2); g.fill();
  g.fillStyle = 'rgba(255,255,255,0.6)';
  g.beginPath(); g.arc(bx - 6, by - 6, 5, 0, Math.PI * 2); g.fill();
}

function drawNight(g, t) {
  const sky = g.createLinearGradient(0, 0, 0, SH);
  sky.addColorStop(0, '#1e1b4b');
  sky.addColorStop(1, '#7c3aed');
  g.fillStyle = sky;
  g.fillRect(0, 0, SW, SH);
  for (let i = 0; i < 60; i++) {
    g.fillStyle = `rgba(255,255,255,${0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * 3 + i * 1.7))})`;
    g.fillRect(hash(i) * SW, hash(i + 99) * 150, 2, 2);
  }
  g.fillStyle = '#f8fafc';
  g.beginPath(); g.arc(520, 70, 30, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#1e1b4b';
  g.beginPath(); g.arc(532, 62, 26, 0, Math.PI * 2); g.fill();
  const blds = [[10, 170, 70], [90, 130, 55], [150, 190, 80], [240, 150, 60], [310, 110, 70], [390, 175, 65], [460, 135, 75], [545, 160, 90]];
  blds.forEach(([x, top, w], bi) => {
    g.fillStyle = '#0f172a';
    g.fillRect(x, top, w, SH - top);
    for (let y = top + 10; y < SH - 50; y += 18) {
      for (let xx = x + 8; xx < x + w - 8; xx += 14) {
        const on = hash(bi * 97 + xx * 3 + y) > 0.35 && (hash(Math.floor(t * 0.7) + xx + y) > 0.08);
        if (on) { g.fillStyle = '#fde047'; g.fillRect(xx, y, 7, 9); }
      }
    }
  });
  g.fillStyle = '#334155';
  g.fillRect(0, 318, SW, 42);
  const cx = ((t * 150) % (SW + 120)) - 60;
  g.fillStyle = '#e11d48';
  g.fillRect(cx - 30, 312, 60, 18);
  g.fillRect(cx - 18, 300, 34, 14);
  g.fillStyle = 'rgba(253,224,71,0.85)';
  g.beginPath(); g.moveTo(cx + 30, 318); g.lineTo(cx + 110, 306); g.lineTo(cx + 110, 334); g.fill();
}

/** Frame source for the demo clip at output height H (each caller gets its own canvases). */
function demoProvider(H) {
  const canvases = {};
  const text = new TextCache();
  const scene = (id) => {
    if (!canvases[id]) { const c = document.createElement('canvas'); c.width = SW; c.height = SH; canvases[id] = { c, v: null }; }
    return canvases[id];
  };
  return {
    frame(layer) {
      if (layer.kind === 'text') return { ...text.get(layer.clip, H, layer.reveal), key: `t:${layer.id}` };
      const id = layer.media && layer.media.id;
      if (id !== 'demoA' && id !== 'demoB') return null;
      const e = scene(id);
      const v = Math.round((layer.lt || 0) * 30);
      if (e.v !== v) { (id === 'demoA' ? drawDay : drawNight)(e.c.getContext('2d'), v / 30); e.v = v; }
      return { source: e.c, width: SW, height: SH, version: `${id}:${v}`, key: `demo:${id}` };
    },
  };
}

class Demo {
  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = DW;
    this.canvas.height = DH;
    this.comp = new Compositor(this.canvas);
    this.thumbs = new Map();
    this.media = [
      { id: 'demoA', type: 'image', width: SW, height: SH, duration: 10, path: 'demoA', name: 'Demo' },
      { id: 'demoB', type: 'image', width: SW, height: SH, duration: 10, path: 'demoB', name: 'Demo' },
    ];
    this.provider = demoProvider(DH);
  }

  /** A frame source for rendering demos at another size (the main player uses this). */
  providerFor(H) { return demoProvider(H); }

  /** The demo scene for `hover` at loop time t. */
  sceneAt(h, t) { return buildScene(this.build(h).p, t); }

  clip(id, out) {
    const c = makeMainClip(this.media.find((m) => m.id === id));
    c.id = `d-${id}`;
    c.out = out;
    return c;
  }

  /** A tiny project demonstrating `hover`, and the time window to loop. */
  build(h) {
    const p = { settings: { width: DW, height: DH, fps: 30, background: 'black' }, media: this.media, tracks: { main: [], overlay: [], text: [], audio: [] } };
    const A = this.clip('demoA', 3);
    switch (h.kind) {
      case 'effect':
        A.effects = [{ id: 'd', type: h.id, amount: 0.75, speed: 1 }];
        p.tracks.main = [A];
        return { p, win: [0, 2.9], still: 1.4 };
      case 'transition': {
        A.out = 2;
        A.transition = { type: h.id, duration: 1.2 };
        p.tracks.main = [A, this.clip('demoB', 2)];
        return { p, win: [0.35, 2.45], still: 1.4 };
      }
      case 'filter':
        A.adjust = { ...DEFAULT_ADJUST, ...FILTER_PRESETS[h.id] };
        p.tracks.main = [A];
        return { p, win: [0, 2.9], still: 1 };
      case 'text': {
        p.tracks.main = [A];
        const t = makeTextClip(0, h.preset, null, { text: h.preset || 'Text', duration: 3 });
        t.style = { ...t.style, fontSize: t.style.fontSize * 2.4, y: 0.5 };
        t.transform = { ...DEFAULT_TRANSFORM };
        t.anim = { in: { type: 'pop', duration: 0.45 }, out: null, loop: null };
        p.tracks.text = [t];
        return { p, win: [0, 2.2], still: 1.4 };
      }
      case 'sticker': {
        p.tracks.main = [A];
        const t = makeSticker(h.emoji, 0, null);
        t.duration = 3;
        t.style = { ...t.style, fontSize: 420 };
        t.transform = { ...DEFAULT_TRANSFORM };
        t.anim = { in: { type: 'pop', duration: 0.45 }, out: null, loop: { type: 'pulse', duration: 1 } };
        p.tracks.text = [t];
        return { p, win: [0, 2.4], still: 1.2 };
      }
      case 'anim': {
        p.tracks.main = [A];
        const t = makeTextClip(0, 'Title', null, { text: 'Hello', duration: 2.5 });
        t.style = { ...t.style, fontSize: 330 };
        t.transform = { ...DEFAULT_TRANSFORM };
        const d = h.slot === 'loop' ? 1 : 0.6;
        t.anim = { in: null, out: null, loop: null, [h.slot]: h.type ? { type: h.type, duration: d } : null };
        p.tracks.text = [t];
        const win = h.slot === 'in' ? [0, d + 0.7] : h.slot === 'out' ? [2.5 - d - 0.7, 2.48] : [0, 2.4];
        return { p, win, still: 1 };
      }
      default:
        p.tracks.main = [A];
        return { p, win: null, still: 1 };
    }
  }

  render(h, t) {
    const { p } = this.build(h);
    this.comp.render(buildScene(p, t), this.provider, { W: DW, H: DH, background: 'black', toScreen: true });
    return this.canvas;
  }

  thumbnail(h) {
    const key = JSON.stringify(h);
    if (!this.thumbs.has(key)) {
      const { still } = this.build(h);
      this.render(h, still);
      this.thumbs.set(key, this.canvas.toDataURL('image/jpeg', 0.85));
    }
    return this.thumbs.get(key);
  }
}

let demo = null;
export function getDemo() {
  if (!demo) {
    try { demo = new Demo(); } catch { demo = null; }
  }
  return demo;
}

export { TEXT_PRESETS };
