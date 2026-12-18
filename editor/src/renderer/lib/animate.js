// Keyframes and preset animations (in / out / loop) for any visual layer.
import { ANIMATABLE, DEFAULT_TRANSFORM } from './project.js';

// ---------------------------------------------------------------- keyframes
const EPS = 1 / 120;
const smooth = (p) => p * p * (3 - 2 * p);

/** How a keyframe moves on to the next one. */
export const EASINGS = {
  linear: { name: 'Linear', f: (p) => p },
  ease: { name: 'Smooth', f: smooth },
  in: { name: 'Ease in', f: (p) => p * p * p },
  out: { name: 'Ease out', f: (p) => 1 - (1 - p) ** 3 },
  bounce: {
    name: 'Bounce',
    f: (p) => {
      const n = 7.5625; const d = 2.75;
      if (p < 1 / d) return n * p * p;
      if (p < 2 / d) return n * (p -= 1.5 / d) * p + 0.75;
      if (p < 2.5 / d) return n * (p -= 2.25 / d) * p + 0.9375;
      return n * (p -= 2.625 / d) * p + 0.984375;
    },
  },
  elastic: { name: 'Elastic', f: (p) => (p === 0 || p === 1 ? p : 2 ** (-10 * p) * Math.sin((p * 10 - 0.75) * ((2 * Math.PI) / 3)) + 1) },
  overshoot: { name: 'Overshoot', f: (p) => { const c = 1.70158; return 1 + (c + 1) * (p - 1) ** 3 + c * (p - 1) ** 2; } },
  hold: { name: 'Hold', f: () => 0 },
};

export function evalKeyframes(list, t, fallback) {
  if (!list || !list.length) return fallback;
  if (t <= list[0].t) return list[0].v;
  const last = list[list.length - 1];
  if (t >= last.t) return last.v;
  for (let i = 0; i < list.length - 1; i++) {
    const a = list[i];
    const b = list[i + 1];
    if (t >= a.t && t <= b.t) {
      let p = (t - a.t) / Math.max(1e-6, b.t - a.t);
      p = (EASINGS[a.ease] || EASINGS.ease).f(p);
      return a.v + (b.v - a.v) * p;
    }
  }
  return fallback;
}

/** Transform at clip-local time t, keyframes taking precedence over the static values. */
export function transformAt(clip, t) {
  const base = { ...DEFAULT_TRANSFORM, ...(clip.transform || {}) };
  const kf = clip.keyframes || {};
  const out = {};
  for (const k of ANIMATABLE) out[k] = evalKeyframes(kf[k], t, base[k]);
  return out;
}

export const keyframeAt = (list, t) => (list || []).findIndex((k) => Math.abs(k.t - t) < EPS);

/** Sets (or inserts) a keyframe. Mutates clip. */
export function setKeyframe(clip, prop, t, v) {
  clip.keyframes = clip.keyframes || {};
  const list = clip.keyframes[prop] || [];
  const i = keyframeAt(list, t);
  if (i >= 0) list[i] = { ...list[i], v };
  else { list.push({ t, v, ease: 'ease' }); list.sort((a, b) => a.t - b.t); }
  clip.keyframes[prop] = list;
}

export function removeKeyframe(clip, prop, t) {
  const list = clip.keyframes?.[prop];
  if (!list) return;
  const i = keyframeAt(list, t);
  if (i >= 0) list.splice(i, 1);
  if (!list.length) delete clip.keyframes[prop];
}

/** All keyframe times of a clip (for timeline diamonds). */
export const keyframeTimes = (clip) =>
  [...new Set(Object.values(clip.keyframes || {}).flatMap((l) => l.map((k) => Math.round(k.t * 1000) / 1000)))];

// ---------------------------------------------------------------- preset animations
export const ANIM_IN = {
  fade: 'Fade in', pop: 'Pop', zoom: 'Zoom in', zoomBig: 'Zoom from big', slideUp: 'Slide up',
  slideDown: 'Slide down', slideLeft: 'Slide left', slideRight: 'Slide right', rotate: 'Rotate in',
  spin: 'Spin in', bounce: 'Drop bounce', blur: 'Blur in', typewriter: 'Typewriter', flip: 'Flip in',
};
export const ANIM_OUT = {
  fade: 'Fade out', pop: 'Pop out', zoom: 'Zoom out', zoomBig: 'Zoom to big', slideUp: 'Slide up',
  slideDown: 'Slide down', slideLeft: 'Slide left', slideRight: 'Slide right', rotate: 'Rotate out',
  spin: 'Spin out', blur: 'Blur out', typewriter: 'Erase', flip: 'Flip out',
};
export const ANIM_LOOP = {
  pulse: 'Pulse', heartbeat: 'Heartbeat', wiggle: 'Wiggle', swing: 'Swing', float: 'Float',
  blink: 'Blink', shake: 'Shake', spin: 'Rotate', jelly: 'Jelly',
};

