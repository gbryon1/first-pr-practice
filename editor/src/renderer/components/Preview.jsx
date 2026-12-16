import React, { useEffect, useRef } from 'react';
import { layoutMain, clipDuration, cssFilter, fadeAlpha, fmtTime } from '../lib/project.js';
import { drawText, drawVignette, drawFitted } from '../lib/draw.js';

const MAX_PREVIEW = 1280;

/** Keeps one <video>/<img>/<audio> element per source and drives them from the playhead. */
function useMediaPool() {
  const pool = useRef(new Map());
  useEffect(() => () => { for (const el of pool.current.values()) { el.pause?.(); el.removeAttribute('src'); } }, []);
  return (key, media, kind) => {
    let el = pool.current.get(key);
    if (!el) {
      if (kind === 'image') el = new Image();
      else {
        el = document.createElement(kind);
        el.preload = 'auto';
        el.playsInline = true;
      }
      el.src = window.api.mediaUrl(media.path);
      pool.current.set(key, el);
    }
    return el;
  };
}

function sync(el, desired, rate, playing, volume) {
  el.volume = Math.max(0, Math.min(1, volume));
  if (playing) {
    if (Math.abs(el.playbackRate - rate) > 1e-3) el.playbackRate = rate;
    if (el.paused) { el.currentTime = desired; el.play().catch(() => {}); }
    else if (Math.abs(el.currentTime - desired) > 0.3) el.currentTime = desired;
  } else {
    if (!el.paused) el.pause();
    if (!el.seeking && Math.abs(el.currentTime - desired) > 0.02) el.currentTime = desired;
  }
}

