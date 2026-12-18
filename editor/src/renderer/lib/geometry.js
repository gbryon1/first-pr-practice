// Where a layer sits in the frame. Shared by the compositor, the preview's handles and motion tracking.

/**
 * Matrix mapping the layer's unit quad (u, v in 0..1, v down) to frame pixels, plus the quad's size.
 * layer: { x, y, scale, scaleX, rotation, fit }   sw, sh: source size   W, H: frame size
 */
export function placement(layer, sw, sh, W, H, fitOverride) {
  const fit = fitOverride || layer.fit;
  let bw = sw;
  let bh = sh;
  if (fit !== 'native') {
    const k = fit === 'cover' ? Math.max(W / sw, H / sh) : Math.min(W / sw, H / sh);
    bw = sw * k;
    bh = sh * k;
  }
  const sc = fitOverride ? 1 : layer.scale;
  const w = bw * sc * (fitOverride ? 1 : layer.scaleX || 1);
  const h = bh * sc;
  const r = ((fitOverride ? 0 : layer.rotation) * Math.PI) / 180;
  const cos = Math.cos(r);
  const sin = Math.sin(r);
  const cx = (fitOverride ? 0.5 : layer.x) * W;
  const cy = (fitOverride ? 0.5 : layer.y) * H;
  const a = cos * w; const b = sin * w; const c = -sin * h; const d = cos * h;
  return { mat: new Float32Array([a, b, 0, c, d, 0, cx - 0.5 * (a + c), cy - 0.5 * (b + d), 1]), w: Math.abs(w), h: Math.abs(h) };
}

/** A point given in the layer's own (u, v) coordinates, in frame pixels. */
export function uvToFrame(pl, u, v) {
  const m = pl.mat;
  return { x: m[0] * u + m[3] * v + m[6], y: m[1] * u + m[4] * v + m[7] };
}
