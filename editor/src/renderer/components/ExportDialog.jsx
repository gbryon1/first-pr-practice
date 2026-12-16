import React, { useEffect, useState } from 'react';
import { renderTextOverlays } from '../lib/draw.js';
import { mainDuration, fmtTime } from '../lib/project.js';

const RESOLUTIONS = { '720p': 720, '1080p': 1080, '1440p': 1440, '4K': 2160 };
const QUALITY = { High: 18, Recommended: 21, 'Smaller file': 26 };
const even = (n) => Math.round(n / 2) * 2;

export default function ExportDialog({ project, onClose }) {
  const [res, setRes] = useState('1080p');
  const [fps, setFps] = useState(project.settings.fps || 30);
  const [quality, setQuality] = useState('Recommended');
  const [state, setState] = useState({ phase: 'setup', progress: 0 });

  useEffect(() => window.api.onExportProgress((p) => setState((s) => ({ ...s, progress: p }))), []);

  const { width: W, height: H } = project.settings;
  const k = RESOLUTIONS[res] / Math.min(W, H);
  const ow = even(W * k);
  const oh = even(H * k);

  const start = async () => {
    setState({ phase: 'running', progress: 0 });
    const overlays = await renderTextOverlays(project, ow, oh);
    const payload = {
      project: {
        settings: { ...project.settings, width: ow, height: oh, fps },
        media: project.media.map(({ thumb, strip, wave, ...m }) => m),
        tracks: project.tracks,
      },
      overlays,
      crf: QUALITY[quality],
      preset: 'medium',
      suggestedName: `${(project.name || 'export').replace(/[\\/:*?"<>|]+/g, '_')}.mp4`,
    };
    const r = await window.api.exportVideo(payload);
    if (r.canceled || r.error === 'Export cancelled') setState({ phase: 'setup', progress: 0 });
    else if (r.error) setState({ phase: 'error', error: r.error, progress: 0 });
    else setState({ phase: 'done', progress: 1, outPath: r.outPath });
  };

  return (
    <div className="modal-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget && state.phase !== 'running') onClose(); }}>
      <div className="modal">
        <h3>Export video</h3>
        {state.phase === 'setup' && (
          <>
            <div className="field"><span>Resolution</span>
              <div className="seg wide">
                {Object.keys(RESOLUTIONS).map((r) => <button key={r} className={res === r ? 'active' : ''} onClick={() => setRes(r)}>{r}</button>)}
              </div>
            </div>
            <div className="field"><span>Frame rate</span>
              <div className="seg wide">
                {[24, 25, 30, 50, 60].map((f) => <button key={f} className={fps === f ? 'active' : ''} onClick={() => setFps(f)}>{f}</button>)}
              </div>
            </div>
            <div className="field"><span>Quality</span>
              <div className="seg wide">
                {Object.keys(QUALITY).map((q) => <button key={q} className={quality === q ? 'active' : ''} onClick={() => setQuality(q)}>{q}</button>)}
              </div>
            </div>
            <p className="dim">{ow}×{oh} · {fps} fps · H.264 MP4 · {fmtTime(mainDuration(project))}</p>
            <div className="modal-actions">
              <button className="ghost" onClick={onClose}>Cancel</button>
              <button className="primary" onClick={start}>Export</button>
            </div>
          </>
        )}
        {state.phase === 'running' && (
          <>
            <div className="progress"><div style={{ width: `${Math.round(state.progress * 100)}%` }} /></div>
            <p className="dim">Rendering… {Math.round(state.progress * 100)}%</p>
            <div className="modal-actions">
              <button className="ghost" onClick={() => window.api.cancelExport()}>Cancel export</button>
            </div>
          </>
        )}
        {state.phase === 'done' && (
          <>
            <p>✅ Exported to <code>{state.outPath}</code></p>
            <div className="modal-actions">
              <button className="ghost" onClick={() => window.api.showItem(state.outPath)}>Show in folder</button>
              <button className="primary" onClick={onClose}>Done</button>
            </div>
          </>
        )}
        {state.phase === 'error' && (
          <>
            <p className="error">Export failed.</p>
            <pre className="log">{state.error}</pre>
            <div className="modal-actions">
              <button className="ghost" onClick={() => setState({ phase: 'setup', progress: 0 })}>Back</button>
              <button className="primary" onClick={onClose}>Close</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
