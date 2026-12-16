import React, { useEffect, useRef, useState } from 'react';
import { FILTER_PRESETS, TEXT_PRESETS, DEFAULT_ADJUST, fmtTime, visibleMedia } from '../lib/project.js';
import { EFFECTS, TRANSITIONS, STICKERS } from '../lib/catalog.js';

const TABS = [
  ['Media', '🎞️'], ['Audio', '🎵'], ['Text', '🔤'], ['Stickers', '😀'], ['Effects', '✨'],
  ['Transitions', '⧓'], ['Filters', '🎨'], ['Captions', '💬'],
];

/** Rough CSS look of a filter preset, only for the thumbnails. */
function cssLook(adj) {
  const a = { ...DEFAULT_ADJUST, ...adj };
  const parts = [`brightness(${1 + a.brightness * 0.7})`, `contrast(${a.contrast})`, `saturate(${a.saturation})`];
  if (a.temperature) parts.push(`sepia(${Math.max(0, a.temperature) * 0.5})`, `hue-rotate(${-a.temperature * 20}deg)`);
  if (a.blur) parts.push(`blur(${a.blur}px)`);
  return parts.join(' ');
}

function MediaTile({ m, actions }) {
  return (
    <div
      className="media-tile"
      draggable
      onDragStart={(e) => { e.dataTransfer.setData('application/x-clipforge-media', m.id); e.dataTransfer.effectAllowed = 'copy'; }}
      onDoubleClick={() => actions.addToTimeline(m)}
      title={`${m.name}\nDrag to the timeline, or use + (main track) / ⧉ (overlay)`}
    >
      <div className="thumb" style={{ backgroundImage: m.thumb ? `url(${m.thumb})` : m.wave ? `url(${m.wave})` : undefined }}>
        {m.type === 'audio' && !m.wave && <span className="glyph">♪</span>}
        <span className="badge">{m.type === 'image' ? 'IMG' : fmtTime(m.duration, false)}</span>
        <div className="tile-actions">
          <button onClick={() => actions.addToTimeline(m)} title={m.type === 'audio' ? 'Add to audio track' : 'Add to main track'}>＋</button>
          {m.type !== 'audio' && <button onClick={() => actions.addToTimeline(m, { track: 'overlay' })} title="Add as overlay (picture-in-picture)">⧉</button>}
        </div>
      </div>
      <div className="name">{m.name}</div>
    </div>
  );
}

function Recorder({ actions, time, playing }) {
  const [rec, setRec] = useState(null);
  const [level, setLevel] = useState(0);
  const raf = useRef();

  const start = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : '';
      const mr = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      const chunks = [];
      mr.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      const ctx = new AudioContext();
      const an = ctx.createAnalyser();
      ctx.createMediaStreamSource(stream).connect(an);
      const buf = new Uint8Array(an.fftSize);
      const tick = () => {
        an.getByteTimeDomainData(buf);
        let peak = 0;
        for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
        setLevel(peak / 128);
        raf.current = requestAnimationFrame(tick);
      };
      tick();
      const startAt = time;
      mr.onstop = async () => {
        cancelAnimationFrame(raf.current);
        stream.getTracks().forEach((t) => t.stop());
        ctx.close();
        const blob = new Blob(chunks, { type: mr.mimeType || 'audio/webm' });
        await actions.addRecording(await blob.arrayBuffer(), 'webm', startAt);
      };
      mr.start(250);
      setRec(mr);
      actions.setPlaying(true);
    } catch (e) {
      actions.notify(`Microphone unavailable: ${e.message}`);
    }
  };
  const stop = () => { rec.stop(); setRec(null); actions.setPlaying(false); };
  useEffect(() => () => cancelAnimationFrame(raf.current), []);

  return (
    <div className="recorder">
      {rec ? (
        <>
          <button className="rec on" onClick={stop}>■ Stop recording</button>
          <div className="meter"><div style={{ width: `${Math.min(100, level * 140)}%` }} /></div>
        </>
      ) : (
        <button className="rec" onClick={start} disabled={playing}>● Record voiceover</button>
      )}
      <p className="hint small">Recording starts at the playhead while the video plays, so you can narrate in sync.</p>
    </div>
  );
}

