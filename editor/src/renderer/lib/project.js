import sc from '../../../electron/speedcurve.js';

// Project data model (v2) and pure helpers.
//
// project = {
//   version: 2, name,
//   settings: { width, height, fps, aspect, background: 'black' | 'blur' | '#rrggbb' },
//   media:  [{ id, path, name, type: 'video'|'audio'|'image', duration, width, height, hasAudio,
//              thumb, strip, wave, hidden?, derivedFrom?, op? }],
//   tracks: {
//     main:    [VisualClip + { transition: { type, duration } | null }]   magnetic, back to back
//     overlay: [VisualClip + { start, row }]                              picture-in-picture layers
//     text:    [TextClip]                                                 text, captions and stickers
//     audio:   [AudioClip]
//   }
// }
// VisualClip = { id, mediaId, in, out, speed, volume, fadeIn, fadeOut,
//                transform: { x, y, scale, rotation, opacity }, keyframes: { prop: [{ t, v }] },
//                adjust, filter, effects: [{ id, type, amount }], anim: { in, out, loop },
//                mask, chroma, blend, fit, background, maskMediaId }

export const ASPECTS = {
  '16:9': { width: 1920, height: 1080, label: 'Landscape 16:9' },
  '9:16': { width: 1080, height: 1920, label: 'Vertical 9:16' },
  '1:1': { width: 1080, height: 1080, label: 'Square 1:1' },
  '4:5': { width: 1080, height: 1350, label: 'Portrait 4:5' },
  '4:3': { width: 1440, height: 1080, label: 'Classic 4:3' },
  '21:9': { width: 2560, height: 1080, label: 'Cinema 21:9' },
};

export const DEFAULT_ADJUST = {
  brightness: 0, contrast: 1, saturation: 1, hue: 0, temperature: 0, tint: 0,
  highlights: 0, shadows: 0, sharpen: 0, blur: 0, vignette: 0,
};

export const FILTER_PRESETS = {
  None: {},
  Vivid: { contrast: 1.15, saturation: 1.45 },
  Mono: { saturation: 0, contrast: 1.15 },
  Noir: { saturation: 0, contrast: 1.5, brightness: -0.08, vignette: 0.7 },
  Faded: { contrast: 0.8, saturation: 0.7, brightness: 0.06, shadows: 0.2 },
  Warm: { temperature: 0.35, saturation: 1.15 },
  Cool: { temperature: -0.35, saturation: 1.05 },
  Golden: { temperature: 0.5, tint: 0.1, contrast: 1.1, saturation: 1.2, highlights: -0.1 },
  Teal: { temperature: -0.2, tint: -0.15, contrast: 1.2, saturation: 1.1 },
  Dreamy: { blur: 0.8, brightness: 0.08, saturation: 1.2, contrast: 0.9 },
  Cinematic: { contrast: 1.25, saturation: 0.85, vignette: 0.6, brightness: -0.04, temperature: -0.1 },
  Retro: { temperature: 0.3, saturation: 0.75, contrast: 0.9, shadows: 0.15, vignette: 0.4 },
  Moody: { brightness: -0.1, contrast: 1.3, saturation: 0.7, temperature: -0.15, vignette: 0.5 },
  Pop: { saturation: 1.8, contrast: 1.2, sharpen: 0.5 },
  Crisp: { sharpen: 0.8, contrast: 1.1 },
  Pastel: { brightness: 0.12, contrast: 0.8, saturation: 0.8, tint: 0.1 },
};

export const FONTS = ['Inter, Arial, sans-serif', 'Arial Black, Impact, sans-serif', 'Impact, sans-serif',
  'Georgia, serif', 'Times New Roman, serif', 'Courier New, monospace', 'Trebuchet MS, sans-serif',
  'Verdana, sans-serif', 'Brush Script MT, cursive', 'Comic Sans MS, cursive'];

