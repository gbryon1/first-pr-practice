import React, { useEffect, useMemo, useRef, useState } from 'react';
import { fmtTime, clipStart, findClip } from '../lib/project.js';
import { transformAt } from '../lib/animate.js';
import { buildScene } from '../lib/scene.js';
import { Compositor } from '../lib/gl/compositor.js';
import { PreviewSources } from '../lib/sources.js';
import { layoutText } from '../lib/draw.js';
import { applyHover, loopTime } from '../lib/hover.js';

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
  live.current = { project, time, playing, total, selectedId, pw, ph, editRegion, hoverState };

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

  /** The removal area being placed, drawn in the clip's own (rotated, scaled) frame. */
  function regionGeo(s) {
    const er = s.editRegion;
    if (!er) return null;
    const g = geo.current.get(er.clipId);
    const f = findClip(s.project, er.clipId);
    const r = f?.clip.removals?.[er.index];
    if (!g || !r) return null;
    const a = (g.rot * Math.PI) / 180;
    const lx = (r.x + r.w / 2 - 0.5) * g.w;
    const ly = (r.y + r.h / 2 - 0.5) * g.h;
    return { g, r, cx: g.cx + lx * Math.cos(a) - ly * Math.sin(a), cy: g.cy + lx * Math.sin(a) + ly * Math.cos(a), w: r.w * g.w, h: r.h * g.h };
  }

  function positionRegion(s) {
    const box = regionRef.current;
    const canvas = canvasRef.current;
    if (!box || !canvas) return;
    const rg = regionGeo(s);
    if (!rg) { box.style.display = 'none'; return; }
    if (boxRef.current) boxRef.current.style.display = 'none';
    const rc = canvas.getBoundingClientRect();
    const parent = box.parentElement.getBoundingClientRect();
    const sx = rc.width / s.pw;
    box.style.display = 'block';
    box.style.width = `${rg.w * sx}px`;
    box.style.height = `${rg.h * sx}px`;
    box.style.left = `${rc.left - parent.left + rg.cx * sx - (rg.w * sx) / 2}px`;
    box.style.top = `${rc.top - parent.top + rg.cy * sx - (rg.h * sx) / 2}px`;
    box.style.transform = `rotate(${rg.g.rot}deg)`;
  }

  const startRegionDrag = (e, mode) => {
    e.preventDefault();
    e.stopPropagation();
    const s = live.current;
    const rg = regionGeo(s);
    if (!rg) return;
    const { g, r } = rg;
    const r0 = { ...r };
    const p0 = toCanvas(e);
    const a = (g.rot * Math.PI) / 180;
    actions.begin();
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const move = (ev) => {
      const p = toCanvas(ev);
      const dx = p.x - p0.x;
      const dy = p.y - p0.y;
      const du = (dx * Math.cos(a) + dy * Math.sin(a)) / g.w;
      const dv = (-dx * Math.sin(a) + dy * Math.cos(a)) / g.h;
      const n = { ...r0 };
      if (mode === 'move') { n.x = clamp(r0.x + du, 0, 1 - r0.w); n.y = clamp(r0.y + dv, 0, 1 - r0.h); }
      if (mode.includes('l')) { n.x = clamp(r0.x + du, 0, r0.x + r0.w - 0.01); n.w = r0.x + r0.w - n.x; }
      if (mode.includes('r')) n.w = clamp(r0.w + du, 0.01, 1 - r0.x);
      if (mode.includes('t')) { n.y = clamp(r0.y + dv, 0, r0.y + r0.h - 0.01); n.h = r0.y + r0.h - n.y; }
      if (mode.includes('b')) n.h = clamp(r0.h + dv, 0.01, 1 - r0.y);
      actions.setRegion(s.editRegion.clipId, s.editRegion.index, { x: n.x, y: n.y, w: n.w, h: n.h }, { live: true });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      actions.commit();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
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
        <canvas ref={canvasRef} width={pw} height={ph} onPointerDown={(e) => startDrag(e, 'move')} />
        <div ref={boxRef} className="sel-box" onPointerDown={(e) => startDrag(e, 'move')}>
          {['tl', 'tr', 'bl', 'br'].map((c) => <span key={c} className={`h ${c}`} onPointerDown={(e) => startDrag(e, 'scale')} />)}
          <span className="h rot" onPointerDown={(e) => startDrag(e, 'rotate')} title="Rotate" />
        </div>
        <div ref={regionRef} className="region-box" onPointerDown={(e) => startRegionDrag(e, 'move')} title="Drag to move, corners to resize">
          <span className="region-label">remove</span>
          {['tl', 'tr', 'bl', 'br'].map((c) => <span key={c} className={`h ${c}`} onPointerDown={(e) => startRegionDrag(e, c === 'tl' ? 'lt' : c === 'tr' ? 'rt' : c === 'bl' ? 'lb' : 'rb')} />)}
        </div>
        {!project.tracks.main.length && <div className="stage-empty">Import media and add it to the timeline to start editing</div>}
        {glError && <div className="stage-empty error">{glError}</div>}
        {hoverState && !playing && <div className="preview-badge">Preview</div>}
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
