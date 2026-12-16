// Canvas drawing shared by the live preview and the exporter, so what you see is what you export.

/** Draws one text clip onto ctx for a frame of size W x H. Style sizes are relative to a 1080px-tall frame. */
export function drawText(ctx, clip, W, H, alpha = 1) {
  const st = clip.style;
  const s = H / 1080;
  const size = st.fontSize * s;
  const lines = String(clip.text || '').split('\n');
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.font = `${st.fontWeight || 700} ${size}px ${st.fontFamily}`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = st.align || 'center';
  const lh = size * 1.2;
  const widths = lines.map((l) => ctx.measureText(l).width);
  const boxW = Math.max(1, ...widths);
  const boxH = lines.length * lh;
  const cx = st.x * W;
  const cy = st.y * H;
  const pad = size * 0.3;
  const left = st.align === 'left' ? cx : st.align === 'right' ? cx - boxW : cx - boxW / 2;

  if (st.background) {
    ctx.fillStyle = st.background;
    roundRect(ctx, left - pad, cy - boxH / 2 - pad * 0.6, boxW + pad * 2, boxH + pad * 1.2, size * 0.2);
    ctx.fill();
  }
  lines.forEach((line, i) => {
    const y = cy - boxH / 2 + lh * (i + 0.5);
    if (st.shadow) {
      ctx.shadowColor = st.shadow;
      ctx.shadowBlur = size * 0.35;
    }
    if (st.stroke && st.strokeWidth > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = st.strokeWidth * s * 2;
      ctx.strokeStyle = st.stroke;
      ctx.strokeText(line, cx, y);
    }
    ctx.fillStyle = st.color;
    ctx.fillText(line, cx, y);
    if (st.shadow) ctx.fillText(line, cx, y); // second pass makes the glow stronger
    ctx.shadowBlur = 0;
  });
  ctx.restore();
  return { x: left - pad, y: cy - boxH / 2 - pad * 0.6, w: boxW + pad * 2, h: boxH + pad * 1.2 };
}

export function drawVignette(ctx, W, H, amount) {
  if (!amount) return;
  const g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.25, W / 2, H / 2, Math.hypot(W, H) / 2);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(1, `rgba(0,0,0,${0.85 * amount})`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
}

/** Draws a source (video / image) letterboxed into W x H. */
export function drawFitted(ctx, src, sw, sh, W, H) {
  if (!sw || !sh) return;
  const k = Math.min(W / sw, H / sh);
  const w = sw * k;
  const h = sh * k;
  ctx.drawImage(src, (W - w) / 2, (H - h) / 2, w, h);
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Renders each text clip to a transparent full-frame PNG for FFmpeg to overlay. */
export async function renderTextOverlays(project, W, H) {
  await document.fonts.ready;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  return project.tracks.text.filter((c) => c.text.trim()).map((clip) => {
    ctx.clearRect(0, 0, W, H);
    drawText(ctx, clip, W, H, 1);
    return {
      dataUrl: canvas.toDataURL('image/png'),
      start: clip.start, end: clip.start + clip.duration, fadeIn: clip.fadeIn, fadeOut: clip.fadeOut,
    };
  });
}