export const TEXT_PRESETS = {
  Title: { fontSize: 120, fontWeight: 800, color: '#ffffff', stroke: '#000000', strokeWidth: 6, background: '' },
  Subtitle: { fontSize: 60, fontWeight: 600, color: '#ffffff', stroke: '', strokeWidth: 0, background: 'rgba(0,0,0,0.6)', y: 0.85 },
  Neon: { fontSize: 110, fontWeight: 800, color: '#a5f3fc', stroke: '', strokeWidth: 0, background: '', shadow: '#22d3ee' },
  Label: { fontSize: 64, fontWeight: 700, color: '#111111', stroke: '', strokeWidth: 0, background: '#facc15' },
  Bold: { fontSize: 130, fontWeight: 800, fontFamily: 'Impact, sans-serif', color: '#facc15', stroke: '#000000', strokeWidth: 8 },
  Caption: { fontSize: 72, fontWeight: 800, color: '#ffffff', stroke: '#000000', strokeWidth: 7, background: '', y: 0.78 },
  Retro: { fontSize: 110, fontWeight: 800, fontFamily: 'Georgia, serif', color: '#fb7185', stroke: '#fde68a', strokeWidth: 4, shadow: '#f97316' },
  Minimal: { fontSize: 72, fontWeight: 400, color: '#ffffff', stroke: '', strokeWidth: 0, background: '' },
};

export const DEFAULT_TEXT_STYLE = {
  fontFamily: FONTS[0], fontSize: 96, fontWeight: 800, color: '#ffffff', stroke: '#000000', strokeWidth: 5,
  background: '', shadow: '', align: 'center', x: 0.5, y: 0.5, italic: false, letterSpacing: 0,
};

export const DEFAULT_TRANSFORM = { x: 0.5, y: 0.5, scale: 1, rotation: 0, opacity: 1 };
export const ANIMATABLE = ['x', 'y', 'scale', 'rotation', 'opacity'];
export const DEFAULT_MASK = { type: 'none', x: 0.5, y: 0.5, w: 0.5, h: 0.5, rotation: 0, feather: 0.05, invert: false };
export const DEFAULT_CHROMA = { enabled: false, color: '#00ff00', similarity: 0.3, smoothness: 0.08, spill: 0.5 };
export const BLEND_MODES = ['normal', 'screen', 'multiply', 'overlay', 'lighten', 'darken', 'add', 'difference', 'softlight'];