export default function Preview({
  project, time, setTime, playing, setPlaying, total, selectedId, setSelectedId, update, begin, commit,
}) {
  const canvasRef = useRef(null);
  const getEl = useMediaPool();
  const live = useRef({});
  live.current = { project, time, playing, total, selectedId };
  const clock = useRef({ t0: 0, wall0: 0, last: 0 });
  const boxes = useRef([]);

  const { width: W, height: H } = project.settings;
  const k = Math.min(1, MAX_PREVIEW / Math.max(W, H));
  const cw = Math.round(W * k);
  const ch = Math.round(H * k);

  useEffect(() => {
    if (playing) {
      const start = time >= total - 0.01 ? 0 : time;
      clock.current = { t0: start, wall0: performance.now(), last: start };
      if (start !== time) setTime(start);
    }
  }, [playing]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let raf;
    const loop = (now) => {
      raf = requestAnimationFrame(loop);
      const s = live.current;
      const canvas = canvasRef.current;
      if (!canvas) return;
      let t = s.time;
      if (s.playing) {
        // The user moved the playhead while playing: restart the clock from there.
        if (Math.abs(s.time - clock.current.last) > 0.05) clock.current = { t0: s.time, wall0: now, last: s.time };
        t = clock.current.t0 + (now - clock.current.wall0) / 1000;
        if (t >= s.total) { t = s.total; setPlaying(false); }
        clock.current.last = t;
        setTime(t);
      }
      render(canvas, s, t);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  function render(canvas, s, t) {
    const ctx = canvas.getContext('2d');
    const { width: CW, height: CH } = canvas;
    const { project: p, playing: isPlaying } = s;
    const media = new Map(p.media.map((m) => [m.id, m]));
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, CW, CH);

    // Main track
    const active = new Set();
    const hit = layoutMain(p).find((l) => t >= l.start && t < l.end) ||
      (t >= s.total && s.total > 0 ? layoutMain(p).at(-1) : null);
    if (hit) {
      const { clip, start, end } = hit;
      const m = media.get(clip.mediaId);
      if (m) {
        const lt = Math.min(t, end - 1e-3) - start;
        let src = null;
        let sw = 0;
        let sh = 0;
        if (m.type === 'image') {
          src = getEl(`img:${m.id}`, m, 'image');
          if (src.complete) { sw = src.naturalWidth; sh = src.naturalHeight; }
        } else {
          src = getEl(`vid:${m.id}`, m, 'video');
          active.add(src);
          sync(src, clip.in + lt * clip.speed, clip.speed, isPlaying && t < s.total, clip.volume);
          if (src.readyState >= 2) { sw = src.videoWidth; sh = src.videoHeight; }
        }
        ctx.save();
        ctx.globalAlpha = fadeAlpha(lt, end - start, clip.fadeIn, clip.fadeOut);
        ctx.filter = cssFilter(clip.adjust);
        if (sw) drawFitted(ctx, src, sw, sh, CW, CH);
        ctx.filter = 'none';
        drawVignette(ctx, CW, CH, clip.adjust?.vignette);
        ctx.restore();
      }
    }

    // Audio track
    for (const c of p.tracks.audio) {
      const m = media.get(c.mediaId);
      if (!m) continue;
      const dur = clipDuration(c);
      if (t >= c.start && t < c.start + dur) {
        const el = getEl(`aud:${c.id}:${m.id}`, m, 'audio');
        active.add(el);
        const lt = t - c.start;
        sync(el, c.in + lt * c.speed, c.speed, isPlaying, c.volume * fadeAlpha(lt, dur, c.fadeIn, c.fadeOut));
      }
    }

    // Pause every element that is not under the playhead.
    pauseOthers(active);

    // Text layers
    boxes.current = [];
    for (const c of p.tracks.text) {
      if (t >= c.start && t < c.start + c.duration) {
        const box = drawText(ctx, c, CW, CH, fadeAlpha(t - c.start, c.duration, c.fadeIn, c.fadeOut));
        boxes.current.push({ id: c.id, ...box });
        if (c.id === s.selectedId) {
          ctx.save();
          ctx.setLineDash([6, 4]);
          ctx.strokeStyle = '#5eead4';
          ctx.lineWidth = 2;
          ctx.strokeRect(box.x, box.y, box.w, box.h);
          ctx.restore();
        }
      }
    }
  }

  const allEls = useRef(new Set());
  function pauseOthers(active) {
    for (const el of active) allEls.current.add(el);
    for (const el of allEls.current) if (!active.has(el) && !el.paused) el.pause();
  }

  // Drag text layers directly on the preview.
  const onPointerDown = (e) => {
    const canvas = canvasRef.current;
    const r = canvas.getBoundingClientRect();
    const sx = canvas.width / r.width;
    const sy = canvas.height / r.height;
    const x = (e.clientX - r.left) * sx;
    const y = (e.clientY - r.top) * sy;
    const hitBox = [...boxes.current].reverse().find((b) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h);
    if (!hitBox) return;
    setSelectedId(hitBox.id);
    const clip = project.tracks.text.find((c) => c.id === hitBox.id);
    const ox = clip.style.x;
    const oy = clip.style.y;
    begin();
    const move = (ev) => {
      const dx = ((ev.clientX - e.clientX) * sx) / canvas.width;
      const dy = ((ev.clientY - e.clientY) * sy) / canvas.height;
      update((p) => {
        const c = p.tracks.text.find((t) => t.id === hitBox.id);
        if (!c) return;
        c.style.x = snapCenter(ox + dx);
        c.style.y = snapCenter(oy + dy);
      }, { live: true });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      commit();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  return (
    <section className="preview">
      <div className="stage">
        <canvas
          ref={canvasRef}
          width={cw}
          height={ch}
          onPointerDown={onPointerDown}
          className={project.tracks.main.length ? '' : 'empty'}
        />
        {!project.tracks.main.length && (
          <div className="stage-empty">Import media and add it to the timeline to start editing</div>
        )}
      </div>
      <div className="transport">
        <span className="tc">{fmtTime(time)}</span>
        <button className="ghost icon" onClick={() => setTime(0)} title="Go to start (Home)">⏮</button>
        <button className="play" onClick={() => setPlaying(!playing)} disabled={!total} title="Play / pause (Space)">
          {playing ? '❚❚' : '▶'}
        </button>
        <button className="ghost icon" onClick={() => setTime(total)} title="Go to end (End)">⏭</button>
        <span className="tc dim">{fmtTime(total)}</span>
      </div>
    </section>
  );
}

const snapCenter = (v) => (Math.abs(v - 0.5) < 0.015 ? 0.5 : Math.max(0, Math.min(1, v)));
