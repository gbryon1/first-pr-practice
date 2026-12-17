import React, { useEffect, useRef, useState } from 'react';
import { exportProject } from '../lib/exporter.js';
import { mainDuration, fmtTime } from '../lib/project.js';

const RESOLUTIONS = { '480p': 480, '720p': 720, '1080p': 1080, '1440p': 1440, '4K': 2160 };
const QUALITY = { High: 18, Recommended: 21, 'Smaller file': 26 };
const even = (n) => Math.round(n / 2) * 2;

export default function ExportDialog({ project, onClose }) {
  const [res, setRes] = useState('1080p');
  const [fps, setFps] = useState(project.settings.fps || 30);
  const [quality, setQuality] = useState('Recommended');
  const [codec, setCodec] = useState('h264');
  const [hw, setHw] = useState('none');
  const [encoders, setEncoders] = useState([{ id: 'none', label: 'Software (best quality)' }]);
  const [state, setState] = useState({ phase: 'setup' });
  const control = useRef({ cancelled: false });

  useEffect(() => { window.api.listEncoders().then(setEncoders).catch(() => {}); }, []);

  const { width: W, height: H } = project.settings;
  const k = RESOLUTIONS[res] / Math.min(W, H);
  const ow = even(W * k);
  const oh = even(H * k);
  const total = mainDuration(project);

  const start = async () => {
    control.current = { cancelled: false };
    setState({ phase: 'running', progress: 0 });
    try {
      const r = await exportProject(project, {
        width: ow, height: oh, fps, codec, hw, crf: QUALITY[quality], preset: 'medium',
        suggestedName: `${(project.name || 'export').replace(/[\\/:*?"<>|]+/g, '_')}.mp4`,
      }, (p) => setState((s) => ({ ...s, ...p })), control.current);
      if (r.canceled) setState({ phase: 'setup' });
      else setState({ phase: 'done', outPath: r.outPath, seconds: r.seconds });
    } catch (e) {
      setState({ phase: 'error', error: String(e.message || e).replace(/^Error invoking remote method '[^']+': /, '') });
    }
  };

  const eta = state.fps ? (((1 - state.progress) * total * fps) / state.fps) : 0;

  return (
    <div className="modal-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget && state.phase !== 'running') onClose(); }}>
      <div className="modal">
        <h3>Export video</h3>
        {state.phase === 'setup' && (
          <>
            <div className="field"><span>Resolution</span>
              <div className="seg wide">{Object.keys(RESOLUTIONS).map((r) => <button key={r} className={res === r ? 'active' : ''} onClick={() => setRes(r)}>{r}</button>)}</div>
            </div>
            <div className="field"><span>Frame rate</span>
              <div className="seg wide">{[24, 25, 30, 50, 60].map((f) => <button key={f} className={fps === f ? 'active' : ''} onClick={() => setFps(f)}>{f}</button>)}</div>
            </div>
            <div className="field"><span>Quality</span>
              <div className="seg wide">{Object.keys(QUALITY).map((q) => <button key={q} className={quality === q ? 'active' : ''} onClick={() => setQuality(q)}>{q}</button>)}</div>
            </div>
            <div className="row">
              <div className="field"><span>Format</span>
                <select value={codec} onChange={(e) => setCodec(e.target.value)} disabled={!!window.api.isWeb}>
                  <option value="h264">H.264 MP4 (plays everywhere)</option>
                  <option value="hevc">H.265 / HEVC MP4 (smaller)</option>
                </select>
              </div>
              {!window.api.isWeb && <div className="field"><span>Encoder</span>
                <select value={hw} onChange={(e) => setHw(e.target.value)}>
                  {encoders.filter((e) => codec === 'h264' || e.id === 'none' || e.hevc).map((e) => <option key={e.id} value={e.id}>{e.label}</option>)}
                </select>
              </div>}
            </div>
            <p className="dim">{ow}×{oh} · {fps} fps · {fmtTime(total)}{encoders.length > 1 ? ' · hardware encoding available' : ''}</p>
            {window.api.isWeb && <p className="hint small">Web version: the video is made in your browser (Chrome or Edge) and saved as an MP4 download.</p>}
            <div className="modal-actions">
              <button className="ghost" onClick={onClose}>Cancel</button>
              <button className="primary" onClick={start}>Export</button>
            </div>
          </>
        )}
        {state.phase === 'running' && (
          <>
            <div className="progress"><div style={{ width: `${Math.round((state.progress || 0) * 100)}%` }} /></div>
            <p className="dim">
              Rendering… {Math.round((state.progress || 0) * 100)}%
              {state.frames ? ` · frame ${state.frame}/${state.frames} · ${state.fps.toFixed(1)} fps · about ${fmtTime(eta, false)} left` : ''}
            </p>
            <div className="modal-actions"><button className="ghost" onClick={() => { control.current.cancelled = true; }}>Cancel export</button></div>
          </>
        )}
        {state.phase === 'done' && (
          <>
            <p>✅ Exported in {state.seconds?.toFixed(1)}s{window.api.isWeb ? ' and saved as ' : ' to '}<code>{state.outPath}</code></p>
            <div className="modal-actions">
              {!window.api.isWeb && <button className="ghost" onClick={() => window.api.showItem(state.outPath)}>Show in folder</button>}
              <button className="primary" onClick={onClose}>Done</button>
            </div>
          </>
        )}
        {state.phase === 'error' && (
          <>
            <p className="error">Export failed.</p>
            <pre className="log">{state.error}</pre>
            <div className="modal-actions">
              <button className="ghost" onClick={() => setState({ phase: 'setup' })}>Back</button>
              <button className="primary" onClick={onClose}>Close</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