let counter = 0;
export const uid = (p = 'id') => `${p}_${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export function newProject(aspect = '16:9') {
  const a = ASPECTS[aspect];
  return {
    version: 2,
    name: 'Untitled',
    settings: { width: a.width, height: a.height, fps: 30, aspect, background: 'black' },
    media: [],
    tracks: { main: [], overlay: [], text: [], audio: [] },
  };
}

/** Upgrades older project files in place. */
export function migrate(p) {
  if (!p || !p.tracks) return newProject();
  p.tracks.overlay = p.tracks.overlay || [];
  p.tracks.text = p.tracks.text || [];
  p.tracks.audio = p.tracks.audio || [];
  p.settings.background = p.settings.background || 'black';
  for (const c of p.tracks.main) normalizeVisual(c);
  for (const c of p.tracks.overlay) { normalizeVisual(c); c.row = c.row ?? 0; }
  for (const c of p.tracks.text) {
    c.row = c.row ?? 0;
    c.style = { ...DEFAULT_TEXT_STYLE, ...c.style };
    c.transform = { ...DEFAULT_TRANSFORM, x: c.style.x, y: c.style.y, ...(c.transform || {}) };
    c.keyframes = c.keyframes || {};
    c.anim = c.anim || { in: null, out: null, loop: null };
  }
  for (const c of p.tracks.audio) { c.row = c.row ?? 0; }
  p.version = 2;
  return p;
}

function normalizeVisual(c) {
  c.transform = { ...DEFAULT_TRANSFORM, ...(c.transform || {}) };
  c.keyframes = c.keyframes || {};
  c.adjust = { ...DEFAULT_ADJUST, ...(c.adjust || {}) };
  c.effects = c.effects || [];
  c.anim = c.anim || { in: null, out: null, loop: null };
  c.mask = { ...DEFAULT_MASK, ...(c.mask || {}) };
  c.chroma = { ...DEFAULT_CHROMA, ...(c.chroma || {}) };
  c.blend = c.blend || 'normal';
  c.fit = c.fit || 'contain';
  c.transition = c.transition || null;
  return c;
}

export const { srcTimeAt, rateAt, hasCurve, sliceCurve, presetCurve, PRESETS: SPEED_PRESETS } = sc;
export const clipDuration = (c) => sc.clipDuration(c);
/** Average speed of a clip (source seconds per timeline second). */
export const avgSpeed = (c) => (c.out - c.in) / Math.max(1e-6, sc.clipDuration(c));

/** Longest transition allowed between main clips i and i+1. */
export function maxTransition(main, i) {
  if (i < 0 || i >= main.length - 1) return 0;
  return Math.max(0, Math.min(clipDuration(main[i]), clipDuration(main[i + 1])) / 2 - 0.05);
}

export const transitionDuration = (main, i) =>
  (main[i] && main[i].transition && i < main.length - 1
    ? Math.min(main[i].transition.duration, maxTransition(main, i)) : 0);

/** Main track clips with their timeline position. Transitions overlap the next clip onto the previous one. */
export function layoutMain(project) {
  const main = project.tracks.main;
  let t = 0;
  return main.map((clip, i) => {
    const start = t;
    const end = start + clipDuration(clip);
    const tr = transitionDuration(main, i);
    t = end - tr;
    return { clip, start, end, index: i, transitionOut: tr, transitionIn: i > 0 ? transitionDuration(main, i - 1) : 0 };
  });
}

export function mainDuration(project) {
  const l = layoutMain(project);
  return l.length ? l[l.length - 1].end : 0;
}

export const freeDuration = (track, c) => (track === 'text' ? c.duration : clipDuration(c));

export function timelineEnd(project) {
  let end = mainDuration(project);
  for (const c of project.tracks.overlay) end = Math.max(end, c.start + clipDuration(c));
  for (const c of project.tracks.text) end = Math.max(end, c.start + c.duration);
  for (const c of project.tracks.audio) end = Math.max(end, c.start + clipDuration(c));
  return end;
}

function visualBase(media) {
  return normalizeVisual({
    id: uid('clip'), mediaId: media.id, in: 0, out: media.type === 'image' ? 5 : media.duration,
    speed: 1, volume: 1, fadeIn: 0, fadeOut: 0, filter: 'None',
  });
}

export function makeMainClip(media) { return visualBase(media); }

export function makeOverlayClip(media, start, project) {
  const c = visualBase(media);
  c.start = start;
  c.transform.scale = 0.45;
  c.transform.x = 0.72;
  c.transform.y = 0.3;
  c.row = freeRow(project.tracks.overlay, 'overlay', start, clipDuration(c));
  return c;
}

export function makeAudioClip(media, start = 0, project) {
  const c = { id: uid('aud'), mediaId: media.id, start, in: 0, out: media.duration, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0 };
  c.row = project ? freeRow(project.tracks.audio, 'audio', start, clipDuration(c)) : 0;
  return c;
}

export function makeTextClip(start = 0, preset, project, extra = {}) {
  const p = preset ? TEXT_PRESETS[preset] : {};
  const c = {
    id: uid('txt'), start, duration: 3, text: preset === 'Subtitle' ? 'Your subtitle here' : 'Your text',
    style: { ...DEFAULT_TEXT_STYLE, ...p }, fadeIn: 0, fadeOut: 0,
    transform: { ...DEFAULT_TRANSFORM }, keyframes: {}, anim: { in: { type: 'fade', duration: 0.4 }, out: { type: 'fade', duration: 0.4 }, loop: null },
    ...extra,
  };
  c.transform = { ...DEFAULT_TRANSFORM, x: c.style.x, y: c.style.y };
  c.row = project ? freeRow(project.tracks.text, 'text', start, c.duration) : 0;
  return c;
}

export function makeSticker(emoji, start, project) {
  return makeTextClip(start, null, project, {
    kind: 'sticker', text: emoji,
    style: { ...DEFAULT_TEXT_STYLE, fontSize: 260, stroke: '', strokeWidth: 0, x: 0.5, y: 0.5, fontFamily: 'Apple Color Emoji, Segoe UI Emoji, Noto Color Emoji, sans-serif' },
    anim: { in: { type: 'pop', duration: 0.4 }, out: { type: 'fade', duration: 0.3 }, loop: { type: 'pulse', duration: 1 } },
  });
}

/** First row (from 0) where [start, start+dur) does not overlap another clip. */
export function freeRow(clips, track, start, dur, ignoreId) {
  for (let row = 0; row < 50; row++) {
    const clash = clips.some((c) => c.id !== ignoreId && (c.row ?? 0) === row &&
      start < c.start + freeDuration(track, c) - 1e-3 && c.start < start + dur - 1e-3);
    if (!clash) return row;
  }
  return 50;
}

export const rowCount = (clips) => clips.reduce((m, c) => Math.max(m, (c.row ?? 0) + 1), 0);

export function findClip(project, id) {
  for (const track of ['main', 'overlay', 'text', 'audio']) {
    const i = project.tracks[track].findIndex((c) => c.id === id);
    if (i >= 0) return { track, index: i, clip: project.tracks[track][i] };
  }
  return null;
}

/** Timeline start time of any clip. */
export function clipStart(project, id) {
  const f = findClip(project, id);
  if (!f) return 0;
  if (f.track === 'main') return layoutMain(project)[f.index].start;
  return f.clip.start;
}

function splitKeyframes(kf, at) {
  const a = {};
  const b = {};
  for (const [k, list] of Object.entries(kf || {})) {
    a[k] = list.filter((p) => p.t <= at);
    b[k] = list.filter((p) => p.t > at).map((p) => ({ ...p, t: p.t - at }));
  }
  return [a, b];
}

/** Splits a clip at timeline time t. Mutates the draft project; returns the new clip id or null. */
export function splitAt(project, id, t) {
  const found = findClip(project, id);
  if (!found) return null;
  const { track, index, clip } = found;
  const MIN = 0.05;
  const start = track === 'main' ? layoutMain(project)[index].start : clip.start;
  const dur = freeDuration(track, clip);
  if (t <= start + MIN || t >= start + dur - MIN) return null;
  const local = t - start;
  const b = { ...structuredClone(clip), id: uid(track) };
  if (clip.keyframes) [clip.keyframes, b.keyframes] = splitKeyframes(clip.keyframes, local);
  if (track === 'text') {
    b.start = t;
    b.duration = dur - local;
    clip.duration = local;
  } else {
    const cut = srcTimeAt(clip, local);
    if (hasCurve(clip)) {
      const L = clip.out - clip.in;
      const uc = (cut - clip.in) / L;
      b.speedCurve = sliceCurve(clip.speedCurve, uc, 1);
      clip.speedCurve = sliceCurve(clip.speedCurve, 0, uc);
    }
    b.in = cut;
    b.fadeIn = 0;
    clip.out = cut;
    clip.fadeOut = 0;
    if (track !== 'main') b.start = t;
    if (track === 'main') { b.transition = clip.transition; clip.transition = null; }
  }
  if (clip.anim) { b.anim = { ...clip.anim, in: null }; clip.anim = { ...clip.anim, out: null }; }
  project.tracks[track].splice(index + 1, 0, b);
  return b.id;
}

export function removeClip(project, id) {
  const f = findClip(project, id);
  if (!f) return;
  project.tracks[f.track].splice(f.index, 1);
  if (f.track === 'main' && f.index > 0 && f.index === project.tracks.main.length) {
    project.tracks.main[f.index - 1].transition = null;
  }
}

export function fadeAlpha(lt, dur, fadeIn, fadeOut) {
  let a = 1;
  if (fadeIn > 0) a = Math.min(a, lt / fadeIn);
  if (fadeOut > 0) a = Math.min(a, (dur - lt) / fadeOut);
  return Math.max(0, Math.min(1, a));
}

export function fmtTime(t, withFrames = true) {
  t = Math.max(0, t);
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60);
  const cs = Math.floor((t % 1) * 100);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}${withFrames ? `.${String(cs).padStart(2, '0')}` : ''}`;
}

/** Every media file the project can show, ignoring hidden derived copies. */
export const visibleMedia = (project) => project.media.filter((m) => !m.hidden);