const easeOut = (p) => 1 - (1 - p) ** 3;
const backOut = (p) => { const c = 1.70158; return 1 + (c + 1) * (p - 1) ** 3 + c * (p - 1) ** 2; };
function bounceOut(p) {
  const n = 7.5625; const d = 2.75;
  if (p < 1 / d) return n * p * p;
  if (p < 2 / d) return n * (p -= 1.5 / d) * p + 0.75;
  if (p < 2.5 / d) return n * (p -= 2.25 / d) * p + 0.9375;
  return n * (p -= 2.625 / d) * p + 0.984375;
}

/** e: 0 = hidden state, 1 = fully shown. */
function enter(type, p, m) {
  const e = easeOut(p);
  switch (type) {
    case 'fade': m.opacity *= p; break;
    case 'pop': m.scale *= Math.max(0, backOut(p)); m.opacity *= Math.min(1, p * 3); break;
    case 'zoom': m.scale *= 0.3 + 0.7 * e; m.opacity *= p; break;
    case 'zoomBig': m.scale *= 1 + 0.8 * (1 - e); m.opacity *= p; break;
    case 'slideUp': m.dy += 0.25 * (1 - e); m.opacity *= Math.min(1, p * 2); break;
    case 'slideDown': m.dy -= 0.25 * (1 - e); m.opacity *= Math.min(1, p * 2); break;
    case 'slideLeft': m.dx += 0.35 * (1 - e); m.opacity *= Math.min(1, p * 2); break;
    case 'slideRight': m.dx -= 0.35 * (1 - e); m.opacity *= Math.min(1, p * 2); break;
    case 'rotate': m.rotation -= 90 * (1 - e); m.scale *= 0.5 + 0.5 * e; m.opacity *= p; break;
    case 'spin': m.rotation -= 360 * (1 - e); m.scale *= e; break;
    case 'bounce': m.dy -= 0.6 * (1 - bounceOut(p)); break;
    case 'blur': m.blur = Math.max(m.blur, (1 - e) * 12); m.opacity *= Math.min(1, p * 1.5); break;
    case 'typewriter': m.reveal = Math.min(m.reveal, p); break;
    case 'flip': m.scaleX *= Math.cos((1 - e) * Math.PI / 2); break;
    default: break;
  }
}

function loop(type, t, period, m) {
  const w = (2 * Math.PI * t) / Math.max(0.1, period);
  switch (type) {
    case 'pulse': m.scale *= 1 + 0.06 * Math.sin(w); break;
    case 'heartbeat': { const ph = (t / period) % 1; m.scale *= 1 + 0.12 * (Math.exp(-((ph - 0.1) ** 2) / 0.002) + 0.6 * Math.exp(-((ph - 0.3) ** 2) / 0.002)); break; }
    case 'wiggle': m.rotation += 5 * Math.sin(w * 2); break;
    case 'swing': m.rotation += 10 * Math.sin(w); break;
    case 'float': m.dy += 0.02 * Math.sin(w); break;
    case 'blink': m.opacity *= Math.sin(w) > -0.3 ? 1 : 0.15; break;
    case 'shake': m.dx += 0.006 * Math.sin(t * 61); m.dy += 0.006 * Math.cos(t * 47); break;
    case 'spin': m.rotation += (360 * t) / period; break;
    case 'jelly': m.scaleX *= 1 + 0.06 * Math.sin(w * 2); m.scale *= 1 - 0.03 * Math.sin(w * 2); break;
    default: break;
  }
}

/** Modifiers from in/out/loop presets at clip-local time t of a clip lasting dur. */
export function animModifiers(anim, t, dur) {
  const m = { dx: 0, dy: 0, scale: 1, scaleX: 1, rotation: 0, opacity: 1, blur: 0, reveal: 1 };
  if (!anim) return m;
  if (anim.in && anim.in.duration > 0 && t < anim.in.duration) enter(anim.in.type, Math.max(0, t / anim.in.duration), m);
  if (anim.out && anim.out.duration > 0 && t > dur - anim.out.duration) {
    enter(anim.out.type, Math.max(0, (dur - t) / anim.out.duration), m);
  }
  if (anim.loop) loop(anim.loop.type, t, anim.loop.duration || 1, m);
  return m;
}

/** Sets the easing of every keyframe of `keyframes` at time t. Mutates. */
export function setEaseAt(keyframes, t, ease) {
  for (const list of Object.values(keyframes || {})) {
    const i = keyframeAt(list, t);
    if (i >= 0) list[i] = { ...list[i], ease };
  }
}
