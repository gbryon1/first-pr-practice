// Project data model and pure helpers.
//
// project = {
//   version, name,
//   settings: { width, height, fps, aspect },
//   media:  [{ id, path, name, type: 'video'|'audio'|'image', duration, width, height, hasAudio, thumb, strip, wave }],
//   tracks: {
//     main:  [{ id, mediaId, in, out, speed, volume, fadeIn, fadeOut, adjust, filter }]   // magnetic: back to back
//     text:  [{ id, start, duration, text, style, fadeIn, fadeOut }]
//     audio: [{ id, mediaId, start, in, out, speed, volume, fadeIn, fadeOut }]
//   }
// }

export const ASPECTS = {
  '16:9': { width: 1920, height: 1080, label: 'Landscape 16:9' },
  '9:16': { width: 1080, height: 1920, label: 'Vertical 9:16' },
  '1:1': { width: 1080, height: 1080, label: 'Square 1:1' },
  '4:5': { width: 1080, height: 1350, label: 'Portrait 4:5' },
  '4:3': { width: 1440, height: 1080, label: 'Classic 4:3' },
};

export const DEFAULT_ADJUST = { brightness: 0, contrast: 1, saturation: 1, hue: 0, blur: 0, vignette: 0 };

// One-click looks. Each is just a set of adjustment values, so the inspector sliders stay the source of truth.
export const FILTER_PRESETS = {
  None: {},
  Vivid: { contrast: 1.15, saturation: 1.45 },
  Mono: { saturation: 0, contrast: 1.15 },
  Noir: { saturation: 0, contrast: 1.5, brightness: -0.08, vignette: 0.7 },
  Faded: { contrast: 0.8, saturation: 0.7, brightness: 0.06 },
  Warm: { hue: -12, saturation: 1.2, brightness: 0.03 },
  Cool: { hue: 14, saturation: 1.05 },
  Dreamy: { blur: 1.2, brightness: 0.08, saturation: 1.2, contrast: 0.9 },
  Cinematic: { contrast: 1.25, saturation: 0.85, vignette: 0.6, brightness: -0.04 },
};

export const FONTS = ['Inter, Arial, sans-serif', 'Arial Black, Impact, sans-serif', 'Georgia, serif',
  'Courier New, monospace', 'Trebuchet MS, sans-serif', 'Brush Script MT, cursive'];

export const TEXT_PRESETS = {
  Title: { fontSize: 120, fontWeight: 800, color: '#ffffff', stroke: '#000000', strokeWidth: 6, background: '' },
  Subtitle: { fontSize: 60, fontWeight: 600, color: '#ffffff', stroke: '', strokeWidth: 0, background: 'rgba(0,0,0,0.6)', y: 0.85 },
  Neon: { fontSize: 110, fontWeight: 800, color: '#a5f3fc', stroke: '', strokeWidth: 0, background: '', shadow: '#22d3ee' },
  Label: { fontSize: 64, fontWeight: 700, color: '#111111', stroke: '', strokeWidth: 0, background: '#facc15' },
};

export const DEFAULT_TEXT_STYLE = {
  fontFamily: FONTS[0], fontSize: 96, fontWeight: 800, color: '#ffffff', stroke: '#000000', strokeWidth: 5,
  background: '', shadow: '', align: 'center', x: 0.5, y: 0.5,
};

