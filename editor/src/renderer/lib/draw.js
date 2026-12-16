// Text rendering into its own canvas, shared by the preview and the exporter.
// The canvas is drawn at the output's pixel scale; the compositor places, rotates and animates it.

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

const measureCtx = typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d') : null;

function fontOf(st, size) {
  return `${st.italic ? 'italic ' : ''}${st.fontWeight || 700} ${size}px ${st.fontFamily}`;
}

/** Layout of a text clip at frame height H (pixel sizes are relative to a 1080px frame). */
export function layoutText(clip, H) {
  const st = clip.style;
  const s = H / 1080;
  const size = Math.max(1, st.fontSize * s);
  const ctx = measureCtx;
  ctx.font = fontOf(st, size);
  ctx.letterSpacing = `${(st.letterSpacing || 0) * s}px`;
  const lines = String(clip.text || '').split('\n');
  const widths = lines.map((l) => ctx.measureText(l).width);
  const lh = size * 1.2;
  const boxW = Math.max(1, ...widths);
  const boxH = lines.length * lh;
  const pad = st.background ? size * 0.3 : 0;
  const margin = Math.ceil((st.strokeWidth || 0) * s * 2 + (st.shadow ? size * 0.6 : 0) + pad + size * 0.1);
  return { st, s, size, lines, widths, lh, boxW, boxH, pad, margin,
    width: Math.ceil(boxW + margin * 2), height: Math.ceil(boxH + margin * 2) };
}

/** Draws the text (optionally only the first `reveal` fraction of characters) into canvas. */
export function drawTextCanvas(canvas, clip, H, reveal = 1) {
  const L = layoutText(clip, H);
  const { st, s, size, lines, widths, lh, boxW, boxH, pad, margin } = L;
  if (canvas.width !== L.width || canvas.height !== L.height) {
    canvas.width = L.width;
    canvas.height = L.height;
  }
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.font = fontOf(st, size);
  ctx.letterSpacing = `${(st.letterSpacing || 0) * s}px`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  const total = lines.reduce((n, l) => n + [...l].length, 0);
  let budget = Math.round(total * Math.max(0, Math.min(1, reveal)));

  if (st.background && budget > 0) {
    ctx.fillStyle = st.background;
    roundRect(ctx, margin - pad, margin - pad * 0.6, boxW + pad * 2, boxH + pad * 1.2, size * 0.2);
    ctx.fill();
  }
  lines.forEach((line, i) => {
    const chars = [...line];
    const shown = chars.slice(0, Math.max(0, budget)).join('');
    budget -= chars.length;
    if (!shown) return;
    const lw = widths[i];
    const x = margin + (st.align === 'left' ? 0 : st.align === 'right' ? boxW - lw : (boxW - lw) / 2);
    const y = margin + lh * (i + 0.5);
    if (st.shadow) { ctx.shadowColor = st.shadow; ctx.shadowBlur = size * 0.35; }
    if (st.stroke && st.strokeWidth > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = st.strokeWidth * s * 2;
      ctx.strokeStyle = st.stroke;
      ctx.strokeText(shown, x, y);
    }
    ctx.fillStyle = st.color;
    ctx.fillText(shown, x, y);
    if (st.shadow) ctx.fillText(shown, x, y);
    ctx.shadowBlur = 0;
  });
  return L;
}

/** Keeps one canvas per text clip and only redraws when something visible changed. */
export class TextCache {
  constructor() { this.map = new Map(); }

  get(clip, H, reveal) {
    const r = Math.round(reveal * 1000) / 1000;
    const key = `${clip.text}|${JSON.stringify(clip.style)}|${H}|${r}`;
    let e = this.map.get(clip.id);
    if (!e) { e = { canvas: document.createElement('canvas'), key: null, version: 0 }; this.map.set(clip.id, e); }
    if (e.key !== key) {
      drawTextCanvas(e.canvas, clip, H, r);
      e.key = key;
      e.version += 1;
    }
    e.used = performance.now();
    return { source: e.canvas, width: e.canvas.width, height: e.canvas.height, version: e.version };
  }

  prune(activeIds) {
    for (const id of this.map.keys()) if (!activeIds.has(id)) this.map.delete(id);
  }
}
