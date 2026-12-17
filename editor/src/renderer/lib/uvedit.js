// On-canvas editing of boxes that live in a clip's own coordinates (0..1 across the clip):
// the tracking box, removal areas and the mask. Boxes are shown where they are *now* (after keyframes
// and motion tracking) and edits are converted back into the stored values.
import { findClip, clipStart, freeDuration, srcTimeAt } from './project.js';
import { maskAt, removalsAt } from './scene.js';
import { trackAt } from './track.js';
import { evalKeyframes } from './animate.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/** Clip-local time of the playhead for a clip. */
export function localTime(project, clip, t) {
  const f = findClip(project, clip.id);
  return clamp(t - clipStart(project, clip.id), 0, f ? freeDuration(f.track, clip) - 1e-3 : 0);
}

/**
 * The box being edited, as { cx, cy, w, h, rot } in clip coordinates, and `toPatch(rect)` which turns an
 * edited box back into what to store: { trackBox } | { removal: { index, ... } } | { mask: {...} }.
 */
export function editTarget(project, ue, t) {
  if (!ue) return null;
  const f = findClip(project, ue.clipId);
  if (!f) return null;
  const c = f.clip;
  const lt = localTime(project, c, t);
  const p = c.track ? trackAt(c.track, srcTimeAt(c, lt)) : null;
  const inverse = (ref) => {
    const k = ref && p ? p.s / (ref.s || 1) : 1;
    return (r) => ({
      cx: ref && p ? ref.x + (r.cx - p.x) / k : r.cx,
      cy: ref && p ? ref.y + (r.cy - p.y) / k : r.cy,
      w: r.w / k,
      h: r.h / k,
    });
  };

  if (ue.kind === 'track') {
    const b = c.trackBox;
    if (!b) return null;
    return { clip: c, lt, rect: { cx: b.x, cy: b.y, w: b.w, h: b.h, rot: 0 }, toPatch: (r) => ({ trackBox: { x: r.cx, y: r.cy, w: r.w, h: r.h } }) };
  }
  if (ue.kind === 'removal') {
    const base = c.removals?.[ue.index];
    if (!base) return null;
    const eff = removalsAt(c, lt)[ue.index];
    const inv = inverse(base.follow ? base.followRef : null);
    return {
      clip: c, lt,
      rect: { cx: eff.x + eff.w / 2, cy: eff.y + eff.h / 2, w: eff.w, h: eff.h, rot: 0 },
      toPatch: (r) => { const b = inv(r); return { removal: { index: ue.index, x: b.cx - b.w / 2, y: b.cy - b.h / 2, w: b.w, h: b.h } }; },
    };
  }
  if (ue.kind === 'mask' || ue.kind === 'pen') {
    if (!c.mask || c.mask.type === 'none') return null;
    const eff = maskAt(c, lt);
    const ref = c.mask.follow ? c.mask.followRef : null;
    const inv = inverse(ref);
    return {
      clip: c, lt, mask: eff,
      rect: { cx: eff.x, cy: eff.y, w: eff.w, h: eff.h, rot: eff.rotation || 0 },
      toPatch: (r) => { const b = inv(r); return { mask: { x: b.cx, y: b.cy, w: b.w, h: b.h, ...(r.rot !== undefined ? { rotation: r.rot } : {}) } }; },
      /** Pen points shown now -> stored points. */
      pointsToBase: (pts) => pts.map((q) => { const b = inv({ cx: q.x, cy: q.y, w: 0, h: 0 }); return { x: b.cx, y: b.cy }; }),
    };
  }
  return null;
}

/** Mask value at lt before tracking, for keyframe-aware writes. */
export const maskBaseAt = (clip, k, lt) => evalKeyframes(clip.maskKeyframes?.[k], lt, clip.mask[k]);
