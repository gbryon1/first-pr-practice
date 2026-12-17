import React, { useEffect, useMemo, useRef, useState } from 'react';
import { layoutMain, clipDuration, fmtTime, rowCount, freeDuration, avgSpeed } from '../lib/project.js';
import { keyframeTimes } from '../lib/animate.js';
import { TRANSITIONS } from '../lib/catalog.js';

const MEDIA_TYPE = 'application/x-clipforge-media';
const STEPS = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
const LABEL = 78;
const ROW_H = { text: 28, overlay: 42, main: 66, audio: 40 };

function drag(e, move, up) {
  e.preventDefault();
  e.stopPropagation();
  const x0 = e.clientX;
  const y0 = e.clientY;
  let moved = false;
  const onMove = (ev) => {
    const dx = ev.clientX - x0;
    if (!moved && Math.abs(dx) < 3 && Math.abs(ev.clientY - y0) < 3) return;
    moved = true;
    move(dx, ev);
  };
  const onUp = (ev) => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    if (up) up(moved, ev);
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
}

const rowUnder = (ev, track) => {
  const el = document.elementsFromPoint(ev.clientX, ev.clientY).find((n) => n.dataset && n.dataset.track === track && n.dataset.row !== undefined);
  return el ? Number(el.dataset.row) : null;
};

const clash = (clips, track, c, row, start) => clips.some((o) => o.id !== c.id && (o.row ?? 0) === row &&
  start < o.start + freeDuration(track, o) - 1e-3 && o.start < start + freeDuration(track, c) - 1e-3);

