import React from 'react';
import { DEFAULT_ADJUST, FONTS, clipDuration, fmtTime } from '../lib/project.js';

/** Slider that records a single undo step per drag. */
function Slider({ label, value, min, max, step = 0.01, onChange, begin, commit, format = (v) => v, reset }) {
  return (
    <div className="field slider">
      <div className="field-head">
        <span>{label}</span>
        <span className="val" onDoubleClick={reset} title={reset ? 'Double-click to reset' : undefined}>{format(value)}</span>
      </div>
      <input
        type="range" min={min} max={max} step={step} value={value}
        onPointerDown={begin} onPointerUp={commit} onKeyDown={begin} onKeyUp={commit}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </div>
  );
}

function Section({ title, children, action }) {
  return (
    <div className="section">
      <div className="section-head"><h4>{title}</h4>{action}</div>
      {children}
    </div>
  );
}

const pct = (v) => `${Math.round(v * 100)}%`;
const sec = (v) => `${v.toFixed(1)}s`;
const SPEEDS = [0.25, 0.5, 1, 1.5, 2, 3];

export default function Inspector({ project, selected, update, begin, commit }) {
  if (!selected) {
    return (
      <aside className="panel right">
        <div className="panel-title">Properties</div>
        <div className="panel-body">
          <p className="hint">Select a clip on the timeline to edit it.</p>
          <div className="shortcuts">
            <h4>Shortcuts</h4>
            <dl>
              <dt>Space</dt><dd>Play / pause</dd>
              <dt>S</dt><dd>Split at playhead</dd>
              <dt>Del</dt><dd>Delete clip</dd>
              <dt>Ctrl+D</dt><dd>Duplicate</dd>
              <dt>Ctrl+Z</dt><dd>Undo</dd>
              <dt>← →</dt><dd>Step a frame (Shift: 1s)</dd>
              <dt>Ctrl+wheel</dt><dd>Zoom timeline</dd>
            </dl>
          </div>
        </div>
      </aside>
    );
  }

  const { track, clip } = selected;
  // Live edit of the selected clip; begin/commit wrap it into one undo step.
  const set = (fn) => update((p) => {
    const c = p.tracks[track].find((x) => x.id === clip.id);
    if (c) fn(c);
  }, { live: true });
  const once = (fn) => update((p) => {
    const c = p.tracks[track].find((x) => x.id === clip.id);
    if (c) fn(c);
  });
  const sl = { begin, commit };
  const media = project.media.find((m) => m.id === clip.mediaId);

  if (track === 'text') {
    const st = clip.style;
    const setStyle = (k) => (v) => set((c) => { c.style[k] = v; });
    return (
      <aside className="panel right">
        <div className="panel-title">Text</div>
        <div className="panel-body">
          <Section title="Content">
            <textarea
              value={clip.text} rows={3}
              onFocus={begin} onBlur={commit}
              onChange={(e) => set((c) => { c.text = e.target.value; })}
            />
          </Section>
          <Section title="Style">
            <div className="field">
              <span>Font</span>
              <select value={st.fontFamily} onChange={(e) => once((c) => { c.style.fontFamily = e.target.value; })}>
                {FONTS.map((f) => <option key={f} value={f} style={{ fontFamily: f }}>{f.split(',')[0]}</option>)}
              </select>
            </div>
            <Slider label="Size" value={st.fontSize} min={16} max={300} step={1} onChange={setStyle('fontSize')} {...sl} />
            <div className="row">
              <div className="field"><span>Weight</span>
                <select value={st.fontWeight} onChange={(e) => once((c) => { c.style.fontWeight = Number(e.target.value); })}>
                  <option value={400}>Regular</option><option value={600}>Semibold</option><option value={800}>Bold</option>
                </select>
              </div>
              <div className="field"><span>Align</span>
                <div className="seg">
                  {['left', 'center', 'right'].map((a) => (
                    <button key={a} className={st.align === a ? 'active' : ''} onClick={() => once((c) => { c.style.align = a; })}>
                      {a === 'left' ? '⇤' : a === 'center' ? '≡' : '⇥'}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            <div className="row colors">
              <label className="color"><span>Fill</span>
                <input type="color" value={st.color} onChange={(e) => once((c) => { c.style.color = e.target.value; })} />
              </label>
              <label className="color"><span>Outline</span>
                <input type="color" value={st.stroke || '#000000'} onChange={(e) => once((c) => { c.style.stroke = e.target.value; if (!c.style.strokeWidth) c.style.strokeWidth = 4; })} />
              </label>
              <label className="color"><span>Box</span>
                <input type="color" value={toHex(st.background) || '#000000'} onChange={(e) => once((c) => { c.style.background = e.target.value; })} />
              </label>
              <label className="color"><span>Glow</span>
                <input type="color" value={st.shadow || '#22d3ee'} onChange={(e) => once((c) => { c.style.shadow = e.target.value; })} />
              </label>
            </div>
            <Slider label="Outline width" value={st.strokeWidth} min={0} max={20} step={1} onChange={setStyle('strokeWidth')} {...sl} />
            <div className="row toggles">
              <button className="ghost small" disabled={!st.background} onClick={() => once((c) => { c.style.background = ''; })}>No box</button>
              <button className="ghost small" disabled={!st.shadow} onClick={() => once((c) => { c.style.shadow = ''; })}>No glow</button>
            </div>
          </Section>
          <Section title="Position" action={<button className="ghost small" onClick={() => once((c) => { c.style.x = 0.5; c.style.y = 0.5; })}>Center</button>}>
            <Slider label="Horizontal" value={st.x} min={0} max={1} onChange={setStyle('x')} format={pct} {...sl} />
            <Slider label="Vertical" value={st.y} min={0} max={1} onChange={setStyle('y')} format={pct} {...sl} />
            <p className="hint small">Tip: drag the text directly in the preview.</p>
          </Section>
          <Section title="Timing">
            <Slider label="Duration" value={clip.duration} min={0.2} max={30} step={0.1} onChange={(v) => set((c) => { c.duration = v; })} format={sec} {...sl} />
            <Slider label="Fade in" value={clip.fadeIn} min={0} max={2} step={0.05} onChange={(v) => set((c) => { c.fadeIn = v; })} format={sec} {...sl} />
            <Slider label="Fade out" value={clip.fadeOut} min={0} max={2} step={0.05} onChange={(v) => set((c) => { c.fadeOut = v; })} format={sec} {...sl} />
          </Section>
        </div>
      </aside>
    );
  }

  const dur = clipDuration(clip);
  const isImage = media?.type === 'image';
  const adj = { ...DEFAULT_ADJUST, ...(clip.adjust || {}) };
  const setAdj = (k) => (v) => set((c) => { c.adjust = { ...DEFAULT_ADJUST, ...c.adjust, [k]: v }; c.filter = 'Custom'; });

  return (
    <aside className="panel right">
      <div className="panel-title">{track === 'audio' ? 'Audio' : isImage ? 'Photo' : 'Video'}</div>
      <div className="panel-body">
        <div className="clip-info">
          <strong title={media?.path}>{media?.name || 'Missing media'}</strong>
          <span className="dim">{fmtTime(dur)} on timeline{media && !isImage ? ` · source ${fmtTime(media.duration)}` : ''}</span>
        </div>

        {isImage ? (
          <Section title="Duration">
            <Slider label="Show for" value={clip.out - clip.in} min={0.5} max={30} step={0.1} onChange={(v) => set((c) => { c.in = 0; c.out = v; })} format={sec} {...sl} />
          </Section>
        ) : (
          <Section title="Speed">
            <div className="seg wide">
              {SPEEDS.map((s) => (
                <button key={s} className={clip.speed === s ? 'active' : ''} onClick={() => once((c) => { c.speed = s; })}>{s}x</button>
              ))}
            </div>
            <Slider label="Custom" value={clip.speed} min={0.1} max={8} step={0.05} onChange={(v) => set((c) => { c.speed = v; })} format={(v) => `${v.toFixed(2)}x`} {...sl} />
          </Section>
        )}

        {(track === 'audio' || media?.hasAudio) && (
          <Section title="Audio" action={track === 'main' && (
            <button className="ghost small" onClick={() => once((c) => { c.volume = c.volume > 0 ? 0 : 1; })}>{clip.volume > 0 ? 'Mute' : 'Unmute'}</button>
          )}>
            <Slider label="Volume" value={clip.volume} min={0} max={2} onChange={(v) => set((c) => { c.volume = v; })} format={pct} {...sl} />
          </Section>
        )}

        <Section title="Fades">
          <Slider label="Fade in" value={clip.fadeIn} min={0} max={Math.min(5, dur / 2)} step={0.05} onChange={(v) => set((c) => { c.fadeIn = v; })} format={sec} {...sl} />
          <Slider label="Fade out" value={clip.fadeOut} min={0} max={Math.min(5, dur / 2)} step={0.05} onChange={(v) => set((c) => { c.fadeOut = v; })} format={sec} {...sl} />
        </Section>

        {track === 'main' && (
          <Section title="Adjust" action={<button className="ghost small" onClick={() => once((c) => { c.adjust = { ...DEFAULT_ADJUST }; c.filter = 'None'; })}>Reset</button>}>
            <Slider label="Brightness" value={adj.brightness} min={-1} max={1} onChange={setAdj('brightness')} format={(v) => (v * 100).toFixed(0)} {...sl} />
            <Slider label="Contrast" value={adj.contrast} min={0} max={2} onChange={setAdj('contrast')} format={pct} {...sl} />
            <Slider label="Saturation" value={adj.saturation} min={0} max={3} onChange={setAdj('saturation')} format={pct} {...sl} />
            <Slider label="Hue" value={adj.hue} min={-180} max={180} step={1} onChange={setAdj('hue')} format={(v) => `${v}°`} {...sl} />
            <Slider label="Blur" value={adj.blur} min={0} max={10} step={0.1} onChange={setAdj('blur')} format={(v) => v.toFixed(1)} {...sl} />
            <Slider label="Vignette" value={adj.vignette} min={0} max={1} onChange={setAdj('vignette')} format={pct} {...sl} />
          </Section>
        )}
      </div>
    </aside>
  );
}

function toHex(c) {
  return /^#[0-9a-f]{6}$/i.test(c || '') ? c : '';
}
