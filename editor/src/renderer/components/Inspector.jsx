import React, { useState } from 'react';
import { DEFAULT_ADJUST, FONTS, FILTER_PRESETS, BLEND_MODES, clipDuration, fmtTime, clipStart, freeDuration, srcTimeAt } from '../lib/project.js';
import { transformAt, keyframeAt, ANIM_IN, ANIM_OUT, ANIM_LOOP, EASINGS, setEaseAt } from '../lib/animate.js';
import { EFFECTS, MASKS } from '../lib/catalog.js';
import HoverTile from './HoverTile.jsx';
import SpeedCurve from './SpeedCurve.jsx';
import ColorPanel from './ColorPanel.jsx';
import { presetCurve } from '../../../electron/speedcurve.js';
import { MASK_KEYS, maskAt } from '../lib/scene.js';
import { trackAt } from '../lib/track.js';
import { keyframeAt as kfAt } from '../lib/animate.js';
import { layoutMain } from '../lib/project.js';

function Slider({ label, value, min, max, step = 0.01, onChange, begin, commit, format = (v) => v, reset, kf }) {
  return (
    <div className="field slider">
      <div className="field-head">
        <span>{kf}{label}</span>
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

function Seg({ value, options, onChange, wide }) {
  return (
    <div className={`seg ${wide ? 'wide' : ''}`}>
      {options.map(([v, l]) => <button key={String(v)} className={value === v ? 'active' : ''} onClick={() => onChange(v)}>{l}</button>)}
    </div>
  );
}

const pct = (v) => `${Math.round(v * 100)}%`;
const sec = (v) => `${v.toFixed(1)}s`;
const SPEEDS = [0.25, 0.5, 1, 1.5, 2, 3];
const VOICES = [['chipmunk', 'Chipmunk'], ['high', 'High'], ['deep', 'Deep'], ['monster', 'Monster'], ['robot', 'Robot'],
  ['echo', 'Echo'], ['hall', 'Hall'], ['telephone', 'Telephone'], ['megaphone', 'Megaphone'], ['underwater', 'Underwater']];

function Tabs({ tabs, tab, setTab }) {
  return (
    <div className="itabs">
      {tabs.map((t) => <button key={t} className={t === tab ? 'active' : ''} onClick={() => setTab(t)}>{t}</button>)}
    </div>
  );
}

function TransformSection({ clip, lt, actions, isText }) {
  const tf = transformAt(clip, lt);
  const kf = (prop) => {
    const list = clip.keyframes?.[prop];
    const on = list && keyframeAt(list, lt) >= 0;
    return (
      <button
        className={`kfbtn ${on ? 'on' : list?.length ? 'some' : ''}`}
        title={on ? 'Remove keyframe here' : 'Add keyframe at the playhead'}
        onClick={() => actions.toggleKeyframe(clip.id, prop)}
      >◆</button>
    );
  };
  const set = (k) => (v) => actions.setProps(clip.id, { [k]: v }, { live: true });
  const sl = { begin: actions.begin, commit: actions.commit };
  return (
    <Section title="Transform" action={<button className="ghost small" onClick={() => actions.update((p) => {
      const c = [...p.tracks.main, ...p.tracks.overlay, ...p.tracks.text].find((x) => x.id === clip.id);
      c.keyframes = {};
      c.transform = { ...c.transform, x: 0.5, y: isText ? c.transform.y : 0.5, scale: 1, rotation: 0, opacity: 1 };
    })}>Reset</button>}>
      <Slider kf={kf('x')} label="Position X" value={tf.x} min={-0.5} max={1.5} onChange={set('x')} format={pct} {...sl} />
      <Slider kf={kf('y')} label="Position Y" value={tf.y} min={-0.5} max={1.5} onChange={set('y')} format={pct} {...sl} />
      <Slider kf={kf('scale')} label="Scale" value={tf.scale} min={0.05} max={4} onChange={set('scale')} format={pct} {...sl} />
      <Slider kf={kf('rotation')} label="Rotation" value={tf.rotation} min={-180} max={180} step={1} onChange={set('rotation')} format={(v) => `${Math.round(v)}°`} {...sl} />
      <Slider kf={kf('opacity')} label="Opacity" value={tf.opacity} min={0} max={1} onChange={set('opacity')} format={pct} {...sl} />
      {(() => {
        const here = Object.values(clip.keyframes || {}).map((l) => l[keyframeAt(l, lt)]).filter(Boolean);
        if (!here.length) return null;
        const cur = here[0].ease || 'ease';
        return (
          <div className="field">
            <span>Easing from this keyframe to the next</span>
            <div className="anim-grid">
              {Object.entries(EASINGS).map(([k, e]) => (
                <button key={k} className={`anim-chip ${cur === k ? 'active' : ''}`} onClick={() => actions.update((p) => {
                  const c = [...p.tracks.main, ...p.tracks.overlay, ...p.tracks.text].find((x) => x.id === clip.id);
                  if (c) setEaseAt(c.keyframes, lt, k);
                })}>{e.name}</button>
              ))}
            </div>
          </div>
        );
      })()}
      <p className="hint small">◆ adds a keyframe at the playhead. Once a property has keyframes, changing it at another time adds a new one, and the value animates between them.</p>
    </Section>
  );
}


/** "Follow a tracked object": lists clips that have a motion track. */
function FollowSection({ project, clip, actions }) {
  const sources = [...layoutMain(project).map((l) => l.clip), ...project.tracks.overlay]
    .filter((c) => c.track && c.id !== clip.id);
  const names = (c) => project.media.find((m) => m.id === c.mediaId)?.name || 'clip';
  const fl = clip.follow;
  return (
    <Section title="Follow a tracked object">
      {sources.length === 0 ? (
        <p className="hint small">Track an object first: select a video clip, open its Tracking tab, draw a box around the object and press Track.</p>
      ) : (
        <>
          <select value={fl?.clipId || ''} onChange={(e) => actions.setFollow(clip.id, e.target.value || null, fl?.scale ?? true)}>
            <option value="">Don't follow</option>
            {sources.map((c) => <option key={c.id} value={c.id}>Object tracked in {names(c)}</option>)}
          </select>
          {fl && (
            <label className="check"><input type="checkbox" checked={!!fl.scale}
              onChange={(e) => actions.setFollow(clip.id, fl.clipId, e.target.checked)} /> Grow and shrink with the object</label>
          )}
          <p className="hint small">It keeps its current position relative to the object. Drag it in the preview to change the offset.</p>
        </>
      )}
    </Section>
  );
}

/** Remove pauses, beats and auto-ducking. */
function SmartAudio({ clip, actions, music }) {
  const [level, setLevel] = useState(0.25);
  return (
    <Section title="Smart audio">
      <button className="ghost wide" onClick={() => actions.removePauses(clip.id)}>✂ Remove pauses (cut the silences)</button>
      {music && (
        <>
          <div className="row">
            <button className="ghost" onClick={() => actions.findBeats(clip.id)}>🥁 {clip.beats ? 'Detect again' : 'Detect beats'}</button>
            {clip.beats && <span className="dim small">{clip.bpm} BPM · {clip.beats.length} beats</span>}
          </div>
          {clip.beats && <button className="ghost wide" onClick={() => actions.snapToBeats(clip.id)}>🎯 Snap video cuts to the beat</button>}
          <div className="field slider">
            <div className="field-head"><span>Duck under speech to</span><span className="val">{Math.round(level * 100)}%</span></div>
            <input type="range" min="0" max="0.8" step="0.05" value={level} onChange={(e) => setLevel(Number(e.target.value))} />
          </div>
          <div className="row">
            <button className="ghost" onClick={() => actions.autoDuck(clip.id, level)}>🔉 {clip.volumeKeys ? 'Duck again' : 'Auto-duck'}</button>
            {clip.volumeKeys && <button className="ghost small" onClick={() => actions.update((p) => { const c = p.tracks.audio.find((x) => x.id === clip.id) || p.tracks.overlay.find((x) => x.id === clip.id); if (c) delete c.volumeKeys; })}>Remove ducking</button>}
          </div>
          <p className="hint small">Auto-duck lowers this music wherever someone speaks in your video clips, then brings it back up.</p>
        </>
      )}
    </Section>
  );
}

function AnimationTab({ clip, set, once, sl, isText, actions }) {
  const anim = clip.anim || {};
  const pick = (slot, catalog, defDur) => (
    <Section title={{ in: 'In', out: 'Out', loop: 'Loop' }[slot]}>
      <div className="anim-grid">
        {[['', 'None'], ...Object.entries(catalog).filter(([k]) => isText || k !== 'typewriter')].map(([k, v]) => (
          <HoverTile
            key={k || 'none'} className={`anim-chip ${(anim[slot]?.type || '') === k ? 'active' : ''}`}
            hover={{ kind: 'anim', slot, type: k || null }} actions={actions}
            onClick={() => once((c) => {
              c.anim = { ...(c.anim || {}), [slot]: k ? { type: k, duration: c.anim?.[slot]?.duration || defDur } : null };
            })}
          >{v}</HoverTile>
        ))}
      </div>
      {anim[slot] && (
        <Slider label={slot === 'loop' ? 'Cycle length' : 'Duration'} value={anim[slot].duration} min={0.1} max={slot === 'loop' ? 4 : 3} step={0.05}
          onChange={(v) => set((c) => { c.anim[slot].duration = v; })} format={sec} {...sl} />
      )}
    </Section>
  );
  return (
    <>
      <p className="hint small">Hover an animation to preview it on this clip, click to use it.</p>
      {pick('in', ANIM_IN, 0.5)}{pick('out', ANIM_OUT, 0.5)}{pick('loop', ANIM_LOOP, 1)}
    </>
  );
}

function EffectsTab({ clip, set, once, sl, actions }) {
  const list = clip.effects || [];
  return (
    <>
      {list.length === 0 && <p className="hint">No effects yet.</p>}
      {list.map((fx, i) => {
        const def = EFFECTS.find((e) => e.id === fx.type);
        return (
          <div className="fx-item" key={fx.id}>
            <div className="fx-head">
              <label><input type="checkbox" checked={fx.enabled !== false} onChange={(e) => once((c) => { c.effects[i].enabled = e.target.checked; })} /> {def?.icon} {def?.name || fx.type}</label>
              <span>
                <button className="ghost small" disabled={i === 0} onClick={() => once((c) => { [c.effects[i - 1], c.effects[i]] = [c.effects[i], c.effects[i - 1]]; })}>↑</button>
                <button className="ghost small" onClick={() => once((c) => { c.effects.splice(i, 1); })}>✕</button>
              </span>
            </div>
            <Slider label="Intensity" value={fx.amount ?? 0.6} min={0} max={1} onChange={(v) => set((c) => { c.effects[i].amount = v; })} format={pct} {...sl} />
            <Slider label="Speed" value={fx.speed ?? 1} min={0.1} max={4} step={0.05} onChange={(v) => set((c) => { c.effects[i].speed = v; })} format={(v) => `${v.toFixed(2)}x`} {...sl} />
          </div>
        );
      })}
      <button className="ghost wide" onClick={() => actions.setLeftTab('Effects')}>＋ Add effects</button>
    </>
  );
}

export default function Inspector({ project, selected, time, actions, editRegion }) {
  const [tabs, setTabs] = useState({});
  const [voice, setVoice] = useState('chipmunk');
  const [stab, setStab] = useState(0.5);
  const [bgModel, setBgModel] = useState('Xenova/modnet');
  const kind = selected ? (selected.track === 'text' ? 'text' : selected.track === 'audio' ? 'audio' : 'visual') : null;

  if (!selected) {
    return (
      <aside className="panel right">
        <div className="panel-title">Properties</div>
        <div className="panel-body">
          <p className="hint">Select a clip on the timeline or in the preview to edit it.</p>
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
  const { update, begin, commit } = actions;
  const set = (fn) => update((p) => { const c = p.tracks[track].find((x) => x.id === clip.id); if (c) fn(c); }, { live: true });
  const once = (fn) => update((p) => { const c = p.tracks[track].find((x) => x.id === clip.id); if (c) fn(c); });
  const sl = { begin, commit };
  const media = project.media.find((m) => m.id === clip.mediaId);
  const lt = Math.max(0, Math.min(freeDuration(track, clip), time - clipStart(project, clip.id)));
  const tabList = { visual: ['Video', 'Animation', 'Effects', 'Adjust', 'Color', 'Mask', 'Tracking', 'Cutout', 'Remove', 'Tools'], text: ['Text', 'Position', 'Animation', 'Effects'], audio: ['Audio', 'Tools'] }[kind];
  const tab = tabList.includes(tabs[kind]) ? tabs[kind] : tabList[0];
  const setTab = (t) => setTabs({ ...tabs, [kind]: t });

  // ------------------------------------------------------------------ text
  if (kind === 'text') {
    const st = clip.style;
    const setStyle = (k) => (v) => set((c) => { c.style[k] = v; });
    return (
      <aside className="panel right">
        <div className="panel-title">{clip.kind === 'sticker' ? 'Sticker' : clip.kind === 'caption' ? 'Caption' : 'Text'}</div>
        <Tabs tabs={tabList} tab={tab} setTab={setTab} />
        <div className="panel-body">
          {tab === 'Text' && (
            <>
              <Section title="Content">
                <textarea value={clip.text} rows={3} onFocus={begin} onBlur={commit} onChange={(e) => set((c) => { c.text = e.target.value; })} />
              </Section>
              <Section title="Style">
                <div className="field"><span>Font</span>
                  <select value={st.fontFamily} onChange={(e) => once((c) => { c.style.fontFamily = e.target.value; })}>
                    {FONTS.map((f) => <option key={f} value={f} style={{ fontFamily: f }}>{f.split(',')[0]}</option>)}
                  </select>
                </div>
                <Slider label="Size" value={st.fontSize} min={16} max={400} step={1} onChange={setStyle('fontSize')} {...sl} />
                <div className="row">
                  <div className="field"><span>Weight</span>
                    <select value={st.fontWeight} onChange={(e) => once((c) => { c.style.fontWeight = Number(e.target.value); })}>
                      <option value={400}>Regular</option><option value={600}>Semibold</option><option value={800}>Bold</option>
                    </select>
                  </div>
                  <div className="field"><span>Align</span>
                    <Seg value={st.align} options={[['left', '⇤'], ['center', '≡'], ['right', '⇥']]} onChange={(a) => once((c) => { c.style.align = a; })} />
                  </div>
                </div>
                <div className="row">
                  <label className="check"><input type="checkbox" checked={!!st.italic} onChange={(e) => once((c) => { c.style.italic = e.target.checked; })} /> Italic</label>
                </div>
                <Slider label="Letter spacing" value={st.letterSpacing || 0} min={-10} max={40} step={1} onChange={setStyle('letterSpacing')} {...sl} />
                <div className="row colors">
                  <label className="color"><span>Fill</span><input type="color" value={st.color} onChange={(e) => once((c) => { c.style.color = e.target.value; })} /></label>
                  <label className="color"><span>Outline</span><input type="color" value={st.stroke || '#000000'} onChange={(e) => once((c) => { c.style.stroke = e.target.value; if (!c.style.strokeWidth) c.style.strokeWidth = 4; })} /></label>
                  <label className="color"><span>Box</span><input type="color" value={/^#[0-9a-f]{6}$/i.test(st.background) ? st.background : '#000000'} onChange={(e) => once((c) => { c.style.background = e.target.value; })} /></label>
                  <label className="color"><span>Glow</span><input type="color" value={st.shadow || '#22d3ee'} onChange={(e) => once((c) => { c.style.shadow = e.target.value; })} /></label>
                </div>
                <Slider label="Outline width" value={st.strokeWidth} min={0} max={20} step={1} onChange={setStyle('strokeWidth')} {...sl} />
                <div className="row toggles">
                  <button className="ghost small" disabled={!st.background} onClick={() => once((c) => { c.style.background = ''; })}>No box</button>
                  <button className="ghost small" disabled={!st.shadow} onClick={() => once((c) => { c.style.shadow = ''; })}>No glow</button>
                  <button className="ghost small" disabled={!st.strokeWidth} onClick={() => once((c) => { c.style.strokeWidth = 0; })}>No outline</button>
                </div>
              </Section>
              <Section title="Timing">
                <Slider label="Duration" value={clip.duration} min={0.2} max={60} step={0.1} onChange={(v) => set((c) => { c.duration = v; })} format={sec} {...sl} />
              </Section>
            </>
          )}
          {tab === 'Position' && (
            <>
              <TransformSection clip={clip} lt={lt} actions={actions} isText />
              <FollowSection project={project} clip={clip} actions={actions} />
              <Section title="Blend">
                <select value={clip.blend || 'normal'} onChange={(e) => once((c) => { c.blend = e.target.value; })}>
                  {BLEND_MODES.map((b) => <option key={b} value={b}>{b}</option>)}
                </select>
              </Section>
            </>
          )}
          {tab === 'Animation' && <AnimationTab clip={clip} set={set} once={once} sl={sl} isText actions={actions} />}
          {tab === 'Effects' && <EffectsTab clip={clip} set={set} once={once} sl={sl} actions={actions} />}
        </div>
      </aside>
    );
  }

  // ------------------------------------------------------------------ audio
  const toolsAudio = (
    <>
      <Section title="Clean up">
        <button className="ghost wide" onClick={() => actions.runTool('denoise')}>🎧 Reduce noise</button>
      </Section>
      <Section title="Voice changer">
        <div className="row">
          <select value={voice} onChange={(e) => setVoice(e.target.value)}>{VOICES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
          <button className="ghost" onClick={() => actions.runTool(`voice:${voice}`)}>Apply</button>
        </div>
      </Section>
      <Section title="Other">
        <button className="ghost wide" onClick={() => actions.runTool('reverse')}>⏪ Reverse</button>
        {(clip.ops?.length > 0 || media?.derivedFrom) && <button className="ghost wide" onClick={actions.restoreOriginal}>↺ Restore original</button>}
      </Section>
    </>
  );

  if (kind === 'audio') {
    const dur = clipDuration(clip);
    return (
      <aside className="panel right">
        <div className="panel-title">Audio</div>
        <Tabs tabs={tabList} tab={tab} setTab={setTab} />
        <div className="panel-body">
          <div className="clip-info"><strong title={media?.path}>{media?.name}</strong><span className="dim">{fmtTime(dur)} on timeline</span></div>
          {tab === 'Audio' && (
            <>
              <Section title="Volume"><Slider label="Volume" value={clip.volume} min={0} max={2} onChange={(v) => set((c) => { c.volume = v; })} format={pct} {...sl} /></Section>
              <SmartAudio clip={clip} actions={actions} music />
              <Section title="Speed">
                <Seg wide value={clip.speed} options={SPEEDS.map((s) => [s, `${s}x`])} onChange={(s) => once((c) => { c.speed = s; })} />
              </Section>
              <Section title="Fades">
                <Slider label="Fade in" value={clip.fadeIn} min={0} max={Math.min(10, dur / 2)} step={0.05} onChange={(v) => set((c) => { c.fadeIn = v; })} format={sec} {...sl} />
                <Slider label="Fade out" value={clip.fadeOut} min={0} max={Math.min(10, dur / 2)} step={0.05} onChange={(v) => set((c) => { c.fadeOut = v; })} format={sec} {...sl} />
              </Section>
            </>
          )}
          {tab === 'Tools' && toolsAudio}
        </div>
      </aside>
    );
  }

  // ------------------------------------------------------------------ video / photo
  const dur = clipDuration(clip);
  const isImage = media?.type === 'image';
  const adj = { ...DEFAULT_ADJUST, ...(clip.adjust || {}) };
  const setAdj = (k) => (v) => set((c) => { c.adjust = { ...DEFAULT_ADJUST, ...c.adjust, [k]: v }; c.filter = 'Custom'; });
  const mask = clip.mask;
  const setMask = (k) => (v) => set((c) => { c.mask = { ...c.mask, [k]: v }; });
  const ch = clip.chroma;
  const setCh = (k) => (v) => set((c) => { c.chroma = { ...c.chroma, [k]: v }; });

  return (
    <aside className="panel right">
      <div className="panel-title">{track === 'overlay' ? 'Overlay' : isImage ? 'Photo' : 'Video'}</div>
      <Tabs tabs={tabList} tab={tab} setTab={setTab} />
      <div className="panel-body">
        <div className="clip-info">
          <strong title={media?.path}>{media?.name || 'Missing media'}</strong>
          <span className="dim">{fmtTime(dur)} on timeline{media && !isImage ? ` · source ${fmtTime(media.duration)}` : ''}</span>
        </div>

        {tab === 'Video' && (
          <>
            <TransformSection clip={clip} lt={lt} actions={actions} />
            {track === 'overlay' && <FollowSection project={project} clip={clip} actions={actions} />}
            <Section title="Frame">
              <div className="field"><span>Fit</span>
                <Seg value={clip.fit || 'contain'} options={[['contain', 'Fit'], ['cover', 'Fill']]} onChange={(v) => once((c) => { c.fit = v; })} />
              </div>
              {track === 'overlay' && (
                <div className="field"><span>Blend</span>
                  <select value={clip.blend || 'normal'} onChange={(e) => once((c) => { c.blend = e.target.value; })}>
                    {BLEND_MODES.map((b) => <option key={b} value={b}>{b}</option>)}
                  </select>
                </div>
              )}
            </Section>
            {isImage ? (
              <Section title="Duration">
                <Slider label="Show for" value={clip.out - clip.in} min={0.5} max={60} step={0.1} onChange={(v) => set((c) => { c.in = 0; c.out = v; })} format={sec} {...sl} />
              </Section>
            ) : (
              <Section title="Speed">
                <Seg wide value={clip.speedCurve ? 'curve' : 'normal'} options={[['normal', 'Normal'], ['curve', 'Curve']]}
                  onChange={(m) => once((c) => { if (m === 'curve') c.speedCurve = c.speedCurve || presetCurve('montage'); else delete c.speedCurve; })} />
                {clip.speedCurve ? (
                  <SpeedCurve clip={clip} set={set} once={once} begin={begin} commit={commit} />
                ) : (
                  <>
                    <Seg wide value={clip.speed} options={SPEEDS.map((s) => [s, `${s}x`])} onChange={(s) => once((c) => { c.speed = s; })} />
                    <Slider label="Custom" value={clip.speed} min={0.1} max={8} step={0.05} onChange={(v) => set((c) => { c.speed = v; })} format={(v) => `${v.toFixed(2)}x`} {...sl} />
                  </>
                )}
                {media?.type === 'video' && (
                  <button className="ghost wide" onClick={() => actions.runTool('smoothSlow')} title="Creates the frames in between, so slow motion looks smooth">🐢 Smooth slow motion (frame interpolation)</button>
                )}
              </Section>
            )}
            {media?.hasAudio && (
              <Section title="Audio" action={<button className="ghost small" onClick={() => once((c) => { c.volume = c.volume > 0 ? 0 : 1; })}>{clip.volume > 0 ? 'Mute' : 'Unmute'}</button>}>
                <Slider label="Volume" value={clip.volume} min={0} max={2} onChange={(v) => set((c) => { c.volume = v; })} format={pct} {...sl} />
              </Section>
            )}
            <Section title="Fades">
              <Slider label="Fade in" value={clip.fadeIn} min={0} max={Math.min(5, dur / 2)} step={0.05} onChange={(v) => set((c) => { c.fadeIn = v; })} format={sec} {...sl} />
              <Slider label="Fade out" value={clip.fadeOut} min={0} max={Math.min(5, dur / 2)} step={0.05} onChange={(v) => set((c) => { c.fadeOut = v; })} format={sec} {...sl} />
            </Section>
          </>
        )}

        {tab === 'Animation' && <AnimationTab clip={clip} set={set} once={once} sl={sl} actions={actions} />}
        {tab === 'Effects' && <EffectsTab clip={clip} set={set} once={once} sl={sl} actions={actions} />}

        {tab === 'Adjust' && (
          <>
            <Section title="Filter">
              <select value={FILTER_PRESETS[clip.filter] ? clip.filter : ''} onChange={(e) => actions.applyFilter(e.target.value)}>
                <option value="" disabled>Custom</option>
                {Object.keys(FILTER_PRESETS).map((f) => <option key={f} value={f}>{f}</option>)}
              </select>
            </Section>
            <Section title="Adjust" action={<button className="ghost small" onClick={() => once((c) => { c.adjust = { ...DEFAULT_ADJUST }; c.filter = 'None'; })}>Reset</button>}>
              <Slider label="Brightness" value={adj.brightness} min={-1} max={1} onChange={setAdj('brightness')} format={(v) => (v * 100).toFixed(0)} {...sl} />
              <Slider label="Contrast" value={adj.contrast} min={0} max={2} onChange={setAdj('contrast')} format={pct} {...sl} />
              <Slider label="Saturation" value={adj.saturation} min={0} max={3} onChange={setAdj('saturation')} format={pct} {...sl} />
              <Slider label="Temperature" value={adj.temperature} min={-1} max={1} onChange={setAdj('temperature')} format={(v) => (v * 100).toFixed(0)} {...sl} />
              <Slider label="Tint" value={adj.tint} min={-1} max={1} onChange={setAdj('tint')} format={(v) => (v * 100).toFixed(0)} {...sl} />
              <Slider label="Hue" value={adj.hue} min={-180} max={180} step={1} onChange={setAdj('hue')} format={(v) => `${v}°`} {...sl} />
              <Slider label="Highlights" value={adj.highlights} min={-1} max={1} onChange={setAdj('highlights')} format={(v) => (v * 100).toFixed(0)} {...sl} />
              <Slider label="Shadows" value={adj.shadows} min={-1} max={1} onChange={setAdj('shadows')} format={(v) => (v * 100).toFixed(0)} {...sl} />
              <Slider label="Sharpen" value={adj.sharpen} min={0} max={2} onChange={setAdj('sharpen')} format={pct} {...sl} />
              <Slider label="Blur" value={adj.blur} min={0} max={10} step={0.1} onChange={setAdj('blur')} format={(v) => v.toFixed(1)} {...sl} />
              <Slider label="Vignette" value={adj.vignette} min={0} max={1} onChange={setAdj('vignette')} format={pct} {...sl} />
            </Section>
          </>
        )}

        {tab === 'Color' && <ColorPanel project={project} clip={clip} set={set} once={once} sl={sl} Section={Section} Slider={Slider} actions={actions} />}

        {tab === 'Mask' && (() => {
          const eff = maskAt(clip, lt) || mask;
          const editingMask = editRegion && editRegion.clipId === clip.id && (editRegion.kind === 'mask' || editRegion.kind === 'pen');
          const mkf = (k) => {
            const list = clip.maskKeyframes?.[k];
            const on = list && kfAt(list, lt) >= 0;
            return <button className={`kfbtn ${on ? 'on' : list?.length ? 'some' : ''}`} title={on ? 'Remove keyframe here' : 'Add keyframe at the playhead'} onClick={() => actions.toggleMaskKeyframe(clip.id, k)}>◆</button>;
          };
          const setM = (k) => (v) => actions.setMaskProps(clip.id, { [k]: v }, { live: true });
          const base = (k) => (clip.maskKeyframes?.[k]?.length ? (maskAt({ ...clip, mask: { ...clip.mask, follow: false } }, lt)[k]) : mask[k]);
          return (
            <>
              <Section title="Shape">
                <div className="mask-grid">
                  {MASKS.map((m) => (
                    <button key={m} className={mask.type === m ? 'active' : ''} onClick={() => {
                      once((c) => { c.mask = { ...c.mask, type: m, points: m === 'pen' ? (c.mask.points || []) : c.mask.points }; });
                      if (m === 'none') actions.setEditRegion(null);
                      else actions.setEditRegion({ clipId: clip.id, kind: m === 'pen' ? 'pen' : 'mask' });
                    }}>{m === 'pen' ? '✎ pen' : m}</button>
                  ))}
                </div>
                {mask.type !== 'none' && (
                  <button className={`ghost wide ${editingMask ? 'on' : ''}`}
                    onClick={() => actions.setEditRegion(editingMask ? null : { clipId: clip.id, kind: mask.type === 'pen' ? 'pen' : 'mask' })}>
                    {editingMask ? '✓ Done editing in the preview' : '✥ Edit in the preview'}
                  </button>
                )}
                {mask.type === 'pen' && (
                  <>
                    <p className="hint small">With editing on, click in the preview to add points (up to 24) around what you want to keep. Drag a point to move it; double-click it to delete it.</p>
                    <div className="row">
                      <span className="dim">{(mask.points || []).length} points</span>
                      <div className="spacer" />
                      <button className="ghost small" disabled={!(mask.points || []).length} onClick={() => once((c) => { c.mask = { ...c.mask, points: [] }; })}>Clear</button>
                    </div>
                  </>
                )}
              </Section>
              {mask.type !== 'none' && (
                <Section title="Adjust">
                  {mask.type !== 'pen' && (
                    <>
                      <Slider kf={mkf('x')} label="Center X" value={base('x')} min={0} max={1} onChange={setM('x')} format={pct} {...sl} />
                      <Slider kf={mkf('y')} label="Center Y" value={base('y')} min={0} max={1} onChange={setM('y')} format={pct} {...sl} />
                      {mask.type !== 'linear' && <Slider kf={mkf('w')} label="Width" value={base('w')} min={0.02} max={2} onChange={setM('w')} format={pct} {...sl} />}
                      {mask.type !== 'linear' && <Slider kf={mkf('h')} label="Height" value={base('h')} min={0.02} max={2} onChange={setM('h')} format={pct} {...sl} />}
                      <Slider kf={mkf('rotation')} label="Rotation" value={base('rotation')} min={-180} max={180} step={1} onChange={setM('rotation')} format={(v) => `${Math.round(v)}°`} {...sl} />
                    </>
                  )}
                  <Slider kf={mkf('feather')} label="Feather" value={base('feather')} min={0.001} max={0.6} onChange={setM('feather')} format={pct} {...sl} />
                  <label className="check"><input type="checkbox" checked={mask.invert} onChange={(e) => once((c) => { c.mask = { ...c.mask, invert: e.target.checked }; })} /> Invert (keep the outside)</label>
                  {mask.type !== 'pen' && <p className="hint small">◆ animates the mask: set it at one time, move the playhead, change it again.</p>}
                </Section>
              )}
              {mask.type !== 'none' && (
                <Section title="Motion tracking">
                  {clip.track ? (
                    <label className="check"><input type="checkbox" checked={!!mask.follow} onChange={(e) => actions.followOwn(clip.id, 'mask', e.target.checked)} /> Mask follows the tracked object</label>
                  ) : <p className="hint small">Track an object in the Tracking tab and the mask can follow it.</p>}
                  {eff && mask.follow && <p className="hint small">It keeps its position relative to the object; drag it in the preview to adjust.</p>}
                </Section>
              )}
            </>
          );
        })()}

        {tab === 'Tracking' && (() => {
          const isVideo = media?.type === 'video';
          const tr = clip.track;
          const placing = editRegion && editRegion.clipId === clip.id && editRegion.kind === 'track';
          const now = tr ? trackAt(tr, srcTimeAt(clip, lt)) : null;
          const followers = [...project.tracks.overlay, ...project.tracks.text].filter((c) => c.follow?.clipId === clip.id).length;
          if (!isVideo) return <p className="hint">Motion tracking works on video clips.</p>;
          return (
            <>
              <Section title="Motion tracking">
                {!tr && !placing && (
                  <p className="hint small">Follow a moving object (a face, a car, a ball) through this clip, then make text, stickers, blur or a mask stick to it.</p>
                )}
                {placing ? (
                  <>
                    <ol className="steps">
                      <li>Move the playhead to a frame where the object is clearly visible.</li>
                      <li>Drag the blue box over the object and resize it to fit snugly.</li>
                      <li>Press <b>Track</b>. It follows the object forwards and backwards through the clip.</li>
                    </ol>
                    <div className="row">
                      <button className="primary" onClick={() => actions.runTracking(clip.id)}>Track</button>
                      <button className="ghost" onClick={() => actions.setEditRegion(null)}>Cancel</button>
                    </div>
                  </>
                ) : (
                  <button className={tr ? 'ghost wide' : 'primary wide'} onClick={() => actions.placeTrackBox(clip.id)}>{tr ? '↻ Track again' : '⌖ Track an object'}</button>
                )}
                {tr && !placing && (
                  <>
                    <p className="dim small">
                      Tracked {(tr.points.at(-1).t - tr.points[0].t).toFixed(1)}s · {tr.points.length} frames
                      {tr.lostFrames ? ` · hidden in ${tr.lostFrames}` : ''}{now ? ` · confidence here ${Math.round((now.c || 0) * 100)}%` : ''}
                    </p>
                    <div className="row">
                      <button className={`ghost small ${editRegion?.kind === 'trackview' && editRegion.clipId === clip.id ? 'on' : ''}`}
                        onClick={() => actions.setEditRegion(editRegion?.kind === 'trackview' ? null : { clipId: clip.id, kind: 'trackview' })}>Show path</button>
                      <div className="spacer" />
                      <button className="ghost small" onClick={() => actions.deleteTrack(clip.id)}>Delete track</button>
                    </div>
                  </>
                )}
              </Section>
              {tr && (
                <Section title="Stick to the object">
                  <div className="track-actions">
                    <button className="ghost" onClick={() => actions.coverObject(clip.id, 'blur')}>🌫 Blur it</button>
                    <button className="ghost" onClick={() => actions.coverObject(clip.id, 'pixelate')}>▦ Pixelate it</button>
                    <button className="ghost" onClick={() => actions.addFollower(clip.id, 'sticker')}>😎 Cover with a sticker</button>
                    <button className="ghost" onClick={() => actions.addFollower(clip.id, 'text')}>T Add a label above it</button>
                  </div>
                  {(clip.removals || []).length > 0 && (
                    <div className="follow-list">
                      {clip.removals.map((r, i) => (
                        <label key={r.id} className="check"><input type="checkbox" checked={!!r.follow} onChange={(e) => actions.followOwn(clip.id, i, e.target.checked)} /> Remove area {i + 1} ({r.mode}) follows</label>
                      ))}
                    </div>
                  )}
                  {mask.type !== 'none' && (
                    <label className="check"><input type="checkbox" checked={!!mask.follow} onChange={(e) => actions.followOwn(clip.id, 'mask', e.target.checked)} /> Mask follows</label>
                  )}
                  <p className="hint small">{followers ? `${followers} text / sticker / overlay layer${followers > 1 ? 's' : ''} follow this object. ` : ''}Any text, sticker or overlay can follow it too: select it and pick this clip under “Follow a tracked object”.</p>
                </Section>
              )}
            </>
          );
        })()}

        {tab === 'Remove' && (
          <Section title="Logo & object remover">
            <p className="hint small">Hide a fixed logo, timestamp, burned-in text or small object in footage you own or have rights to. Add an area, drag it over the spot in the preview, and pick how to hide it.</p>
            {(clip.removals || []).map((r, i) => {
              const editing = editRegion && editRegion.clipId === clip.id && (editRegion.kind || 'removal') === 'removal' && editRegion.index === i;
              const setR = (k) => (v) => actions.setRegion(clip.id, i, { [k]: v }, { live: true });
              return (
                <div className={`fx-item ${editing ? 'editing' : ''}`} key={r.id}>
                  <div className="fx-head">
                    <label><input type="checkbox" checked={r.enabled !== false} onChange={(e) => once((c) => { c.removals[i].enabled = e.target.checked; })} /> Area {i + 1}</label>
                    <span>
                      <button className={`ghost small ${editing ? 'on' : ''}`} onClick={() => actions.setEditRegion(editing ? null : { clipId: clip.id, kind: 'removal', index: i })}>{editing ? 'Done' : 'Move'}</button>
                      <button className="ghost small" onClick={() => { actions.setEditRegion(null); once((c) => { c.removals.splice(i, 1); }); }}>✕</button>
                    </span>
                  </div>
                  <Seg wide value={r.mode} options={[['fill', 'Fill'], ['blur', 'Blur'], ['pixelate', 'Pixelate']]} onChange={(m) => actions.setRegion(clip.id, i, { mode: m })} />
                  <Slider label="X" value={r.x} min={0} max={1} onChange={setR('x')} format={pct} {...sl} />
                  <Slider label="Y" value={r.y} min={0} max={1} onChange={setR('y')} format={pct} {...sl} />
                  <Slider label="Width" value={r.w} min={0.01} max={1} onChange={setR('w')} format={pct} {...sl} />
                  <Slider label="Height" value={r.h} min={0.01} max={1} onChange={setR('h')} format={pct} {...sl} />
                  <Slider label="Edge softness" value={r.feather ?? 0.06} min={0} max={0.5} onChange={setR('feather')} format={pct} {...sl} />
                  {clip.track && <label className="check"><input type="checkbox" checked={!!r.follow} onChange={(e) => actions.followOwn(clip.id, i, e.target.checked)} /> Follow the tracked object</label>}
                </div>
              );
            })}
            <button className="ghost wide" disabled={(clip.removals || []).length >= 4} onClick={() => actions.addRegion(clip.id)}>＋ Add area</button>
            <p className="hint small">Fill works best on small marks over simple backgrounds; use Blur or Pixelate over busy detail. Up to 4 areas per clip.</p>
          </Section>
        )}

        {tab === 'Cutout' && (
          <>
            <Section title="Remove background (AI)">
              <p className="hint small">Finds the subject in every frame and cuts it out, on your computer. The first run downloads the model once.</p>
              <select value={bgModel} onChange={(e) => setBgModel(e.target.value)}>
                <option value="Xenova/modnet">People (fast)</option>
                <option value="briaai/RMBG-1.4">Any subject (more accurate)</option>
              </select>
              <button className="ghost wide" onClick={() => actions.runTool('removeBg', { model: bgModel })}>✂ Remove background</button>
              {clip.matteMediaId && <button className="ghost wide" onClick={() => once((c) => { c.matteMediaId = null; })}>Undo cutout</button>}
            </Section>
            <Section title="Chroma key (green screen)" action={<label className="check"><input type="checkbox" checked={ch.enabled} onChange={(e) => once((c) => { c.chroma = { ...c.chroma, enabled: e.target.checked }; })} /> On</label>}>
              <div className="row colors"><label className="color"><span>Key colour</span><input type="color" value={ch.color} onChange={(e) => once((c) => { c.chroma = { ...c.chroma, color: e.target.value, enabled: true }; })} /></label></div>
              <Slider label="Strength" value={ch.similarity} min={0} max={1} onChange={setCh('similarity')} format={pct} {...sl} />
              <Slider label="Edge softness" value={ch.smoothness} min={0.001} max={0.5} onChange={setCh('smoothness')} format={pct} {...sl} />
              <Slider label="Spill removal" value={ch.spill} min={0} max={1} onChange={setCh('spill')} format={pct} {...sl} />
            </Section>
          </>
        )}

        {tab === 'Tools' && (
          <>
            {media?.hasAudio && <SmartAudio clip={clip} actions={actions} />}
            <Section title="Auto reframe">
              <p className="hint small">Turns the whole video into a vertical or square one and keeps each clip's subject in the frame, panning as it moves. Clips with a motion track follow the tracked object.</p>
              <div className="anim-grid">
                {[['9:16', 'Vertical 9:16'], ['1:1', 'Square 1:1'], ['4:5', 'Portrait 4:5']].map(([k, l]) => (
                  <button key={k} className="anim-chip" onClick={() => actions.autoReframe(k)}>{l}</button>
                ))}
              </div>
            </Section>
            <Section title="Edit">
              <button className="ghost wide" onClick={() => actions.runTool('freeze')} disabled={isImage}>❄ Freeze frame at playhead</button>
              <button className="ghost wide" onClick={() => actions.runTool('reverse')} disabled={isImage}>⏪ Reverse</button>
              <button className="ghost wide" onClick={() => actions.runTool('extractAudio')} disabled={!media?.hasAudio}>🎵 Extract audio</button>
            </Section>
            {!isImage && (
              <Section title="Stabilize">
                <Slider label="Strength" value={stab} min={0} max={1} onChange={setStab} format={pct} />
                <button className="ghost wide" onClick={() => actions.runTool('stabilize', { strength: stab })}>🎯 Stabilize</button>
              </Section>
            )}
            {media?.hasAudio && toolsAudio}
            {(clip.ops?.length > 0 || clip.matteMediaId) && !media?.hasAudio && <button className="ghost wide" onClick={actions.restoreOriginal}>↺ Restore original</button>}
          </>
        )}
      </div>
    </aside>
  );
}