export default function LeftPanel({ project, busy, onImport, onFiles, selected, tab, setTab, actions, time, playing }) {
  const [over, setOver] = useState(false);
  const [trDur, setTrDur] = useState(0.8);
  const [cap, setCap] = useState({ model: 'onnx-community/whisper-base', language: 'auto', style: 'Caption' });
  const media = visibleMedia(project);
  const mainIndex = selected?.track === 'main' ? selected.index : -1;
  const junction = mainIndex >= 0 && mainIndex < project.tracks.main.length - 1 ? mainIndex : -1;
  const currentTr = junction >= 0 ? project.tracks.main[junction].transition : null;
  const selectedFx = selected && selected.track !== 'audio' ? (selected.clip.effects || []).map((e) => e.type) : [];

  const dropZone = {
    onDragOver: (e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true); } },
    onDragLeave: () => setOver(false),
    onDrop: (e) => { e.preventDefault(); setOver(false); onFiles(e.dataTransfer.files); },
  };

  const grouped = (list) => list.reduce((acc, x) => { (acc[x.cat] = acc[x.cat] || []).push(x); return acc; }, {});

  return (
    <aside className="panel left">
      <nav className="rail">
        {TABS.map(([t, icon]) => (
          <button key={t} className={t === tab ? 'active' : ''} onClick={() => setTab(t)} title={t}>
            <span className="ic">{icon}</span><span className="lb">{t}</span>
          </button>
        ))}
      </nav>
      <div className="panel-main">
        <div className="panel-title">{tab}</div>

        {tab === 'Media' && (
          <div className={`panel-body ${over ? 'drop-over' : ''}`} {...dropZone}>
            <button className="import-btn" onClick={onImport} disabled={busy}>{busy ? 'Importing…' : '＋ Import media'}</button>
            {media.length === 0 && <p className="hint">Drop videos, photos or audio here. Everything stays on your computer.</p>}
            <div className="media-grid">{media.filter((m) => m.type !== 'audio').map((m) => <MediaTile key={m.id} m={m} actions={actions} />)}</div>
          </div>
        )}

        {tab === 'Audio' && (
          <div className={`panel-body ${over ? 'drop-over' : ''}`} {...dropZone}>
            <Recorder actions={actions} time={time} playing={playing} />
            <button className="import-btn" onClick={onImport} disabled={busy}>＋ Import music or sound</button>
            <div className="media-grid">{media.filter((m) => m.type === 'audio').map((m) => <MediaTile key={m.id} m={m} actions={actions} />)}</div>
          </div>
        )}

        {tab === 'Text' && (
          <div className="panel-body">
            <p className="hint">Adds a text layer at the playhead. Animate it from the inspector.</p>
            <div className="preset-grid">
              <button className="text-preset" onClick={() => actions.addText()}><span style={{ fontWeight: 800 }}>Default</span></button>
              {Object.entries(TEXT_PRESETS).map(([name, s]) => (
                <button key={name} className="text-preset" onClick={() => actions.addText(name)}>
                  <span style={{
                    fontWeight: s.fontWeight, color: s.color, background: s.background || 'transparent', fontFamily: s.fontFamily,
                    WebkitTextStroke: s.strokeWidth ? `1px ${s.stroke}` : undefined,
                    textShadow: s.shadow ? `0 0 8px ${s.shadow}` : undefined, padding: '2px 6px', borderRadius: 4,
                  }}>{name}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {tab === 'Stickers' && (
          <div className="panel-body">
            <p className="hint">Click to drop a sticker at the playhead. Drag it in the preview to place it.</p>
            <div className="sticker-grid">
              {STICKERS.map((s) => <button key={s} className="sticker" onClick={() => actions.addSticker(s)}>{s}</button>)}
            </div>
          </div>
        )}

        {tab === 'Effects' && (
          <div className="panel-body">
            <p className="hint">{selected && selected.track !== 'audio' ? 'Click to add to the selected clip. Stack as many as you like.' : 'Select a clip, or the effect goes on the main clip under the playhead.'}</p>
            {Object.entries(grouped(EFFECTS)).map(([cat, list]) => (
              <div key={cat} className="cat">
                <h5>{cat}</h5>
                <div className="fx-grid">
                  {list.map((fx) => (
                    <button key={fx.id} className={`fx-tile ${selectedFx.includes(fx.id) ? 'active' : ''}`} onClick={() => actions.addEffect(fx.id)} data-fx={fx.id}>
                      <span className="fx-ic">{fx.icon}</span><span>{fx.name}</span>
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}

        {tab === 'Transitions' && (
          <div className="panel-body">
            {junction < 0 ? (
              <p className="hint">Select a clip on the main track (not the last one), or click a ⧓ marker between two clips. The transition plays from that clip into the next.</p>
            ) : (
              <p className="hint">Between clip {junction + 1} and {junction + 2}{currentTr ? `: ${TRANSITIONS.find((t) => t.id === currentTr.type)?.name}` : ''}</p>
            )}
            <div className="field slider">
              <div className="field-head"><span>Duration</span><span className="val">{trDur.toFixed(1)}s</span></div>
              <input type="range" min="0.2" max="3" step="0.1" value={trDur} onChange={(e) => {
                const v = Number(e.target.value);
                setTrDur(v);
                if (junction >= 0 && currentTr) actions.setTransition(junction, currentTr.type, v);
              }} />
            </div>
            <div className="row">
              <button className="ghost small" disabled={junction < 0 || !currentTr} onClick={() => actions.setTransition(junction, null)}>None</button>
              <button className="ghost small" disabled={!currentTr} onClick={() => actions.transitionAll(currentTr.type, trDur)}>Apply to all</button>
              <button className="ghost small" onClick={() => actions.transitionAll(null)}>Clear all</button>
            </div>
            {Object.entries(grouped(TRANSITIONS)).map(([cat, list]) => (
              <div key={cat} className="cat">
                <h5>{cat}</h5>
                <div className="fx-grid">
                  {list.map((tr) => (
                    <button key={tr.id} disabled={junction < 0} data-tr={tr.id}
                      className={`fx-tile tr ${currentTr?.type === tr.id ? 'active' : ''}`}
                      onClick={() => actions.setTransition(junction, tr.id, trDur)}>
                      <span className={`tr-ic tr-${tr.cat}`} /><span>{tr.name}</span>
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}

        {tab === 'Filters' && (
          <div className="panel-body">
            <p className="hint">Applies to the selected clip (or the main clip under the playhead). Fine-tune under Adjust.</p>
            <div className="filter-grid">
              {Object.entries(FILTER_PRESETS).map(([name, vals]) => {
                const target = selected && selected.track !== 'audio' && selected.track !== 'text' ? selected.clip : null;
                const m = target && project.media.find((x) => x.id === target.mediaId);
                const thumb = m?.thumb || media.find((x) => x.thumb)?.thumb;
                return (
                  <button key={name} className={`filter-tile ${target?.filter === name ? 'active' : ''}`} onClick={() => actions.applyFilter(name)}>
                    <div className="thumb" style={{ backgroundImage: thumb ? `url(${thumb})` : undefined, filter: cssLook(vals) }} />
                    <span>{name}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {tab === 'Captions' && (
          <div className="panel-body">
            <p className="hint">Transcribes the speech in your timeline with Whisper, running on this computer. The first run downloads the speech model once; after that it works offline.</p>
            <div className="field"><span>Model</span>
              <select value={cap.model} onChange={(e) => setCap({ ...cap, model: e.target.value })}>
                <option value="onnx-community/whisper-tiny">Tiny: fastest (~40 MB)</option>
                <option value="onnx-community/whisper-base">Base: balanced (~80 MB)</option>
                <option value="onnx-community/whisper-small">Small: most accurate (~250 MB)</option>
                <option value="onnx-community/whisper-base.en">Base English-only</option>
              </select>
            </div>
            <div className="field"><span>Language</span>
              <select value={cap.language} onChange={(e) => setCap({ ...cap, language: e.target.value })}>
                {[['auto', 'Detect automatically'], ['english', 'English'], ['spanish', 'Spanish'], ['french', 'French'], ['german', 'German'],
                  ['portuguese', 'Portuguese'], ['italian', 'Italian'], ['dutch', 'Dutch'], ['icelandic', 'Icelandic'], ['danish', 'Danish'],
                  ['swedish', 'Swedish'], ['norwegian', 'Norwegian'], ['polish', 'Polish'], ['russian', 'Russian'], ['turkish', 'Turkish'],
                  ['arabic', 'Arabic'], ['hindi', 'Hindi'], ['japanese', 'Japanese'], ['korean', 'Korean'], ['chinese', 'Chinese']]
                  .map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </div>
            <div className="field"><span>Style</span>
              <select value={cap.style} onChange={(e) => setCap({ ...cap, style: e.target.value })}>
                {Object.keys(TEXT_PRESETS).map((k) => <option key={k} value={k}>{k}</option>)}
              </select>
            </div>
            <button className="primary wide" onClick={() => actions.generateCaptions(cap)} disabled={!project.tracks.main.length}>Generate captions</button>
            <button className="ghost small wide" onClick={actions.removeCaptions} disabled={!project.tracks.text.some((c) => c.kind === 'caption')}>Remove all captions</button>
          </div>
        )}
      </div>
    </aside>
  );
}
