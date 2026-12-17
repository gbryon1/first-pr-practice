// Builds the list of layers visible at a given time. Pure: used by both preview and export.
import { layoutMain, clipDuration, fadeAlpha, DEFAULT_ADJUST } from './project.js';
import { transformAt, animModifiers } from './animate.js';

function visualLayer(clip, media, lt, dur, isMain) {
  const tf = transformAt(clip, lt);
  const m = animModifiers(clip.anim, lt, dur);
  const fade = fadeAlpha(lt, dur, clip.fadeIn, clip.fadeOut);
  return {
    kind: media.type === 'image' ? 'image' : 'video',
    id: clip.id,
    clip,
    media,
    lt,
    dur,
    srcTime: clip.in + lt * (clip.speed || 1),
    x: tf.x + m.dx,
    y: tf.y + m.dy,
    scale: tf.scale * m.scale,
    scaleX: m.scaleX,
    rotation: tf.rotation + m.rotation,
    opacity: tf.opacity * m.opacity * (isMain ? 1 : fade),
    fade: isMain ? fade : 1,
    blur: (clip.adjust?.blur || 0) + m.blur,
    adjust: { ...DEFAULT_ADJUST, ...(clip.adjust || {}) },
    effects: clip.effects || [],
    mask: clip.mask,
    chroma: clip.chroma,
    blend: isMain ? 'normal' : clip.blend || 'normal',
    fit: clip.fit || 'contain',
    matteMediaId: clip.matteMediaId || null,
    removals: clip.removals || [],
  };
}

/**
 * @returns {{ main: object[], transition: { type: string, p: number } | null, layers: object[], t: number }}
 */
export function buildScene(project, t) {
  const media = new Map(project.media.map((m) => [m.id, m]));
  const layout = layoutMain(project);
  const total = layout.length ? layout[layout.length - 1].end : 0;
  const tm = total > 0 ? Math.min(t, total - 1e-4) : t;

  const main = [];
  let transition = null;
  const active = layout.filter((l) => tm >= l.start && tm < l.end);
  for (const l of active) {
    const m = media.get(l.clip.mediaId);
    if (m) main.push(visualLayer(l.clip, m, tm - l.start, l.end - l.start, true));
  }
  if (main.length === 2) {
    const a = active[0];
    const tr = a.clip.transition;
    const p = (tm - active[1].start) / Math.max(1e-6, a.transitionOut);
    transition = { type: tr?.type || 'fade', p: Math.max(0, Math.min(1, p)) };
  } else if (main.length > 2) {
    main.splice(1);
  }

  const layers = [];
  const overlays = project.tracks.overlay
    .filter((c) => t >= c.start && t < c.start + clipDuration(c))
    .sort((a, b) => (a.row ?? 0) - (b.row ?? 0));
  for (const c of overlays) {
    const m = media.get(c.mediaId);
    if (m && m.type !== 'audio') layers.push(visualLayer(c, m, t - c.start, clipDuration(c), false));
  }

  const texts = project.tracks.text
    .filter((c) => t >= c.start && t < c.start + c.duration && String(c.text).trim())
    .sort((a, b) => (a.row ?? 0) - (b.row ?? 0));
  for (const c of texts) {
    const lt = t - c.start;
    const tf = transformAt(c, lt);
    const m = animModifiers(c.anim, lt, c.duration);
    const fade = fadeAlpha(lt, c.duration, c.fadeIn, c.fadeOut);
    layers.push({
      kind: 'text', id: c.id, clip: c, lt, dur: c.duration,
      x: tf.x + m.dx, y: tf.y + m.dy, scale: tf.scale * m.scale, scaleX: m.scaleX,
      rotation: tf.rotation + m.rotation, opacity: tf.opacity * m.opacity * fade,
      blur: m.blur, reveal: m.reveal, adjust: DEFAULT_ADJUST, effects: c.effects || [],
      mask: null, chroma: null, blend: c.blend || 'normal', fit: 'native',
    });
  }
  return { t, main, transition, layers, total };
}

/** Video sources (clip, source time) needed to draw a scene: used by the exporter to fetch frames. */
export function sceneVideoNeeds(scene) {
  const needs = [];
  for (const l of [...scene.main, ...scene.layers]) {
    if (l.kind === 'video') needs.push(l);
  }
  return needs;
}