let counter = 0;
export const uid = (p = 'id') => `${p}_${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export function newProject(aspect = '16:9') {
  const a = ASPECTS[aspect];
  return {
    version: 1,
    name: 'Untitled',
    settings: { width: a.width, height: a.height, fps: 30, aspect },
    media: [],
    tracks: { main: [], text: [], audio: [] },
  };
}

export const clipDuration = (c) => (c.out - c.in) / (c.speed || 1);

/** Main track clips with their computed timeline position. */
export function layoutMain(project) {
  let t = 0;
  return project.tracks.main.map((clip) => {
    const start = t;
    t += clipDuration(clip);
    return { clip, start, end: t };
  });
}

export const mainDuration = (project) => project.tracks.main.reduce((s, c) => s + clipDuration(c), 0);

export function timelineEnd(project) {
  let end = mainDuration(project);
  for (const c of project.tracks.text) end = Math.max(end, c.start + c.duration);
  for (const c of project.tracks.audio) end = Math.max(end, c.start + clipDuration(c));
  return end;
}

export function makeMainClip(media) {
  return {
    id: uid('clip'), mediaId: media.id, in: 0,
    out: media.type === 'image' ? 5 : media.duration,
    speed: 1, volume: 1, fadeIn: 0, fadeOut: 0, adjust: { ...DEFAULT_ADJUST }, filter: 'None',
  };
}

export function makeAudioClip(media, start = 0) {
  return { id: uid('aud'), mediaId: media.id, start, in: 0, out: media.duration, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0 };
}

export function makeTextClip(start = 0, preset) {
  const p = preset ? TEXT_PRESETS[preset] : {};
  return {
    id: uid('txt'), start, duration: 3, text: preset === 'Subtitle' ? 'Your subtitle here' : 'Your text',
    style: { ...DEFAULT_TEXT_STYLE, ...p }, fadeIn: 0.3, fadeOut: 0.3,
  };
}

/** Finds a clip in any track. */
export function findClip(project, id) {
  for (const track of ['main', 'text', 'audio']) {
    const i = project.tracks[track].findIndex((c) => c.id === id);
    if (i >= 0) return { track, index: i, clip: project.tracks[track][i] };
  }
  return null;
}

/** Splits a clip at timeline time t. Mutates the (draft) project; returns the new clip id or null. */
export function splitAt(project, id, t) {
  const found = findClip(project, id);
  if (!found) return null;
  const { track, index, clip } = found;
  const MIN = 0.05;
  if (track === 'main') {
    const pos = layoutMain(project)[index];
    if (t <= pos.start + MIN || t >= pos.end - MIN) return null;
    const cut = clip.in + (t - pos.start) * clip.speed;
    const b = { ...structuredClone(clip), id: uid('clip'), in: cut, fadeIn: 0 };
    clip.out = cut;
    clip.fadeOut = 0;
    project.tracks.main.splice(index + 1, 0, b);
    return b.id;
  }
  if (track === 'text') {
    if (t <= clip.start + MIN || t >= clip.start + clip.duration - MIN) return null;
    const b = { ...structuredClone(clip), id: uid('txt'), start: t, duration: clip.start + clip.duration - t };
    clip.duration = t - clip.start;
    project.tracks.text.splice(index + 1, 0, b);
    return b.id;
  }
  const end = clip.start + clipDuration(clip);
  if (t <= clip.start + MIN || t >= end - MIN) return null;
  const cut = clip.in + (t - clip.start) * clip.speed;
  const b = { ...structuredClone(clip), id: uid('aud'), start: t, in: cut, fadeIn: 0 };
  clip.out = cut;
  clip.fadeOut = 0;
  project.tracks.audio.splice(index + 1, 0, b);
  return b.id;
}

export function removeClip(project, id) {
  const f = findClip(project, id);
  if (f) project.tracks[f.track].splice(f.index, 1);
  // Drop media no longer used? No: keep it in the bin, like every editor does.
}

/** CSS filter equivalent of the FFmpeg colour chain in electron/exportGraph.js. */
export function cssFilter(adj = DEFAULT_ADJUST) {
  const parts = [];
  if (adj.brightness) parts.push(`brightness(${1 + adj.brightness})`);
  if (adj.contrast !== 1) parts.push(`contrast(${adj.contrast})`);
  if (adj.saturation !== 1) parts.push(`saturate(${adj.saturation})`);
  if (adj.hue) parts.push(`hue-rotate(${adj.hue}deg)`);
  if (adj.blur > 0) parts.push(`blur(${adj.blur * 1.5}px)`);
  return parts.length ? parts.join(' ') : 'none';
}

/** 0..1 opacity for a fade-in / fade-out at local time lt within a clip of length dur. */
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
