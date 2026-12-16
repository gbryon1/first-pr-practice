import React, { useState } from 'react';
import { FILTER_PRESETS, TEXT_PRESETS, DEFAULT_ADJUST, fmtTime, cssFilter } from '../lib/project.js';

const TABS = ['Media', 'Text', 'Filters'];

export default function LeftPanel({ project, busy, onImport, onFiles, onAdd, onAddText, selected, update }) {
  const [tab, setTab] = useState('Media');
  const [over, setOver] = useState(false);

  return (
    <aside className="panel left">
      <nav className="tabs">
        {TABS.map((t) => (
          <button key={t} className={t === tab ? 'active' : ''} onClick={() => setTab(t)}>{t}</button>
        ))}
      </nav>

      {tab === 'Media' && (
        <div
          className={`panel-body media-bin ${over ? 'drop-over' : ''}`}
          onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true); } }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); onFiles(e.dataTransfer.files); }}
        >
          <button className="import-btn" onClick={onImport} disabled={busy}>
            {busy ? 'Importing…' : '＋ Import media'}
          </button>
          {project.media.length === 0 && (
            <p className="hint">Drop videos, photos or audio here, or click Import. Everything stays on your computer.</p>
          )}
          <div className="media-grid">
            {project.media.map((m) => (
              <div
                key={m.id}
                className="media-tile"
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData('application/x-clipforge-media', m.id);
                  e.dataTransfer.effectAllowed = 'copy';
                }}
                onDoubleClick={() => onAdd(m)}
                title={`${m.name}\nDouble-click or drag to the timeline`}
              >
                <div className="thumb" style={{ backgroundImage: m.thumb ? `url(${m.thumb})` : m.wave ? `url(${m.wave})` : undefined }}>
                  {m.type === 'audio' && !m.wave && <span className="glyph">♪</span>}
                  <span className="badge">{m.type === 'image' ? 'IMG' : fmtTime(m.duration, false)}</span>
                  <button className="add" onClick={() => onAdd(m)} title="Add to timeline">＋</button>
                </div>
                <div className="name">{m.name}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'Text' && (
        <div className="panel-body">
          <p className="hint">Adds a text layer at the playhead.</p>
          <div className="preset-grid">
            <button className="text-preset" onClick={() => onAddText()}><span style={{ fontWeight: 800 }}>Default</span></button>
            {Object.entries(TEXT_PRESETS).map(([name, s]) => (
              <button key={name} className="text-preset" onClick={() => onAddText(name)}>
                <span style={{
                  fontWeight: s.fontWeight, color: s.color, background: s.background || 'transparent',
                  WebkitTextStroke: s.strokeWidth ? `1px ${s.stroke}` : undefined,
                  textShadow: s.shadow ? `0 0 8px ${s.shadow}` : undefined, padding: '2px 6px', borderRadius: 4,
                }}>{name}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {tab === 'Filters' && (
        <div className="panel-body">
          {selected?.track !== 'main' ? (
            <p className="hint">Select a video or photo clip on the main track to apply a filter.</p>
          ) : (
            <div className="filter-grid">
              {Object.entries(FILTER_PRESETS).map(([name, vals]) => {
                const media = project.media.find((m) => m.id === selected.clip.mediaId);
                const adj = { ...DEFAULT_ADJUST, ...vals };
                return (
                  <button
                    key={name}
                    className={`filter-tile ${selected.clip.filter === name ? 'active' : ''}`}
                    onClick={() => update((p) => {
                      const c = p.tracks.main[selected.index];
                      c.filter = name;
                      c.adjust = { ...DEFAULT_ADJUST, ...vals };
                    })}
                  >
                    <div className="thumb" style={{ backgroundImage: media?.thumb ? `url(${media.thumb})` : undefined, filter: cssFilter(adj) }} />
                    <span>{name}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </aside>
  );
}
