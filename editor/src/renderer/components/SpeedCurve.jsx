import React, { useRef } from 'react';
import { speedAt, PRESETS, presetCurve } from '../../../electron/speedcurve.js';
import { clipDuration, fmtTime } from '../lib/project.js';

const W = 264;
const H = 120;
const LMIN = Math.log10(0.1);
const LMAX = Math.log10(10);
const yOf = (s) => H - ((Math.log10(s) - LMIN) / (LMAX - LMIN)) * H;
const sOf = (y) => 10 ** (LMIN + ((H - y) / H) * (LMAX - LMIN));

/** Speed ramp editor: presets plus a curve of draggable points (speed against position in the clip). */
export default function SpeedCurve({ clip, set, once, begin, commit }) {
  const svg = useRef(null);
  const curve = clip.speedCurve;
  const toLocal = (e) => {
    const r = svg.current.getBoundingClientRect();
    return { x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), y: Math.max(0, Math.min(H, ((e.clientY - r.top) / r.height) * H)) };
  };
  const dragPoint = (e, i) => {
    e.preventDefault();
    e.stopPropagation();
    begin();
    const move = (ev) => {
      const p = toLocal(ev);
      set((c) => {
        const pts = c.speedCurve.points.map((q) => ({ ...q }));
        const lo = i === 0 ? 0 : pts[i - 1].x + 0.02;
        const hi = i === pts.length - 1 ? 1 : pts[i + 1].x - 0.02;
        pts[i] = { x: i === 0 ? 0 : i === pts.length - 1 ? 1 : Math.max(lo, Math.min(hi, p.x)), y: Math.round(sOf(p.y) * 100) / 100 };
        c.speedCurve = { preset: 'custom', points: pts };
      });
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); commit(); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const addPoint = (e) => {
    const p = toLocal(e);
    once((c) => {
      const pts = [...c.speedCurve.points, { x: p.x, y: Math.round(sOf(p.y) * 100) / 100 }].sort((a, b) => a.x - b.x);
      c.speedCurve = { preset: 'custom', points: pts };
    });
  };
  const removePoint = (e, i) => {
    e.stopPropagation();
    if (i === 0 || i === curve.points.length - 1) return;
    once((c) => { c.speedCurve = { preset: 'custom', points: c.speedCurve.points.filter((_, j) => j !== i) }; });
  };

  const path = curve ? Array.from({ length: 65 }, (_, k) => `${k ? 'L' : 'M'}${(k / 64) * W},${yOf(speedAt(curve, k / 64)).toFixed(1)}`).join('') : '';
  return (
    <div className="speed-curve">
      <div className="anim-grid">
        <button className={`anim-chip ${!curve ? 'active' : ''}`} onClick={() => once((c) => { delete c.speedCurve; })}>None</button>
        {Object.entries(PRESETS).map(([id, p]) => (
          <button key={id} className={`anim-chip ${curve?.preset === id ? 'active' : ''}`} onClick={() => once((c) => { c.speedCurve = presetCurve(id); })}>{p.name}</button>
        ))}
        <button className={`anim-chip ${curve?.preset === 'custom' ? 'active' : ''}`}
          onClick={() => once((c) => { c.speedCurve = { preset: 'custom', points: c.speedCurve?.points || [{ x: 0, y: 1 }, { x: 0.5, y: 1 }, { x: 1, y: 1 }] }; })}>Custom</button>
      </div>
      {curve && (
        <>
          <svg ref={svg} viewBox={`0 0 ${W} ${H}`} className="curve-box" onDoubleClick={addPoint}>
            {[0.1, 0.5, 1, 2, 5, 10].map((s) => (
              <g key={s}>
                <line x1={0} x2={W} y1={yOf(s)} y2={yOf(s)} className={s === 1 ? 'grid one' : 'grid'} />
                <text x={3} y={yOf(s) - 2} className="grid-label">{s}x</text>
              </g>
            ))}
            <path d={path} className="curve" />
            {curve.points.map((p, i) => (
              <circle key={i} cx={p.x * W} cy={yOf(Math.max(0.1, Math.min(10, p.y)))} r={6} className="curve-pt"
                onPointerDown={(e) => dragPoint(e, i)} onDoubleClick={(e) => removePoint(e, i)} />
            ))}
          </svg>
          <p className="hint small">Drag points up to speed up, down to slow down. Double-click to add or remove a point. Clip length: {fmtTime(clipDuration(clip))}.</p>
        </>
      )}
    </div>
  );
}
