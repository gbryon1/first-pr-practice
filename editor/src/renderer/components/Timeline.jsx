import React, { useEffect, useMemo, useRef, useState } from 'react';
import { layoutMain, clipDuration, fmtTime } from '../lib/project.js';

const MEDIA_TYPE = 'application/x-clipforge-media';
const STEPS = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];

/** Pointer drag helper: calls move(dx, ev) while dragging, up(moved) on release. */
function drag(e, move, up) {
  e.preventDefault();
  e.stopPropagation();
  const x0 = e.clientX;
  let moved = false;
  const onMove = (ev) => {
    const dx = ev.clientX - x0;
    if (!moved && Math.abs(dx) < 3) return;
    moved = true;
    move(dx, ev);
  };
  const onUp = (ev) => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    up && up(moved, ev);
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
}

export default function Timeline({
  project, time, setTime, end, selectedId, setSelectedId, update, begin, commit, zoom, setZoom,
  onSplit, onDelete, onDuplicate, onAddText, onDropMedia, onFiles, playing,
}) {
  const pps = zoom;
  const scrollRef = useRef(null);
  const contentRef = useRef(null);
  const [reorder, setReorder] = useState(null); // { id, dx, index }
  const [dropHint, setDropHint] = useState(null); // { track, x }
  const media = useMemo(() => new Map(project.media.map((m) => [m.id, m])), [project.media]);
  const layout = useMemo(() => layoutMain(project), [project]);
  const width = Math.max((end + 20) * pps, 1200);

  const timeAt = (clientX) => {
    const r = contentRef.current.getBoundingClientRect();
    return Math.max(0, (clientX - r.left) / pps);
  };

  // Keep the playhead in view while playing.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !playing) return;
    const x = time * pps;
    if (x > el.scrollLeft + el.clientWidth - 60 || x < el.scrollLeft) el.scrollLeft = Math.max(0, x - 80);
  }, [time, playing, pps]);

  // Ctrl/Cmd + wheel zooms around the pointer.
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
        el.scrollLeft = t * next - (e.clientX - r.left);
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  });

  // Snap targets: start, playhead, every clip edge (except the one being dragged).
  const snapper = (selfId) => {
    const pts = [0, time];
    layout.forEach((l) => { pts.push(l.start, l.end); });
    project.tracks.text.forEach((c) => { if (c.id !== selfId) pts.push(c.start, c.start + c.duration); });
    project.tracks.audio.forEach((c) => { if (c.id !== selfId) pts.push(c.start, c.start + clipDuration(c)); });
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

  // ---------- main track ----------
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
        const min = 0.1 * c.speed;
        if (side === 'l') c.in = Math.max(0, Math.min(orig.out - min, orig.in + dt * c.speed));
        else c.out = Math.min(max, Math.max(orig.in + min, orig.out + dt * c.speed));
      }, { live: true });
    }, () => commit());
  };

  // ---------- free tracks (text / audio) ----------
  const freeDown = (e, track, clip, mode) => {
    if (e.button !== 0) return;
    setSelectedId(clip.id);
    const orig = structuredClone(clip);
    const dur = track === 'text' ? clip.duration : clipDuration(clip);
    const snap = snapper(clip.id);
    const m = track === 'audio' ? media.get(clip.mediaId) : null;
    begin();
    drag(e, (dx) => {
      const dt = dx / pps;
      update((p) => {
        const c = p.tracks[track].find((x) => x.id === clip.id);
        if (!c) return;
        if (mode === 'move') {
          let s = Math.max(0, orig.start + dt);
          const a = snap(s);
          const b = snap(s + dur);
          if (a.d <= b.d && a.d !== Infinity) s = a.v; else if (b.d !== Infinity) s = b.v - dur;
          c.start = Math.max(0, s);
        } else if (track === 'text') {
          const oEnd = orig.start + orig.duration;
          if (mode === 'l') {
            const s = Math.max(0, Math.min(oEnd - 0.1, snap(orig.start + dt).v));
            c.start = s; c.duration = oEnd - s;
          } else {
            c.duration = Math.max(0.1, snap(oEnd + dt).v - orig.start);
          }
        } else if (mode === 'l') {
          let d = Math.max(dt, -orig.in / orig.speed, -orig.start);
          d = Math.min(d, (orig.out - orig.in) / orig.speed - 0.1);
          c.in = orig.in + d * orig.speed;
          c.start = orig.start + d;
        } else {
          c.out = Math.min(m?.duration ?? orig.out, Math.max(orig.in + 0.1, orig.out + dt * orig.speed));
        }
      }, { live: true });
    }, () => commit());
  };

  // ---------- drops ----------
  const dragOver = (track) => (e) => {
    const isMedia = e.dataTransfer.types.includes(MEDIA_TYPE);
    if (!isMedia && !e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    setDropHint({ track, x: timeAt(e.clientX) * pps });
  };
  const drop = (track) => (e) => {
    e.preventDefault();
    setDropHint(null);
    if (e.dataTransfer.files.length) { onFiles(e.dataTransfer.files); return; }
    const m = media.get(e.dataTransfer.getData(MEDIA_TYPE));
    if (!m) return;
    const t = timeAt(e.clientX);
    if (track === 'audio') {
      if (m.hasAudio) onDropMedia(m, { track: 'audio', start: t });
    } else if (m.type !== 'audio') {
      let idx = 0;
      layout.forEach((o) => { if ((o.start + o.end) / 2 < t) idx += 1; });
      onDropMedia(m, { index: idx });
    } else {
      onDropMedia(m, { track: 'audio', start: t });
    }
  };

  // Where the dragged clip would land, measured along the other clips.
  const insertX = (r) => layout
    .filter((o) => o.clip.id !== r.id)
    .slice(0, r.index)
    .reduce((sum, o) => sum + (o.end - o.start), 0);

  // ---------- ruler ----------
  const step = STEPS.find((s) => s * pps >= 70) || 600;
  const ticks = [];
  for (let t = 0; t * pps < width; t += step) ticks.push(t);

  const dropMarker = (track) => (dropHint && dropHint.track === track
    ? <div className="drop-marker" style={{ left: dropHint.x }} /> : null);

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
      <div className="tl-body">
        <div className="tl-labels">
          <div className="ruler-spacer" />
          <div className="label text">Text</div>
          <div className="label main">Main</div>
          <div className="label audio">Audio</div>
        </div>
        <div className="tl-scroll" ref={scrollRef}>
          <div className="tl-content" ref={contentRef} style={{ width }}>
            <div className="ruler" onPointerDown={scrub}>
              {ticks.map((t) => (
                <div key={t} className="tick" style={{ left: t * pps }}>
                  <span>{fmtTime(t, step < 1)}</span>
                </div>
              ))}
            </div>

            {/* Text track */}
            <div className="track text" onPointerDown={scrub} onDragOver={dragOver('text')} onDrop={drop('text')}>
              {project.tracks.text.map((c) => (
                <div
                  key={c.id}
                  className={`clip text-clip ${selectedId === c.id ? 'selected' : ''}`}
                  style={{ left: c.start * pps, width: Math.max(4, c.duration * pps) }}
                  onPointerDown={(e) => freeDown(e, 'text', c, 'move')}
                >
                  <div className="handle l" onPointerDown={(e) => freeDown(e, 'text', c, 'l')} />
                  <span className="clip-label">T {c.text.split('\n')[0]}</span>
                  <div className="handle r" onPointerDown={(e) => freeDown(e, 'text', c, 'r')} />
                </div>
              ))}
            </div>

            {/* Main track */}
            <div className="track main" onPointerDown={scrub} onDragOver={dragOver('main')} onDrop={drop('main')}
              onDragLeave={() => setDropHint(null)}>
              {layout.length === 0 && <div className="track-hint">Drag clips here</div>}
              {layout.map((l, i) => {
                const m = media.get(l.clip.mediaId) || {};
                const sp = l.clip.speed;
                const bg = m.type === 'video' && m.strip
                  ? { backgroundImage: `url(${m.strip})`, backgroundSize: `${(m.duration / sp) * pps}px 100%`, backgroundPositionX: `${-(l.clip.in / sp) * pps}px` }
                  : m.thumb ? { backgroundImage: `url(${m.thumb})`, backgroundSize: 'auto 100%', backgroundRepeat: 'repeat-x' } : {};
                const dragging = reorder && reorder.id === l.clip.id;
                return (
                  <React.Fragment key={l.clip.id}>
                    <div
                      className={`clip main-clip ${selectedId === l.clip.id ? 'selected' : ''} ${dragging ? 'dragging' : ''}`}
                      style={{ left: l.start * pps, width: Math.max(4, (l.end - l.start) * pps), transform: dragging ? `translateX(${reorder.dx}px)` : undefined }}
                      onPointerDown={(e) => mainDown(e, l, i)}
                    >
                      <div className="strip" style={bg} />
                      {m.wave && m.type === 'video' && l.clip.volume > 0 && (
                        <div className="wave" style={{ backgroundImage: `url(${m.wave})`, backgroundSize: `${(m.duration / sp) * pps}px 100%`, backgroundPositionX: `${-(l.clip.in / sp) * pps}px` }} />
                      )}
                      <div className="handle l" onPointerDown={(e) => trimMain(e, l, i, 'l')} />
                      <span className="clip-label">
                        {m.name || 'missing media'}
                        {sp !== 1 && <em> {sp}x</em>}
                        {l.clip.filter && l.clip.filter !== 'None' && <em> · {l.clip.filter}</em>}
                      </span>
                      <span className="clip-dur">{fmtTime(l.end - l.start)}</span>
                      <div className="handle r" onPointerDown={(e) => trimMain(e, l, i, 'r')} />
                    </div>
                  </React.Fragment>
                );
              })}
              {reorder && <div className="insert-marker" style={{ left: insertX(reorder) * pps }} />}
              {dropMarker('main')}
            </div>

            {/* Audio track */}
            <div className="track audio" onPointerDown={scrub} onDragOver={dragOver('audio')} onDrop={drop('audio')}
              onDragLeave={() => setDropHint(null)}>
              {project.tracks.audio.map((c) => {
                const m = media.get(c.mediaId) || {};
                const w = clipDuration(c) * pps;
                return (
                  <div
                    key={c.id}
                    className={`clip audio-clip ${selectedId === c.id ? 'selected' : ''}`}
                    style={{ left: c.start * pps, width: Math.max(4, w) }}
                    onPointerDown={(e) => freeDown(e, 'audio', c, 'move')}
                  >
                    {m.wave && <div className="wave full" style={{ backgroundImage: `url(${m.wave})`, backgroundSize: `${(m.duration / c.speed) * pps}px 100%`, backgroundPositionX: `${-(c.in / c.speed) * pps}px` }} />}
                    <div className="handle l" onPointerDown={(e) => freeDown(e, 'audio', c, 'l')} />
                    <span className="clip-label">♪ {m.name}</span>
                    <div className="handle r" onPointerDown={(e) => freeDown(e, 'audio', c, 'r')} />
                  </div>
                );
              })}
              {dropMarker('audio')}
            </div>

            <div className="playhead" style={{ left: time * pps }} />
          </div>
        </div>
      </div>
    </section>
  );
}