export default function Timeline({
  project, time, setTime, end, selectedId, setSelectedId, update, begin, commit, zoom, setZoom,
  onSplit, onDelete, onDuplicate, onAddText, onDropMedia, onFiles, playing, onTransition,
}) {
  const pps = zoom;
  const scrollRef = useRef(null);
  const contentRef = useRef(null);
  const [reorder, setReorder] = useState(null);
  const [dropHint, setDropHint] = useState(null);
  const media = useMemo(() => new Map(project.media.map((m) => [m.id, m])), [project.media]);
  const layout = useMemo(() => layoutMain(project), [project]);
  const width = Math.max((end + 20) * pps, 1200);

  const timeAt = (clientX) => {
    const r = contentRef.current.getBoundingClientRect();
    return Math.max(0, (clientX - r.left - LABEL) / pps);
  };

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !playing) return;
    const x = time * pps;
    const view = el.clientWidth - LABEL;
    if (x > el.scrollLeft + view - 60 || x < el.scrollLeft) el.scrollLeft = Math.max(0, x - 80);
  }, [time, playing, pps]);

  // Keep the main track in view when text / overlay rows are added above it.
  const textRows = rowCount(project.tracks.text);
  const overlayRows = rowCount(project.tracks.overlay);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const mainTop = 24 + (textRows + 1) * ROW_H.text + (overlayRows + 1) * ROW_H.overlay;
    const want = mainTop + ROW_H.main + ROW_H.audio - el.clientHeight;
    if (el.scrollTop < want || el.scrollTop > mainTop - 24) el.scrollTop = Math.max(0, want);
  }, [textRows, overlayRows]);

  useEffect(() => {
    const el = scrollRef.current;
    const onWheel = (e) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const t = timeAt(e.clientX);
      const next = Math.max(8, Math.min(500, pps * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
      setZoom(next);
      requestAnimationFrame(() => {
        const r = el.getBoundingClientRect();
        el.scrollLeft = t * next - (e.clientX - r.left - LABEL);
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  });

  const snapper = (selfId) => {
    const pts = [0, time];
    layout.forEach((l) => { pts.push(l.start, l.end); });
    for (const tr of ['overlay', 'text', 'audio']) {
      project.tracks[tr].forEach((c) => { if (c.id !== selfId) pts.push(c.start, c.start + freeDuration(tr, c)); });
    }
    const th = 8 / pps;
    return (v) => {
      let best = v;
      let bd = th;
      for (const p of pts) { const d = Math.abs(p - v); if (d < bd) { bd = d; best = p; } }
      return { v: best, d: best === v ? Infinity : bd };
    };
  };

  const scrub = (e) => {
    if (e.button !== 0) return;
    setTime(Math.min(end, timeAt(e.clientX)));
    drag(e, (_dx, ev) => setTime(Math.min(end, timeAt(ev.clientX))));
  };

  // ---------- main track
  const mainDown = (e, l, index) => {
    if (e.button !== 0) return;
    setSelectedId(l.clip.id);
    drag(e, (dx, ev) => {
      const t = timeAt(ev.clientX);
      let idx = 0;
      layout.forEach((o, i) => { if (i !== index && (o.start + o.end) / 2 < t) idx += 1; });
      setReorder({ id: l.clip.id, dx, index: idx });
    }, (moved) => {
      setReorder((r) => {
        if (moved && r) {
          update((p) => {
            const [c] = p.tracks.main.splice(index, 1);
            p.tracks.main.splice(r.index, 0, c);
          });
        }
        return null;
      });
    });
  };

  const trimMain = (e, l, index, side) => {
    const orig = { ...l.clip };
    const m = media.get(orig.mediaId);
    const max = m?.type === 'image' ? 3600 : (m?.duration ?? orig.out);
    setSelectedId(orig.id);
    begin();
    drag(e, (dx) => {
      const dt = dx / pps;
      update((p) => {
        const c = p.tracks.main[index];
        const sp = avgSpeed(orig);
        const min = 0.1 * sp;
        if (side === 'l') c.in = Math.max(0, Math.min(orig.out - min, orig.in + dt * sp));
        else c.out = Math.min(max, Math.max(orig.in + min, orig.out + dt * sp));
      }, { live: true });
    }, () => commit());
  };

  // ---------- free tracks (overlay / text / audio)
  const freeDown = (e, track, clip, mode) => {
    if (e.button !== 0) return;
    setSelectedId(clip.id);
    const orig = structuredClone(clip);
    const dur = freeDuration(track, clip);
    const snap = snapper(clip.id);
    const m = track !== 'text' ? media.get(clip.mediaId) : null;
    const maxOut = m?.type === 'image' ? 3600 : (m?.duration ?? orig.out);
    begin();
    drag(e, (dx, ev) => {
      const dt = dx / pps;
      update((p) => {
        const list = p.tracks[track];
        const c = list.find((x) => x.id === clip.id);
        if (!c) return;
        if (mode === 'move') {
          let s = Math.max(0, orig.start + dt);
          const a = snap(s);
          const b = snap(s + dur);
          if (a.d <= b.d && a.d !== Infinity) s = a.v; else if (b.d !== Infinity) s = b.v - dur;
          s = Math.max(0, s);
          const want = rowUnder(ev, track);
          let row = c.row ?? 0;
          if (want !== null && !clash(list, track, c, want, s)) row = want;
          if (clash(list, track, c, row, s)) return;
          c.start = s;
          c.row = row;
        } else if (track === 'text') {
          const oEnd = orig.start + orig.duration;
          if (mode === 'l') {
            const s = Math.max(0, Math.min(oEnd - 0.1, snap(orig.start + dt).v));
            c.start = s;
            c.duration = oEnd - s;
          } else c.duration = Math.max(0.1, snap(oEnd + dt).v - orig.start);
        } else if (mode === 'l') {
          let d = Math.max(dt, -orig.in / orig.speed, -orig.start);
          d = Math.min(d, (orig.out - orig.in) / orig.speed - 0.1);
          c.in = orig.in + d * orig.speed;
          c.start = orig.start + d;
        } else {
          c.out = Math.min(maxOut, Math.max(orig.in + 0.1, orig.out + dt * orig.speed));
        }
      }, { live: true });
    }, () => commit());
  };

  // ---------- drops
  const dragOver = (track, row) => (e) => {
    const isMedia = e.dataTransfer.types.includes(MEDIA_TYPE);
    if (!isMedia && !e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    setDropHint({ track, row, x: timeAt(e.clientX) * pps });
  };
  const drop = (track, row) => (e) => {
    e.preventDefault();
    setDropHint(null);
    if (e.dataTransfer.files.length) { onFiles(e.dataTransfer.files); return; }
    const m = media.get(e.dataTransfer.getData(MEDIA_TYPE));
    if (!m) return;
    const t = timeAt(e.clientX);
    if (track === 'audio' || m.type === 'audio') {
      if (m.hasAudio) onDropMedia(m, { track: 'audio', start: t, row: track === 'audio' ? row : undefined });
    } else if (track === 'overlay') {
      onDropMedia(m, { track: 'overlay', start: t, row });
    } else {
      let idx = 0;
      layout.forEach((o) => { if ((o.start + o.end) / 2 < t) idx += 1; });
      onDropMedia(m, { index: idx });
    }
  };

  const insertX = (r) => layout.filter((o) => o.clip.id !== r.id).slice(0, r.index)
    .reduce((sum, o) => sum + (o.end - o.start - o.transitionOut), 0);

  const step = STEPS.find((s) => s * pps >= 70) || 600;
  const ticks = [];
  for (let t = 0; t * pps < width; t += step) ticks.push(t);

  const visualBg = (m, c) => {
    const sp = avgSpeed(c);
    if (m.type === 'video' && m.strip) {
      return { backgroundImage: `url(${m.strip})`, backgroundSize: `${(m.duration / sp) * pps}px 100%`, backgroundPositionX: `${-(c.in / sp) * pps}px` };
    }
    return m.thumb ? { backgroundImage: `url(${m.thumb})`, backgroundSize: 'auto 100%', backgroundRepeat: 'repeat-x' } : {};
  };

  const diamonds = (c) => (c.id === selectedId ? keyframeTimes(c).map((t) => (
    <span key={t} className="kf" style={{ left: t * pps }} title={`Keyframe at ${t.toFixed(2)}s`} />
  )) : null);

  const badges = (c) => (
    <>
      {c.speed && c.speed !== 1 && <em> {c.speed}x</em>}
      {c.effects?.length > 0 && <em className="fxb"> fx{c.effects.length > 1 ? c.effects.length : ''}</em>}
      {c.filter && c.filter !== 'None' && <em> · {c.filter}</em>}
      {c.matteMediaId && <em> · cutout</em>}
      {c.reversed && <em> · reversed</em>}
      {c.track && <em className="trk"> · tracked</em>}
      {c.follow && <em className="trk"> · following</em>}
    </>
  );

  const freeClip = (track, c) => {
    const m = track !== 'text' ? media.get(c.mediaId) || {} : null;
    const w = freeDuration(track, c) * pps;
    const cls = track === 'text' ? (c.kind === 'sticker' ? 'sticker-clip' : c.kind === 'caption' ? 'caption-clip' : 'text-clip') : `${track}-clip`;
    return (
      <div
        key={c.id}
        className={`clip ${cls} ${selectedId === c.id ? 'selected' : ''}`}
        style={{ left: c.start * pps, width: Math.max(4, w) }}
        onPointerDown={(e) => freeDown(e, track, c, 'move')}
        data-clip={c.id}
      >
        {track === 'overlay' && <div className="strip" style={visualBg(m, c)} />}
        {track === 'audio' && m.wave && <div className="wave full" style={{ backgroundImage: `url(${m.wave})`, backgroundSize: `${(m.duration / avgSpeed(c)) * pps}px 100%`, backgroundPositionX: `${-(c.in / avgSpeed(c)) * pps}px` }} />}
        <div className="handle l" onPointerDown={(e) => freeDown(e, track, c, 'l')} />
        <span className="clip-label">
          {track === 'text' ? `${c.kind === 'sticker' ? '' : 'T '}${String(c.text).split('\n')[0]}` : track === 'audio' ? `♪ ${m.name}` : m.name}
          {track !== 'audio' && badges(c)}
        </span>
        {diamonds(c)}
        {c.beats && c.beats.map((b, i) => <span key={`b${i}`} className="beat" style={{ left: ((b - c.in) / (c.speed || 1)) * pps }} />)}
        {c.volumeKeys && <svg className="duck-line" viewBox={`0 0 ${Math.max(1, w)} 20`} preserveAspectRatio="none"><polyline points={c.volumeKeys.map((k) => `${k.t * pps},${20 - k.v * 18}`).join(' ')} /></svg>}
        <div className="handle r" onPointerDown={(e) => freeDown(e, track, c, 'r')} />
      </div>
    );
  };

  const rowsFor = (track) => {
    const n = rowCount(project.tracks[track]) + 1;
    const rows = Array.from({ length: n }, (_, i) => i);
    return track === 'audio' ? rows : rows.reverse();
  };

  const rowEl = (track, row) => (
    <div className="tl-row" key={`${track}${row}`}>
      <div className={`tl-label ${track}`} style={{ height: ROW_H[track] }}>{row === (track === 'audio' ? 0 : rowsFor(track)[0]) ? { text: 'Text', overlay: 'Overlay', audio: 'Audio' }[track] : ''}</div>
      <div
        className={`track ${track}`} style={{ width, height: ROW_H[track] }}
        data-track={track} data-row={row}
        onPointerDown={scrub} onDragOver={dragOver(track, row)} onDrop={drop(track, row)} onDragLeave={() => setDropHint(null)}
      >
        {project.tracks[track].filter((c) => (c.row ?? 0) === row).map((c) => freeClip(track, c))}
        {dropHint && dropHint.track === track && dropHint.row === row && <div className="drop-marker" style={{ left: dropHint.x }} />}
      </div>
    </div>
  );

  return (
    <section className="timeline">
      <div className="tl-toolbar">
        <button className="ghost" onClick={onSplit} title="Split at playhead (S)">✂ Split</button>
        <button className="ghost" onClick={onDuplicate} disabled={!selectedId} title="Duplicate (Ctrl+D)">⧉ Duplicate</button>
        <button className="ghost" onClick={onDelete} disabled={!selectedId} title="Delete (Del)">🗑 Delete</button>
        <button className="ghost" onClick={onAddText} title="Add text at playhead">T Add text</button>
        <div className="spacer" />
        <span className="dim">{fmtTime(time)} / {fmtTime(end)}</span>
        <label className="zoom">
          <span>−</span>
          <input type="range" min="8" max="500" value={zoom} onChange={(e) => setZoom(Number(e.target.value))} />
          <span>＋</span>
        </label>
      </div>
      <div className="tl-scroll" ref={scrollRef}>
        <div className="tl-content" ref={contentRef} style={{ width: width + LABEL }}>
          <div className="tl-row ruler-row">
            <div className="tl-label corner" />
            <div className="ruler" style={{ width }} onPointerDown={scrub}>
              {ticks.map((t) => <div key={t} className="tick" style={{ left: t * pps }}><span>{fmtTime(t, step < 1)}</span></div>)}
            </div>
          </div>

          {rowsFor('text').map((r) => rowEl('text', r))}
          {rowsFor('overlay').map((r) => rowEl('overlay', r))}

          <div className="tl-row">
            <div className="tl-label main" style={{ height: ROW_H.main }}>Main</div>
            <div className="track main" style={{ width, height: ROW_H.main }} data-track="main"
              onPointerDown={scrub} onDragOver={dragOver('main', 0)} onDrop={drop('main', 0)} onDragLeave={() => setDropHint(null)}>
              {layout.length === 0 && <div className="track-hint">Drag clips here</div>}
              {layout.map((l, i) => {
                const m = media.get(l.clip.mediaId) || {};
                const dragging = reorder && reorder.id === l.clip.id;
                return (
                  <div
                    key={l.clip.id}
                    className={`clip main-clip ${selectedId === l.clip.id ? 'selected' : ''} ${dragging ? 'dragging' : ''}`}
                    style={{ left: l.start * pps, width: Math.max(4, (l.end - l.start) * pps), zIndex: i + 1, transform: dragging ? `translateX(${reorder.dx}px)` : undefined }}
                    onPointerDown={(e) => mainDown(e, l, i)}
                    data-clip={l.clip.id}
                  >
                    <div className="strip" style={visualBg(m, l.clip)} />
                    {m.wave && m.type === 'video' && l.clip.volume > 0 && (
                      <div className="wave" style={{ backgroundImage: `url(${m.wave})`, backgroundSize: `${(m.duration / avgSpeed(l.clip)) * pps}px 100%`, backgroundPositionX: `${-(l.clip.in / avgSpeed(l.clip)) * pps}px` }} />
                    )}
                    {l.transitionIn > 0 && <div className="tr-overlap" style={{ width: l.transitionIn * pps }} />}
                    <div className="handle l" onPointerDown={(e) => trimMain(e, l, i, 'l')} />
                    <span className="clip-label">{m.name || 'missing media'}{badges(l.clip)}</span>
                    <span className="clip-dur">{fmtTime(l.end - l.start)}</span>
                    {diamonds(l.clip)}
                    <div className="handle r" onPointerDown={(e) => trimMain(e, l, i, 'r')} />
                  </div>
                );
              })}
              {layout.slice(0, -1).map((l, i) => {
                const tr = l.clip.transition;
                const x = (l.end - l.transitionOut / 2) * pps;
                return (
                  <button
                    key={`j${l.clip.id}`}
                    className={`junction ${tr ? 'on' : ''}`}
                    style={{ left: x }}
                    title={tr ? `${TRANSITIONS.find((t) => t.id === tr.type)?.name} (${l.transitionOut.toFixed(1)}s)` : 'Add a transition'}
                    onPointerDown={(e) => { e.stopPropagation(); onTransition(i); }}
                    data-junction={i}
                  >⧓</button>
                );
              })}
              {reorder && <div className="insert-marker" style={{ left: insertX(reorder) * pps }} />}
              {dropHint && dropHint.track === 'main' && <div className="drop-marker" style={{ left: dropHint.x }} />}
            </div>
          </div>

          {rowsFor('audio').map((r) => rowEl('audio', r))}

          <div className="playhead" style={{ left: LABEL + time * pps }} />
        </div>
      </div>
    </section>
  );
}
