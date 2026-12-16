import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useProject } from './lib/useProject.js';
import {
  newProject, makeMainClip, makeAudioClip, makeTextClip, splitAt, removeClip, findClip,
  layoutMain, timelineEnd, mainDuration, uid, ASPECTS,
} from './lib/project.js';
import TopBar from './components/TopBar.jsx';
import LeftPanel from './components/LeftPanel.jsx';
import Preview from './components/Preview.jsx';
import Timeline from './components/Timeline.jsx';
import Inspector from './components/Inspector.jsx';
import ExportDialog from './components/ExportDialog.jsx';

const AUTOSAVE_KEY = 'clipforge:autosave';

function loadAutosave() {
  try {
    const p = JSON.parse(localStorage.getItem(AUTOSAVE_KEY));
    if (p && p.version === 1 && p.tracks) return p;
  } catch { /* ignore */ }
  return newProject('16:9');
}

export default function App() {
  const { project, update, begin, commit, undo, redo, reset, canUndo, canRedo } = useProject(loadAutosave);
  const [selectedId, setSelectedId] = useState(null);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [zoom, setZoom] = useState(60); // pixels per second
  const [exportOpen, setExportOpen] = useState(false);
  const [toast, setToast] = useState(null);
  const [busy, setBusy] = useState(false);

  const total = useMemo(() => mainDuration(project), [project]);
  const end = useMemo(() => timelineEnd(project), [project]);

  // Autosave (debounced). Falls back to a copy without thumbnails if storage is full.
  useEffect(() => {
    const h = setTimeout(() => {
      try { localStorage.setItem(AUTOSAVE_KEY, JSON.stringify(project)); } catch {
        try {
          const slim = { ...project, media: project.media.map(({ thumb, strip, wave, ...m }) => m) };
          localStorage.setItem(AUTOSAVE_KEY, JSON.stringify(slim));
        } catch { /* give up silently */ }
      }
    }, 600);
    return () => clearTimeout(h);
  }, [project]);

  const notify = useCallback((msg) => {
    setToast(msg);
    setTimeout(() => setToast((t) => (t === msg ? null : t)), 3500);
  }, []);

  // ---- media ----------------------------------------------------------------
  const addMediaResults = useCallback((results, autoPlace = false) => {
    const ok = results.filter((r) => !r.error);
    results.filter((r) => r.error).forEach((r) => notify(`Couldn't import ${r.name}: ${r.error.split('\n')[0]}`));
    if (!ok.length) return [];
    const items = ok.map((r) => ({ ...r, id: uid('media') }));
    update((p) => {
      p.media.push(...items);
      if (autoPlace) {
        for (const m of items) {
          if (m.type === 'audio') p.tracks.audio.push(makeAudioClip(m, 0));
          else p.tracks.main.push(makeMainClip(m));
        }
      }
    });
    return items;
  }, [update, notify]);

  const importMedia = useCallback(async () => {
    setBusy(true);
    try { addMediaResults(await window.api.importMedia(), project.tracks.main.length === 0); } finally { setBusy(false); }
  }, [addMediaResults, project.tracks.main.length]);

  const importFiles = useCallback(async (fileList) => {
    const paths = [...fileList].map((f) => window.api.pathForFile(f)).filter(Boolean);
    if (!paths.length) return;
    setBusy(true);
    try { addMediaResults(await window.api.importPaths(paths), project.tracks.main.length === 0); } finally { setBusy(false); }
  }, [addMediaResults, project.tracks.main.length]);

  const addToTimeline = useCallback((media, opts = {}) => {
    let id;
    update((p) => {
      if (media.type === 'audio' || opts.track === 'audio') {
        const c = makeAudioClip(media, opts.start ?? time);
        p.tracks.audio.push(c);
        id = c.id;
      } else {
        const c = makeMainClip(media);
        const at = opts.index ?? p.tracks.main.length;
        p.tracks.main.splice(at, 0, c);
        id = c.id;
      }
    });
    setSelectedId(id);
  }, [update, time]);

  const addText = useCallback((preset) => {
    const c = makeTextClip(time, preset);
    update((p) => { p.tracks.text.push(c); });
    setSelectedId(c.id);
  }, [update, time]);

  // ---- editing --------------------------------------------------------------
  const split = useCallback(() => {
    let target = selectedId;
    if (!target || !findClip(project, target)) {
      const hit = layoutMain(project).find((l) => time > l.start && time < l.end);
      target = hit && hit.clip.id;
    }
    if (!target) return;
    update((p) => { splitAt(p, target, time); });
  }, [selectedId, project, time, update]);

  const del = useCallback(() => {
    if (!selectedId) return;
    update((p) => removeClip(p, selectedId));
    setSelectedId(null);
  }, [selectedId, update]);

  const duplicate = useCallback(() => {
    const f = selectedId && findClip(project, selectedId);
    if (!f) return;
    const copy = { ...structuredClone(f.clip), id: uid(f.track) };
    if (f.track === 'text') copy.start = f.clip.start + f.clip.duration;
    if (f.track === 'audio') copy.start = f.clip.start + (f.clip.out - f.clip.in) / f.clip.speed;
    update((p) => { p.tracks[f.track].splice(f.index + 1, 0, copy); });
    setSelectedId(copy.id);
  }, [selectedId, project, update]);

  const setAspect = useCallback((aspect) => update((p) => {
    p.settings = { ...p.settings, ...ASPECTS[aspect], aspect };
    delete p.settings.label;
  }), [update]);

  // ---- files ----------------------------------------------------------------
  const save = useCallback(async (saveAs) => {
    const file = await window.api.saveProject(project, saveAs);
    if (file) {
      update((p) => { p.filePath = file; }, { live: true });
      notify(`Saved to ${file}`);
    }
  }, [project, update, notify]);

  const open = useCallback(async () => {
    const p = await window.api.openProject();
    if (p) { reset(p); setSelectedId(null); setTime(0); setPlaying(false); }
  }, [reset]);

  const newProj = useCallback(() => {
    if (project.tracks.main.length && !window.confirm('Start a new project? Unsaved changes will be lost.')) return;
    reset(newProject(project.settings.aspect)); setSelectedId(null); setTime(0); setPlaying(false);
  }, [project, reset]);

  // ---- keyboard -------------------------------------------------------------
  const keyRef = useRef();
  keyRef.current = { split, del, undo, redo, save, duplicate, total: end, fps: project.settings.fps };
  useEffect(() => {
    const onKey = (e) => {
      const tag = (e.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target.isContentEditable) return;
      const k = keyRef.current;
      const mod = e.ctrlKey || e.metaKey;
      if (e.code === 'Space') { e.preventDefault(); setPlaying((p) => !p); }
      else if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); (e.shiftKey ? k.redo : k.undo)(); }
      else if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); k.redo(); }
      else if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); k.save(e.shiftKey); }
      else if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); k.duplicate(); }
      else if (mod && e.key.toLowerCase() === 'b') { e.preventDefault(); k.split(); }
      else if (!mod && e.key.toLowerCase() === 's') k.split();
      else if (e.key === 'Delete' || e.key === 'Backspace') k.del();
      else if (e.key === 'ArrowLeft') setTime((t) => Math.max(0, t - (e.shiftKey ? 1 : 1 / k.fps)));
      else if (e.key === 'ArrowRight') setTime((t) => Math.min(k.total, t + (e.shiftKey ? 1 : 1 / k.fps)));
      else if (e.key === 'Home') setTime(0);
      else if (e.key === 'End') setTime(k.total);
      else if (e.key === 'Escape') setSelectedId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Stop external file drops from navigating the window away.
  useEffect(() => {
    const prevent = (e) => { e.preventDefault(); };
    window.addEventListener('dragover', prevent);
    window.addEventListener('drop', prevent);
    return () => { window.removeEventListener('dragover', prevent); window.removeEventListener('drop', prevent); };
  }, []);

  const selected = selectedId ? findClip(project, selectedId) : null;

  return (
    <div className="app">
      <TopBar
        project={project} update={update} setAspect={setAspect}
        undo={undo} redo={redo} canUndo={canUndo} canRedo={canRedo}
        onNew={newProj} onOpen={open} onSave={() => save(false)} onExport={() => setExportOpen(true)}
        canExport={project.tracks.main.length > 0}
      />
      <div className="workspace">
        <LeftPanel
          project={project} busy={busy} onImport={importMedia} onFiles={importFiles}
          onAdd={addToTimeline} onAddText={addText} selected={selected} update={update}
        />
        <Preview
          project={project} time={time} setTime={setTime} playing={playing} setPlaying={setPlaying}
          total={total} selectedId={selectedId} setSelectedId={setSelectedId}
          update={update} begin={begin} commit={commit}
        />
        <Inspector project={project} selected={selected} update={update} begin={begin} commit={commit} />
      </div>
      <Timeline
        project={project} time={time} setTime={setTime} end={end}
        selectedId={selectedId} setSelectedId={setSelectedId}
        update={update} begin={begin} commit={commit}
        zoom={zoom} setZoom={setZoom}
        onSplit={split} onDelete={del} onDuplicate={duplicate} onAddText={() => addText()}
        onDropMedia={addToTimeline} onFiles={importFiles}
        playing={playing}
      />
      {exportOpen && <ExportDialog project={project} onClose={() => setExportOpen(false)} />}
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
