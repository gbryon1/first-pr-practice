// Builds the list of layers visible at a given time. Pure: used by both preview and export.
import { layoutMain, clipDuration, fadeAlpha, DEFAULT_ADJUST, srcTimeAt, rateAt } from './project.js';
import { transformAt, animModifiers, evalKeyframes } from './animate.js';
import { placement, uvToFrame } from './geometry.js';
import { trackAt, followPoint } from './track.js';

export const MASK_KEYS = ['x', 'y', 'w', 'h', 'rotation', 'feather'];

/** The clip's mask at clip-local time lt: keyframes applied, then moved with the clip's own motion track. */
export function maskAt(clip, lt) {
  if (!clip.mask || clip.mask.type === 'none') return clip.mask;
  const m = { ...clip.mask };
  for (const k of MASK_KEYS) m[k] = evalKeyframes(clip.maskKeyframes?.[k], lt, m[k]);
  const p = m.follow && m.followRef && clip.track ? trackAt(clip.track, srcTimeAt(clip, lt)) : null;
  if (p) {
    const c = followPoint({ x: m.x, y: m.y }, m.followRef, p, m.followScale !== false);
    m.x = c.x;
    m.y = c.y;
    m.w *= c.k;
    m.h *= c.k;
    if (m.points) m.points = m.points.map((pt) => followPoint(pt, m.followRef, p, m.followScale !== false));
  }
  return m;
}

/** The clip's removal areas at lt, moved with its motion track where they follow it. */
export function removalsAt(clip, lt) {
  const list = clip.removals || [];
  if (!clip.track || !list.some((r) => r.follow)) return list;
  const p = trackAt(clip.track, srcTimeAt(clip, lt));
  return list.map((r) => {
    if (!r.follow || !r.followRef || !p) return r;
    const c = followPoint({ x: r.x + r.w / 2, y: r.y + r.h / 2 }, r.followRef, p, true);
    const w = r.w * c.k;
    const h = r.h * c.k;
    return { ...r, x: c.x - w / 2, y: c.y - h / 2, w, h };
  });
}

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
    srcTime: srcTimeAt(clip, lt),
    rate: rateAt(clip, lt),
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
    mask: maskAt(clip, lt),
    chroma: clip.chroma,
    blend: isMain ? 'normal' : clip.blend || 'normal',
    fit: clip.fit || 'contain',
    matteMediaId: clip.matteMediaId || null,
    removals: removalsAt(clip, lt),
    color: { curves: clip.curves, hsl: clip.hsl, retouch: clip.retouch, lut: null },
  };
}

/** Attaches the project's LUT data to a layer whose clip uses one. */
function withLut(project, layer) {
  const ref = layer.clip.lut;
  const l = ref && project.luts && project.luts[ref.id];
  if (l) layer.color = { ...layer.color, lut: { id: ref.id, size: l.size, data: l.data, amount: ref.amount ?? 1 } };
  return layer;
}

/** Finds a main or overlay clip and its timeline start. */
function locate(project, layout, id) {
  const l = layout.find((x) => x.clip.id === id);
  if (l) return { clip: l.clip, start: l.start, dur: l.end - l.start, isMain: true };
  const o = project.tracks.overlay.find((c) => c.id === id);
  return o ? { clip: o, start: o.start, dur: clipDuration(o), isMain: false } : null;
}

/**
 * Where the object tracked in clip `id` is at timeline time t, as fractions of the frame,
 * plus a size factor (tracked scale x the clip's own scale). Null if there is no track.
 */
export function trackedPoint(project, id, t, layout = layoutMain(project)) {
  const f = locate(project, layout, id);
  if (!f || !f.clip.track) return null;
  const media = project.media.find((m) => m.id === f.clip.mediaId);
  if (!media) return null;
  const lt = Math.max(0, Math.min(f.dur - 1e-3, t - f.start));
  const p = trackAt(f.clip.track, srcTimeAt(f.clip, lt));
  if (!p) return null;
  const L = visualLayer(f.clip, media, lt, f.dur, f.isMain);
  const { width: W, height: H } = project.settings;
  const pl = placement(L, media.width || W, media.height || H, W, H);
  const q = uvToFrame(pl, p.x, p.y);
  return { x: q.x / W, y: q.y / H, s: p.s * L.scale };
}

/** Applies a "follow tracked object" link to a layer (overlay, text or sticker). */
function applyFollow(project, layout, layer, t) {
  const fl = layer.clip.follow;
  if (!fl || !fl.clipId || fl.clipId === layer.id) return layer;
  const q = trackedPoint(project, fl.clipId, t, layout);
  if (!q) return layer;
  const m = animModifiers(layer.clip.anim, layer.lt, layer.dur);
  layer.x = q.x + fl.dx + m.dx;
  layer.y = q.y + fl.dy + m.dy;
  if (fl.scale && fl.s0) layer.scale *= q.s / fl.s0;
  return layer;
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
    if (m) main.push(withLut(project, visualLayer(l.clip, m, tm - l.start, l.end - l.start, true)));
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
    if (m && m.type !== 'audio') layers.push(withLut(project, applyFollow(project, layout, visualLayer(c, m, t - c.start, clipDuration(c), false), t)));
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
    applyFollow(project, layout, layers[layers.length - 1], t);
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
