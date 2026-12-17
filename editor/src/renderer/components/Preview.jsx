import React, { useEffect, useMemo, useRef, useState } from 'react';
import { fmtTime, clipStart, findClip } from '../lib/project.js';
import { editTarget } from '../lib/uvedit.js';
import { trackAt } from '../lib/track.js';
import { transformAt } from '../lib/animate.js';
import { buildScene } from '../lib/scene.js';
import { Compositor } from '../lib/gl/compositor.js';
import { PreviewSources } from '../lib/sources.js';
import { layoutText } from '../lib/draw.js';
import { applyHover, loopTime, getDemo } from '../lib/hover.js';

const MAX_PREVIEW = 1280;

export default function Preview({ project, time, setTime, playing, setPlaying, total, selectedId, setSelectedId, actions, editRegion, hover }) {
  const canvasRef = useRef(null);
  const boxRef = useRef(null);
  const regionRef = useRef(null);
  const comp = useRef(null);
  const sources = useRef(null);
  const live = useRef({});
  const clock = useRef({ t0: 0, wall0: 0, last: 0 });
  const geo = useRef(new Map()); // layer id -> placement in preview pixels
  const [glError, setGlError] = useState(null);

  const { width: W, height: H } = project.settings;
  const k = Math.min(1, MAX_PREVIEW / Math.max(W, H));
  const pw = Math.round(W * k);
  const ph = Math.round(H * k);
  // While the mouse is over an effect / transition / filter / text / animation, the player loops a demo of it
  // on a temporary copy of the project. Nothing is saved until the item is clicked.
  const hoverState = useMemo(
    () => (hover ? applyHover(project, hover, { time: live.current.time ?? time, selectedId }) : null),
    [hover, project, selectedId], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const hoverSince = useRef(0);
  useEffect(() => { hoverSince.current = performance.now(); }, [hover]);
  live.current = { project, time, playing, total, selectedId, pw, ph, editRegion, hoverState, hover };
  const demoSrc = useRef(null);

  useEffect(() => {
    try {
      comp.current = new Compositor(canvasRef.current);
    } catch (e) { setGlError(e.message); }
    sources.current = new PreviewSources();
    return () => { sources.current.dispose(); if (comp.current) comp.current.dispose(); };
  }, []);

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
      if (!comp.current) return;
      let t = s.time;
      if (s.playing) {
        if (Math.abs(s.time - clock.current.last) > 0.05) clock.current = { t0: s.time, wall0: now, last: s.time };
        t = clock.current.t0 + (now - clock.current.wall0) / 1000;
        if (t >= s.total) { t = s.total; setPlaying(false); }
        clock.current.last = t;
        setTime(t);
      }
      const src = sources.current;
      // Hovering with no footage to try it on: play it on the built-in demo clip instead.
      if (!s.playing && s.hover && !s.hoverState) {
        const d = getDemo();
        if (d) {
          const { win, still } = d.build(s.hover);
          const dt = win ? loopTime(win, hoverSince.current, now) : still;
          if (!demoSrc.current || demoSrc.current.H !== s.ph) demoSrc.current = { H: s.ph, p: d.providerFor(s.ph) };
          src.syncAll({ main: [], layers: [] }, { tracks: { audio: [] } }, 0, false);
          comp.current.render(d.sceneAt(s.hover, dt), demoSrc.current.p, { W: s.pw, H: s.ph, background: 'black', toScreen: true });
          window.__previewInfo = { t: dt, hover: 'demo', frame: comp.current.frame };
          geo.current = new Map();
          if (boxRef.current) boxRef.current.style.display = 'none';
          if (regionRef.current) regionRef.current.style.display = 'none';
          return;
        }
      }
      let proj = s.project;
      let rolling = s.playing && t < s.total;
      const hs = !s.playing && s.hoverState;
      if (hs) {
        proj = hs.project;
        t = hs.window ? loopTime(hs.window, hoverSince.current, now) : hs.time;
        rolling = !!hs.window;
      }
      src.setProject(proj);
      src.H = s.ph;
      const scene = buildScene(proj, t);
      const active = src.syncAll(scene, proj, t, rolling, { mute: !!hs });
      // Look ahead: pre-load the next clip (or the start of a looping hover preview).
      if (rolling || hs) {
        const ready = src.prime(buildScene(proj, t + 0.6), active, 0.6);
        if (hs && hs.window) ready.push(...src.prime(buildScene(proj, hs.window[0]), active, 0));
        // Hand pre-loaded first frames to the GPU so the clip never starts on a black frame.
        for (const { key, el } of ready) {
          comp.current.upload(key, { source: el, width: el.videoWidth, height: el.videoHeight, version: `p${el.currentTime}` });
        }
      }
      comp.current.render(scene, src, { W: s.pw, H: s.ph, background: s.project.settings.background, toScreen: true });
      if (comp.current.frame % 90 === 0) comp.current.gc(240);
      window.__previewInfo = { t, hover: !!hs, frame: comp.current.frame };
      measure(scene, s);
      positionBox(s);
      positionRegion(s);
      updateOverlay(s);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /** Where each visible layer sits, for hit testing and the selection box. */
  function measure(scene, s) {
    const g = new Map();
    const all = [...scene.main.map((l) => ({ ...l, z: 0 })), ...scene.layers.map((l, i) => ({ ...l, z: i + 1 }))];
    for (const l of all) {
      let sw;
      let sh;
      if (l.kind === 'text') {
        const L = layoutText(l.clip, s.ph);
        sw = L.width;
        sh = L.height;
      } else {
        sw = l.media.width || s.pw;
        sh = l.media.height || s.ph;
      }
      const pl = comp.current.placement(l, sw, sh, s.pw, s.ph);
      const m = pl.mat;
      g.set(l.id, { cx: m[6] + 0.5 * (m[0] + m[3]), cy: m[7] + 0.5 * (m[1] + m[4]), w: pl.w, h: pl.h, rot: l.rotation, z: l.z });
    }
    geo.current = g;
  }

  function positionBox(s) {
    const box = boxRef.current;
    const canvas = canvasRef.current;
    if (!box || !canvas) return;
    const g = s.selectedId && geo.current.get(s.selectedId);
    if (!g) { box.style.display = 'none'; return; }
    const r = canvas.getBoundingClientRect();
    const parent = box.parentElement.getBoundingClientRect();
    const sx = r.width / s.pw;
    box.style.display = 'block';
    box.style.width = `${g.w * sx}px`;
    box.style.height = `${g.h * sx}px`;
    box.style.left = `${r.left - parent.left + g.cx * sx - (g.w * sx) / 2}px`;
    box.style.top = `${r.top - parent.top + g.cy * sx - (g.h * sx) / 2}px`;
    box.style.transform = `rotate(${g.rot}deg)`;
  }

  // ------------------------------------------------------------------ on-canvas editing in a clip's own coordinates
  const uvToCanvas = (g, u, v) => {
    const a = (g.rot * Math.PI) / 180;
    const lx = (u - 0.5) * g.w;
    const ly = (v - 0.5) * g.h;
    return { x: g.cx + lx * Math.cos(a) - ly * Math.sin(a), y: g.cy + lx * Math.sin(a) + ly * Math.cos(a) };
  };
  const canvasToUv = (g, x, y) => {
    const a = (-g.rot * Math.PI) / 180;
    const dx = x - g.cx;
    const dy = y - g.cy;
    return { u: (dx * Math.cos(a) - dy * Math.sin(a)) / g.w + 0.5, v: (dx * Math.sin(a) + dy * Math.cos(a)) / g.h + 0.5 };
  };

  /** The box / mask being edited and the geometry of its clip right now. */
  function editGeo(s) {
    const ue = s.editRegion;
    if (!ue || ue.kind === 'trackview') return null;
    const g = geo.current.get(ue.clipId);
    if (!g) return null;
    const tg = editTarget(s.project, { kind: 'removal', ...ue }, s.time);
    return tg ? { g, tg, ue: { kind: 'removal', ...ue } } : null;
  }

  function positionRegion(s) {
    const box = regionRef.current;
    const canvas = canvasRef.current;
    if (!box || !canvas) return;
    const eg = editGeo(s);
    // While editing a box or pen mask, the layer's own selection handles step aside.
    if (eg && boxRef.current) boxRef.current.style.display = 'none';
    if (!eg || eg.ue.kind === 'pen') { box.style.display = 'none'; return; }
    const { g, tg, ue } = eg;
    const r = tg.rect;
    const c = uvToCanvas(g, r.cx, r.cy);
    const rc = canvas.getBoundingClientRect();
    const parent = box.parentElement.getBoundingClientRect();
    const sx = rc.width / s.pw;
    const w = r.w * g.w * sx;
    const h = r.h * g.h * sx;
    box.style.display = 'block';
    box.dataset.kind = ue.kind;
    box.style.width = `${w}px`;
    box.style.height = `${h}px`;
    box.style.left = `${rc.left - parent.left + c.x * sx - w / 2}px`;
    box.style.top = `${rc.top - parent.top + c.y * sx - h / 2}px`;
    box.style.transform = `rotate(${g.rot + (r.rot || 0)}deg)`;
    const label = box.querySelector('.region-label');
    if (label) label.textContent = { track: 'object to track', removal: 'remove', mask: 'mask' }[ue.kind] || '';
  }

  /** SVG overlay: pen-mask points and the tracked path, drawn in canvas pixels. */
  const [overlay, setOverlay] = useState(null);
  const overlayKey = useRef('');
  function updateOverlay(s) {
    let next = null;
    const ue = s.editRegion;
    const canvas = canvasRef.current;
    if (ue && canvas) {
      const g = geo.current.get(ue.clipId);
      const f = g && findClip(s.project, ue.clipId);
      if (g && f) {
        const rc = canvas.getBoundingClientRect();
        const parent = canvas.parentElement.getBoundingClientRect();
        next = { left: rc.left - parent.left, top: rc.top - parent.top, width: rc.width, height: rc.height, pen: null, path: null };
        if (ue.kind === 'pen') {
          const tg = editTarget(s.project, ue, s.time);
          next.pen = (tg?.mask?.points || []).map((q) => uvToCanvas(g, q.x, q.y));
        }
        const tr = f.clip.track;
        if (tr && (ue.kind === 'track' || ue.kind === 'trackview' || ue.kind === 'pen' || ue.kind === 'mask')) {
          const step = Math.max(1, Math.floor(tr.points.length / 300));
          next.path = tr.points.filter((_, i) => i % step === 0).map((q) => ({ ...uvToCanvas(g, q.x, q.y), lost: q.lost }));
          const lt = Math.max(0, s.time - clipStart(s.project, f.clip.id));
          const now = trackAt(tr, f.clip.in + lt * (f.clip.speed || 1));
          if (now) next.now = uvToCanvas(g, now.x, now.y);
        }
      }
    }
    const key = next ? JSON.stringify(next) : '';
    if (key !== overlayKey.current) { overlayKey.current = key; setOverlay(next); }
  }

  const startEditDrag = (e, mode) => {
    e.preventDefault();
    e.stopPropagation();
    const s = live.current;
    const eg = editGeo(s);
    if (!eg) return;
    const { g, tg, ue } = eg;
    const r0 = { ...tg.rect };
    const p0 = toCanvas(e);
    const u0 = canvasToUv(g, p0.x, p0.y);
    actions.begin();
    const move = (ev) => {
      const p = toCanvas(ev);
      const u = canvasToUv(g, p.x, p.y);
      let r = r0;
      if (mode === 'move') r = { ...r0, cx: r0.cx + (u.u - u0.u), cy: r0.cy + (u.v - u0.v) };
      else if (mode === 'corner') {
        // Resize symmetrically about the centre, in the box's own (rotated) axes.
        const lx = (u.u - r0.cx) * g.w;
        const ly = (u.v - r0.cy) * g.h;
        const a = (-(r0.rot || 0) * Math.PI) / 180;
        const qx = lx * Math.cos(a) - ly * Math.sin(a);
        const qy = lx * Math.sin(a) + ly * Math.cos(a);
        r = { ...r0, w: Math.max(0.01, (2 * Math.abs(qx)) / g.w), h: Math.max(0.01, (2 * Math.abs(qy)) / g.h) };
      } else if (mode === 'rotate') {
        const deg = (Math.atan2((u.v - r0.cy) * g.h, (u.u - r0.cx) * g.w) * 180) / Math.PI + 90;
        let rot = Math.round(deg);
        if (rot > 180) rot -= 360;
        r = { ...r0, rot };
      }
      const patch = tg.toPatch(r);
      if (patch.mask) {
        const keys = mode === 'move' ? ['x', 'y'] : mode === 'corner' ? ['w', 'h'] : ['rotation'];
        patch.mask = Object.fromEntries(keys.map((k) => [k, patch.mask[k]]));
      }
      actions.applyEdit(ue, patch, { live: true });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      actions.commit();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  // Pen mask: click to add a point, drag a point to move it, double-click a point to delete it.
  const penAdd = (e) => {
    const s = live.current;
    const eg = editGeo(s);
    if (!eg || eg.ue.kind !== 'pen') return false;
    e.preventDefault();
    e.stopPropagation();
    const p = toCanvas(e);
    const u = canvasToUv(eg.g, p.x, p.y);
    const cur = eg.tg.mask.points || [];
    if (cur.length >= 24) return true;
    actions.applyEdit(eg.ue, { points: eg.tg.pointsToBase([...cur, { x: u.u, y: u.v }]) });
    return true;
  };
  const penDrag = (e, i) => {
    e.preventDefault();
    e.stopPropagation();
    const s = live.current;
    const eg = editGeo(s);
    if (!eg) return;
    const pts0 = eg.tg.mask.points || [];
    actions.begin();
    const move = (ev) => {
      const p = toCanvas(ev);
      const u = canvasToUv(eg.g, p.x, p.y);
      const pts = pts0.map((q, j) => (j === i ? { x: u.u, y: u.v } : q));
      actions.applyEdit(eg.ue, { points: eg.tg.pointsToBase(pts) }, { live: true });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      actions.commit();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const penDelete = (e, i) => {
    e.preventDefault();
    e.stopPropagation();
    const eg = editGeo(live.current);
    if (!eg) return;
    const pts = (eg.tg.mask.points || []).filter((_, j) => j !== i);
    actions.applyEdit(eg.ue, { points: eg.tg.pointsToBase(pts) });
  };

  const toCanvas = (e) => {
    const r = canvasRef.current.getBoundingClientRect();
    const s = live.current;
    return { x: ((e.clientX - r.left) / r.width) * s.pw, y: ((e.clientY - r.top) / r.height) * s.ph };
  };

  function hit(x, y) {
    const items = [...geo.current.entries()].sort((a, b) => b[1].z - a[1].z);
    for (const [id, g] of items) {
      const a = (-g.rot * Math.PI) / 180;
      const dx = x - g.cx;
      const dy = y - g.cy;
      const lx = dx * Math.cos(a) - dy * Math.sin(a);
      const ly = dx * Math.sin(a) + dy * Math.cos(a);
      if (Math.abs(lx) <= g.w / 2 && Math.abs(ly) <= g.h / 2) return id;
    }
    return null;
  }

  /** Drag on the canvas or the selection box: move, scale (corners) or rotate (knob). */
  const startDrag = (e, mode) => {
    e.preventDefault();
    e.stopPropagation();
    const s = live.current;
    const p0 = toCanvas(e);
    let id = s.selectedId;
    if (mode === 'move' && e.currentTarget === canvasRef.current) {
      id = hit(p0.x, p0.y);
      setSelectedId(id);
      if (!id) return;
    }
    const f = findClip(s.project, id);
    const g = geo.current.get(id);
    if (!f || !g) return;
    const tf = transformAt(f.clip, s.time - clipStart(s.project, id));
    actions.begin();
    const a0 = Math.atan2(p0.y - g.cy, p0.x - g.cx);
    const d0 = Math.hypot(p0.x - g.cx, p0.y - g.cy) || 1;
    const move = (ev) => {
      const p = toCanvas(ev);
      if (mode === 'move') {
        let x = tf.x + (p.x - p0.x) / s.pw;
        let y = tf.y + (p.y - p0.y) / s.ph;
        if (Math.abs(x - 0.5) < 0.012) x = 0.5;
        if (Math.abs(y - 0.5) < 0.012) y = 0.5;
        actions.setProps(id, { x, y }, { live: true });
      } else if (mode === 'scale') {
        const d = Math.hypot(p.x - g.cx, p.y - g.cy);
        actions.setProps(id, { scale: Math.max(0.02, tf.scale * (d / d0)) }, { live: true });
      } else {
        let deg = tf.rotation + ((Math.atan2(p.y - g.cy, p.x - g.cx) - a0) * 180) / Math.PI;
        const snap = Math.round(deg / 90) * 90;
        if (Math.abs(deg - snap) < 4) deg = snap;
        actions.setProps(id, { rotation: Math.round(deg * 10) / 10 }, { live: true });
      }
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      actions.commit();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  return (
    <section className="preview">
      <div className="stage">
        <canvas ref={canvasRef} width={pw} height={ph} onPointerDown={(e) => { if (!penAdd(e)) startDrag(e, 'move'); }}
          className={editRegion?.kind === 'pen' ? 'pen-mode' : ''} />
        <div ref={boxRef} className="sel-box" onPointerDown={(e) => startDrag(e, 'move')}>
          {['tl', 'tr', 'bl', 'br'].map((c) => <span key={c} className={`h ${c}`} onPointerDown={(e) => startDrag(e, 'scale')} />)}
          <span className="h rot" onPointerDown={(e) => startDrag(e, 'rotate')} title="Rotate" />
        </div>
        <div ref={regionRef} className="region-box" onPointerDown={(e) => startEditDrag(e, 'move')} title="Drag to move, corners to resize">
          <span className="region-label" />
          {['tl', 'tr', 'bl', 'br'].map((c) => <span key={c} className={`h ${c}`} onPointerDown={(e) => startEditDrag(e, 'corner')} />)}
          <span className="h rot" onPointerDown={(e) => startEditDrag(e, 'rotate')} title="Rotate" />
        </div>
        {overlay && (
          <svg className="edit-overlay" style={{ left: overlay.left, top: overlay.top, width: overlay.width, height: overlay.height }}
            viewBox={`0 0 ${pw} ${ph}`} preserveAspectRatio="none">
            {overlay.path && <polyline className="track-path" points={overlay.path.map((q) => `${q.x},${q.y}`).join(' ')} />}
            {overlay.path && overlay.path.filter((q) => q.lost).map((q, i) => <circle key={`l${i}`} className="track-lost" cx={q.x} cy={q.y} r={3} />)}
            {overlay.now && <circle className="track-now" cx={overlay.now.x} cy={overlay.now.y} r={6} />}
            {overlay.pen && overlay.pen.length > 1 && <polygon className="pen-shape" points={overlay.pen.map((q) => `${q.x},${q.y}`).join(' ')} />}
            {overlay.pen && overlay.pen.map((q, i) => (
              <circle key={i} className={`pen-pt ${i === 0 ? 'first' : ''}`} cx={q.x} cy={q.y} r={7}
                onPointerDown={(e) => penDrag(e, i)} onDoubleClick={(e) => penDelete(e, i)} />
            ))}
          </svg>
        )}
        {!project.tracks.main.length && !hover && !glError && <div className="stage-empty">Import media and add it to the timeline to start editing</div>}
        {glError && <div className="stage-empty error">Video preview needs WebGL 2, which this browser has turned off. Try Chrome or Edge with hardware acceleration on.</div>}
        {hover && !playing && <div className="preview-badge">{hoverState ? 'Preview on your video' : 'Demo'}</div>}
      </div>
      <div className="transport">
        <span className="tc">{fmtTime(time)}</span>
        <button className="ghost icon" onClick={() => setTime(0)} title="Go to start (Home)">⏮</button>
        <button className="play" onClick={() => setPlaying(!playing)} disabled={!total} title="Play / pause (Space)">{playing ? '❚❚' : '▶'}</button>
        <button className="ghost icon" onClick={() => setTime(total)} title="Go to end (End)">⏭</button>
        <span className="tc dim">{fmtTime(total)}</span>
      </div>
    </section>
  );
}
