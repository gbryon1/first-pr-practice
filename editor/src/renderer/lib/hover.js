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

function sampleScene(night) {
  const c = document.createElement('canvas');
  c.width = DW;
  c.height = DH;
  const g = c.getContext('2d');
  const sky = g.createLinearGradient(0, 0, 0, DH);
  if (night) { sky.addColorStop(0, '#1e1b4b'); sky.addColorStop(1, '#7c3aed'); } else { sky.addColorStop(0, '#38bdf8'); sky.addColorStop(1, '#fde68a'); }
  g.fillStyle = sky;
  g.fillRect(0, 0, DW, DH);
  g.fillStyle = night ? '#f8fafc' : '#fb923c';
  g.beginPath();
  g.arc(night ? 250 : 230, 52, 24, 0, Math.PI * 2);
  g.fill();
  if (night) {
    g.fillStyle = '#0f172a';
    [[10, 80, 40], [55, 60, 30], [90, 95, 45], [140, 70, 35], [180, 50, 40], [225, 85, 30], [260, 65, 50]].forEach(([x, top, w]) => {
      g.fillRect(x, top, w, DH - top);
      g.fillStyle = '#fde047';
      for (let y = top + 8; y < DH - 10; y += 14) for (let xx = x + 6; xx < x + w - 6; xx += 10) if ((xx * 7 + y) % 3) g.fillRect(xx, y, 4, 6);
      g.fillStyle = '#0f172a';
    });
  } else {
    g.fillStyle = '#15803d';
    g.beginPath(); g.moveTo(0, 150); g.lineTo(80, 85); g.lineTo(150, 140); g.lineTo(220, 75); g.lineTo(320, 145); g.lineTo(320, 180); g.lineTo(0, 180); g.fill();
    g.fillStyle = '#166534';
    g.beginPath(); g.moveTo(0, 170); g.lineTo(120, 125); g.lineTo(260, 165); g.lineTo(320, 150); g.lineTo(320, 180); g.lineTo(0, 180); g.fill();
  }
  return c;
}

class Demo {
  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = DW;
    this.canvas.height = DH;
    this.comp = new Compositor(this.canvas);
    this.samples = { demoA: sampleScene(false), demoB: sampleScene(true) };
    this.text = new TextCache();
    this.thumbs = new Map();
    this.media = [
      { id: 'demoA', type: 'image', width: DW, height: DH, duration: 5, path: 'demoA', name: 'A' },
      { id: 'demoB', type: 'image', width: DW, height: DH, duration: 5, path: 'demoB', name: 'B' },
    ];
    const self = this;
    this.provider = {
      frame(layer) {
        if (layer.kind === 'text') return { ...self.text.get(layer.clip, DH, layer.reveal), key: `t:${layer.id}` };
        const s = self.samples[layer.media.id];
        return s ? { source: s, width: DW, height: DH, version: 1, key: `s:${layer.media.id}` } : null;
      },
    };
  }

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
        return { p, win: null, still: 1 };
      case 'text': {
        p.tracks.main = [A];
        const t = makeTextClip(0, h.preset, null, { text: h.preset || 'Text', duration: 3 });
        t.style = { ...t.style, fontSize: t.style.fontSize * 2.4, y: 0.5 };
        t.transform = { ...DEFAULT_TRANSFORM };
        t.anim = { in: { type: 'pop', duration: 0.45 }, out: null, loop: null };
        p.tracks.text = [t];
        return { p, win: [0, 2.2], still: 1.4 };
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
