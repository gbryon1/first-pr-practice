import React, { useRef, useState } from 'react';
import { HSL_BANDS, IDENTITY, CURVE_CHANNELS, curveEval, parseCube } from '../lib/color.js';
import { uid } from '../lib/project.js';

const S = 220;
const CH_COLOR = { master: '#e6e8ee', r: '#ef4444', g: '#22c55e', b: '#3b82f6' };
const CH_NAME = { master: 'RGB', r: 'Red', g: 'Green', b: 'Blue' };

function CurveEditor({ points, color, onChange, begin, commit }) {
  const svg = useRef(null);
  const pts = points && points.length >= 2 ? points : IDENTITY;
  const at = (e) => {
    const r = svg.current.getBoundingClientRect();
    return { x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), y: Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / r.height)) };
  };
  const drag = (e, i) => {
    e.preventDefault();
    e.stopPropagation();
    begin();
    const move = (ev) => {
      const p = at(ev);
      const next = pts.map((q) => ({ ...q }));
      const lo = i === 0 ? 0 : next[i - 1].x + 0.01;
      const hi = i === next.length - 1 ? 1 : next[i + 1].x - 0.01;
      next[i] = { x: i === 0 || i === next.length - 1 ? next[i].x : Math.max(lo, Math.min(hi, p.x)), y: p.y };
      onChange(next, true);
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); commit(); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const add = (e) => { const p = at(e); onChange([...pts, p].sort((a, b) => a.x - b.x)); };
  const remove = (e, i) => { e.stopPropagation(); if (i > 0 && i < pts.length - 1) onChange(pts.filter((_, j) => j !== i)); };
  const d = Array.from({ length: 65 }, (_, k) => `${k ? 'L' : 'M'}${(k / 64) * S},${(1 - Math.max(0, Math.min(1, curveEval(pts, k / 64)))) * S}`).join('');
  return (
    <svg ref={svg} viewBox={`0 0 ${S} ${S}`} className="curve-box square" onDoubleClick={add}>
      {[0.25, 0.5, 0.75].map((g) => <g key={g}><line className="grid" x1={g * S} x2={g * S} y1={0} y2={S} /><line className="grid" y1={g * S} y2={g * S} x1={0} x2={S} /></g>)}
      <line className="grid one" x1={0} y1={S} x2={S} y2={0} />
      <path d={d} fill="none" stroke={color} strokeWidth={2} />
      {pts.map((p, i) => (
        <circle key={i} cx={p.x * S} cy={(1 - p.y) * S} r={6} className="curve-pt" style={{ stroke: color }}
          onPointerDown={(e) => drag(e, i)} onDoubleClick={(e) => remove(e, i)} />
      ))}
    </svg>
  );
}

export default function ColorPanel({ project, clip, set, once, sl, Section, Slider, actions }) {
  const [ch, setCh] = useState('master');
  const [band, setBand] = useState(0);
  const fileRef = useRef(null);
  const curves = clip.curves || {};
  const hsl = clip.hsl || [];
  const b = hsl[band] || [0, 0, 0];
  const rt = clip.retouch || {};
  const luts = project.luts || {};
  const setBandVal = (k) => (v) => set((c) => {
    const h = (c.hsl || Array.from({ length: 8 }, () => [0, 0, 0])).map((x) => (x ? [...x] : [0, 0, 0]));
    h[band][k] = v;
    c.hsl = h;
  });
  const pct = (v) => `${Math.round(v * 100)}`;

  const importLut = async (file) => {
    try {
      const { size, data } = parseCube(await file.text());
      const id = uid('lut');
      actions.update((p) => {
        p.luts = { ...(p.luts || {}), [id]: { name: file.name.replace(/\.cube$/i, ''), size, data } };
        const c = [...p.tracks.main, ...p.tracks.overlay].find((x) => x.id === clip.id);
        if (c) c.lut = { id, amount: 1 };
      });
    } catch (e) {
      actions.notify(`Couldn't load that LUT: ${e.message}`);
    }
  };

  return (
    <>
      <Section title="Curves" action={<button className="ghost small" onClick={() => once((c) => { delete c.curves; })}>Reset</button>}>
        <div className="seg wide">
          {CURVE_CHANNELS.map((k) => <button key={k} className={ch === k ? 'active' : ''} style={{ color: ch === k ? CH_COLOR[k] : undefined }} onClick={() => setCh(k)}>{CH_NAME[k]}</button>)}
        </div>
        <CurveEditor points={curves[ch]} color={CH_COLOR[ch]} begin={sl.begin} commit={sl.commit}
          onChange={(pts, live) => (live ? set : once)((c) => { c.curves = { ...(c.curves || {}), [ch]: pts }; })} />
        <p className="hint small">Drag the line to brighten or darken tones; double-click to add or remove a point.</p>
      </Section>

      <Section title="HSL" action={<button className="ghost small" onClick={() => once((c) => { delete c.hsl; })}>Reset</button>}>
        <div className="hsl-swatches">
          {HSL_BANDS.map(([name, col], i) => (
            <button key={name} title={name} className={band === i ? 'active' : ''} style={{ background: col }} onClick={() => setBand(i)} />
          ))}
        </div>
        <Slider label={`Hue (${HSL_BANDS[band][0]})`} value={b[0]} min={-1} max={1} onChange={setBandVal(0)} format={pct} {...sl} />
        <Slider label="Saturation" value={b[1]} min={-1} max={1} onChange={setBandVal(1)} format={pct} {...sl} />
        <Slider label="Lightness" value={b[2]} min={-1} max={1} onChange={setBandVal(2)} format={pct} {...sl} />
      </Section>

      <Section title="LUT" action={clip.lut && <button className="ghost small" onClick={() => once((c) => { delete c.lut; })}>Remove</button>}>
        <input ref={fileRef} type="file" accept=".cube" style={{ display: 'none' }} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) importLut(f); }} />
        {Object.keys(luts).length > 0 && (
          <select value={clip.lut?.id || ''} onChange={(e) => once((c) => { if (e.target.value) c.lut = { id: e.target.value, amount: c.lut?.amount ?? 1 }; else delete c.lut; })}>
            <option value="">No LUT</option>
            {Object.entries(luts).map(([id, l]) => <option key={id} value={id}>{l.name}</option>)}
          </select>
        )}
        {clip.lut && <Slider label="Intensity" value={clip.lut.amount ?? 1} min={0} max={1} onChange={(v) => set((c) => { c.lut = { ...c.lut, amount: v }; })} format={pct} {...sl} />}
        <button className="ghost wide" onClick={() => fileRef.current.click()}>⬆ Import a .cube LUT</button>
      </Section>

      <Section title="Retouch" action={<button className="ghost small" onClick={() => once((c) => { delete c.retouch; })}>Reset</button>}>
        <Slider label="Smooth skin" value={rt.smooth || 0} min={0} max={1} onChange={(v) => set((c) => { c.retouch = { ...(c.retouch || {}), smooth: v }; })} format={pct} {...sl} />
        <Slider label="Brighten skin" value={rt.brighten || 0} min={0} max={1} onChange={(v) => set((c) => { c.retouch = { ...(c.retouch || {}), brighten: v }; })} format={pct} {...sl} />
        <Slider label="Even skin tone" value={rt.even || 0} min={0} max={1} onChange={(v) => set((c) => { c.retouch = { ...(c.retouch || {}), even: v }; })} format={pct} {...sl} />
        <p className="hint small">Works on skin-coloured areas only, keeping edges and detail elsewhere sharp.</p>
      </Section>
    </>
  );
}
