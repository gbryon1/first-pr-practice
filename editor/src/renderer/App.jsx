import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useProject } from './lib/useProject.js';
import {
  newProject, migrate, makeMainClip, makeOverlayClip, makeAudioClip, makeTextClip, makeSticker, splitAt, removeClip,
  findClip, layoutMain, timelineEnd, mainDuration, uid, ASPECTS, ANIMATABLE, clipStart, freeDuration, rowCount, clipDuration,
  maxTransition, DEFAULT_ADJUST, FILTER_PRESETS, fmtTime, srcTimeAt,
} from './lib/project.js';
import { setKeyframe, removeKeyframe, keyframeAt, transformAt } from './lib/animate.js';
import { slimProject, exportProject } from './lib/exporter.js';
import { trackedPoint, MASK_KEYS } from './lib/scene.js';
import { trackAt } from './lib/track.js';
import { localTime, maskBaseAt } from './lib/uvedit.js';
import { findSpeech, detectBeats, duckKeys } from './lib/audio.js';
import { interestPath, smoothPath, reframeKeys, trackPath } from './lib/reframe.js';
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
    if (p && p.tracks) return migrate(p);
  } catch { /* ignore */ }
  return newProject('16:9');
}

export default function App() {
  const { project, update, begin, commit, undo, redo, reset, canUndo, canRedo } = useProject(loadAutosave);
  const [selectedId, setSelectedId] = useState(null);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [zoom, setZoom] = useState(60);
  const [exportOpen, setExportOpen] = useState(false);
  const [toast, setToast] = useState(null);
  const [ask, setAsk] = useState(null); // { message, ok, resolve } in-app confirmation
  const [busy, setBusy] = useState(false);
  const [leftTab, setLeftTab] = useState('Media');
  const [task, setTask] = useState(null); // { id, label, progress }
  const [editRegion, setEditRegion] = useState(null);
  const [hover, setHover] = useState(null); // item under the mouse in a catalog, previewed in the player
  const hoverRef = useRef(null);
  hoverRef.current = hover; // { clipId, index } while placing a removal area
  const timeRef = useRef(0);
  timeRef.current = time;
  const projectRef = useRef(project);
  projectRef.current = project;

  const total = useMemo(() => mainDuration(project), [project]);
  const end = useMemo(() => timelineEnd(project), [project]);

  useEffect(() => {
    const h = setTimeout(() => {
      try { localStorage.setItem(AUTOSAVE_KEY, JSON.stringify(project)); } catch {
        try { localStorage.setItem(AUTOSAVE_KEY, JSON.stringify(slimProject(project))); } catch { /* full */ }
      }
    }, 600);
    return () => clearTimeout(h);
  }, [project]);

  useEffect(() => window.api.onTaskProgress((p) => {
    setTask((t) => (t && t.id === p.taskId ? { ...t, progress: p.progress ?? t.progress, stage: p.stage || t.stage } : t));
  }), []);

  const notify = useCallback((msg) => {
    setToast(msg);
    setTimeout(() => setToast((t) => (t === msg ? null : t)), 4000);
  }, []);

  /** Runs a long job with a progress bar. */
  const withTask = useCallback(async (label, fn, cancel) => {
    const id = uid('task');
    setTask({ id, label, progress: 0, cancel });
    try { return await fn(id); } catch (e) {
      notify(`${label} failed: ${String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '').slice(0, 300)}`);
      return null;
    } finally { setTask(null); }
  }, [notify]);

  // ---------------------------------------------------------------- media
  const addMediaResults = useCallback((results, autoPlace = false) => {
    const ok = results.filter((r) => !r.error);
    results.filter((r) => r.error).forEach((r) => notify(`Couldn't import ${r.name}: ${r.error.split('\n')[0]}`));
    if (!ok.length) return [];
    const items = ok.map((r) => ({ ...r, id: uid('media') }));
    update((p) => {
      p.media.push(...items);
      if (autoPlace) {
        for (const m of items) {
          if (m.type === 'audio') p.tracks.audio.push(makeAudioClip(m, 0, p));
          else p.tracks.main.push(makeMainClip(m));
        }
      }
    });
    return items;
  }, [update, notify]);

  const importMedia = useCallback(async () => {
    setBusy(true);
    try { addMediaResults(await window.api.importMedia(), projectRef.current.tracks.main.length === 0); } finally { setBusy(false); }
  }, [addMediaResults]);

  const importFiles = useCallback(async (fileList) => {
    const paths = [...fileList].map((f) => window.api.pathForFile(f)).filter(Boolean);
    if (!paths.length) return;
    setBusy(true);
    try { addMediaResults(await window.api.importPaths(paths), projectRef.current.tracks.main.length === 0); } finally { setBusy(false); }
  }, [addMediaResults]);

  const addToTimeline = useCallback((media, opts = {}) => {
    let id;
    update((p) => {
      if (media.type === 'audio' || opts.track === 'audio') {
        const c = makeAudioClip(media, opts.start ?? timeRef.current, p);
        if (opts.row !== undefined) c.row = opts.row;
        p.tracks.audio.push(c);
        id = c.id;
      } else if (opts.track === 'overlay') {
        const c = makeOverlayClip(media, opts.start ?? timeRef.current, p);
        if (opts.row !== undefined) c.row = opts.row;
        p.tracks.overlay.push(c);
        id = c.id;
      } else {
        const c = makeMainClip(media);
        p.tracks.main.splice(opts.index ?? p.tracks.main.length, 0, c);
        id = c.id;
      }
    });
    setSelectedId(id);
  }, [update]);

  const addText = useCallback((preset) => {
    const p0 = projectRef.current;
    const c = makeTextClip(timeRef.current, preset, p0);
    update((p) => { p.tracks.text.push(c); });
    setSelectedId(c.id);
  }, [update]);

  const addSticker = useCallback((emoji) => {
    const c = makeSticker(emoji, timeRef.current, projectRef.current);
    update((p) => { p.tracks.text.push(c); });
    setSelectedId(c.id);
  }, [update]);

  // ---------------------------------------------------------------- editing
  const split = useCallback(() => {
    const p0 = projectRef.current;
    const t = timeRef.current;
    let target = selectedId && findClip(p0, selectedId) ? selectedId : null;
    if (!target) {
      const hit = layoutMain(p0).find((l) => t > l.start && t < l.end);
      target = hit && hit.clip.id;
    }
    if (target) update((p) => { splitAt(p, target, t); });
  }, [selectedId, update]);

  const del = useCallback(() => {
    if (!selectedId) return;
    update((p) => removeClip(p, selectedId));
    setSelectedId(null);
  }, [selectedId, update]);

  const duplicate = useCallback(() => {
    const f = selectedId && findClip(projectRef.current, selectedId);
    if (!f) return;
    const copy = { ...structuredClone(f.clip), id: uid(f.track) };
    update((p) => {
      if (f.track !== 'main') {
        copy.start = f.clip.start + freeDuration(f.track, f.clip);
        copy.row = f.clip.row;
        const clash = p.tracks[f.track].some((c) => c.row === copy.row && copy.start < c.start + freeDuration(f.track, c) && c.start < copy.start + freeDuration(f.track, copy));
        if (clash) copy.row = rowCount(p.tracks[f.track]);
      }
      p.tracks[f.track].splice(f.index + 1, 0, copy);
    });
    setSelectedId(copy.id);
  }, [selectedId, update]);

  /** Sets transform props, writing keyframes when the property is already animated. */
  const setProps = useCallback((id, props, opts) => update((p) => {
    const f = findClip(p, id);
    if (!f) return;
    const dur = freeDuration(f.track, f.clip);
    const lt = Math.max(0, Math.min(dur, timeRef.current - clipStart(p, id)));
    for (const [k, v] of Object.entries(props)) {
      if (ANIMATABLE.includes(k) && f.clip.keyframes?.[k]?.length) setKeyframe(f.clip, k, lt, v);
      else f.clip.transform = { ...f.clip.transform, [k]: v };
    }
  }, opts), [update]);

  const toggleKeyframe = useCallback((id, prop) => update((p) => {
    const f = findClip(p, id);
    if (!f) return;
    const dur = freeDuration(f.track, f.clip);
    const lt = Math.max(0, Math.min(dur, timeRef.current - clipStart(p, id)));
    const list = f.clip.keyframes?.[prop];
    if (list && keyframeAt(list, lt) >= 0) removeKeyframe(f.clip, prop, lt);
    else setKeyframe(f.clip, prop, lt, transformAt(f.clip, lt)[prop]);
  }), [update]);

  const setTransition = useCallback((index, type, duration) => update((p) => {
    const c = p.tracks.main[index];
    if (!c || index >= p.tracks.main.length - 1) return;
    if (!type) { c.transition = null; return; }
    const max = maxTransition(p.tracks.main, index);
    c.transition = { type, duration: Math.max(0.1, Math.min(duration ?? c.transition?.duration ?? 0.8, max || 0.1)) };
  }), [update]);

  const transitionAll = useCallback((type, duration) => update((p) => {
    p.tracks.main.forEach((c, i) => {
      if (i < p.tracks.main.length - 1) c.transition = type ? { type, duration: Math.min(duration, Math.max(0.1, maxTransition(p.tracks.main, i))) } : null;
    });
  }), [update]);

  /** The visual clip effects/filters apply to: the selection, else the main clip under the playhead. */
  const visualTarget = useCallback(() => {
    const p = projectRef.current;
    const f = selectedId && findClip(p, selectedId);
    if (f && f.track !== 'audio') return f.clip.id;
    const hit = layoutMain(p).find((l) => timeRef.current >= l.start && timeRef.current < l.end);
    return hit ? hit.clip.id : null;
  }, [selectedId]);

  const addEffect = useCallback((type) => {
    const id = visualTarget();
    if (!id) { notify('Select a clip (or put the playhead over one) to add an effect.'); return; }
    update((p) => {
      const f = findClip(p, id);
      f.clip.effects = [...(f.clip.effects || []), { id: uid('fx'), type, amount: 0.6, speed: 1 }];
    });
    setSelectedId(id);
  }, [visualTarget, update, notify]);

  const applyFilter = useCallback((name) => {
    const id = visualTarget();
    if (!id) { notify('Select a clip to apply a filter.'); return; }
    update((p) => {
      const f = findClip(p, id);
      f.clip.filter = name;
      f.clip.adjust = { ...DEFAULT_ADJUST, ...FILTER_PRESETS[name] };
    });
    setSelectedId(id);
  }, [visualTarget, update, notify]);

  const setAspect = useCallback((aspect) => update((p) => {
    p.settings = { ...p.settings, width: ASPECTS[aspect].width, height: ASPECTS[aspect].height, aspect };
  }), [update]);

  // ---------------------------------------------------------------- clip tools
  const runTool = useCallback(async (op, params = {}) => {
    const p0 = projectRef.current;
    const f = selectedId && findClip(p0, selectedId);
    if (!f || f.track === 'text') return;
    const media = p0.media.find((m) => m.id === f.clip.mediaId);
    if (!media) return;
    const labels = {
      reverse: 'Reversing', stabilize: 'Stabilizing', denoise: 'Reducing noise', freeze: 'Freezing frame',
      extractAudio: 'Extracting audio', removeBg: 'Removing background', smoothSlow: 'Smoothing slow motion',
    };
    const label = labels[op] || 'Changing voice';
    const t = timeRef.current;
    const lt = t - clipStart(p0, f.clip.id);
    if (op === 'freeze') params.time = srcTimeAt(f.clip, Math.max(0, lt));
    const { thumb, strip, wave, ...slim } = media;
    const info = await withTask(label, (taskId) => window.api.runTool({ op, media: slim, params, taskId }));
    if (!info) return;
    const rootMedia = p0.media.find((m) => m.id === (media.derivedFrom || media.id)) || media;
    const suffix = {
      reverse: '(reversed)', stabilize: '(stabilized)', smoothSlow: '(smooth slow-mo)', denoise: '(clean audio)', extractAudio: '(audio)', removeBg: '(cutout)',
      freeze: `· frame ${fmtTime(params.time || 0, false)}`,
    }[op] || `(${op.slice(6)} voice)`;
    const nm = { ...info, id: uid('media'), name: `${rootMedia.name} ${suffix}` };
    update((p) => {
      const g = findClip(p, f.clip.id);
      if (!g) return;
      const c = g.clip;
      if (op === 'freeze') {
        p.media.push(nm);
        if (g.track === 'main') {
          const newId = splitAt(p, c.id, t);
          const at = p.tracks.main.findIndex((x) => x.id === c.id) + 1;
          const still = makeMainClip(nm);
          still.out = 3;
          p.tracks.main.splice(at, 0, still);
          if (!newId) { /* playhead at an edge: still goes after the clip */ }
        } else {
          const still = makeOverlayClip(nm, t, p);
          still.out = 3;
          still.transform = { ...c.transform };
          p.tracks.overlay.push(still);
        }
      } else if (op === 'extractAudio') {
        p.media.push(nm);
        const a = makeAudioClip(nm, clipStart(p, c.id), p);
        Object.assign(a, { in: c.in, out: c.out, speed: c.speed, volume: c.volume || 1 });
        p.tracks.audio.push(a);
        c.volume = 0;
      } else if (op === 'removeBg') {
        p.media.push({ ...nm, hidden: true, derivedFrom: media.id, op });
        c.matteMediaId = nm.id;
      } else {
        const root = media.derivedFrom || media.id;
        p.media.push({ ...nm, hidden: true, derivedFrom: root, op });
        c.ops = [...(c.ops || []), op];
        c.mediaId = nm.id;
        if (op === 'reverse') {
          const d = nm.duration || media.duration;
          [c.in, c.out] = [Math.max(0, d - c.out), Math.min(d, d - c.in)];
          c.reversed = !c.reversed;
        }
      }
    });
    notify(`${label.replace(/ing$/, 'ed').replace('Reduced noise', 'Noise reduced')}: done`);
  }, [selectedId, update, withTask, notify]);

  const restoreOriginal = useCallback(() => update((p) => {
    const f = selectedId && findClip(p, selectedId);
    if (!f) return;
    const c = f.clip;
    const m = p.media.find((x) => x.id === c.mediaId);
    const rootId = m?.derivedFrom || c.mediaId;
    const root = p.media.find((x) => x.id === rootId);
    if (c.reversed && root) {
      const d = root.duration;
      [c.in, c.out] = [Math.max(0, d - c.out), Math.min(d, d - c.in)];
    }
    c.mediaId = rootId;
    c.reversed = false;
    c.ops = [];
    c.matteMediaId = null;
  }), [selectedId, update]);

  // ---------------------------------------------------------------- captions & voiceover
  const generateCaptions = useCallback(async ({ model, language, style }) => {
    const p0 = projectRef.current;
    const t = mainDuration(p0);
    if (!t) { notify('Add clips with speech first.'); return; }
    const caps = await withTask('Generating captions', (taskId) =>
      window.api.transcribe({ project: slimProject(p0), total: t, model, language, taskId }));
    if (!caps) return;
    if (!caps.length) { notify('No speech found.'); return; }
    update((p) => {
      const row = rowCount(p.tracks.text);
      for (const cap of caps) {
        const c = makeTextClip(cap.start, style || 'Caption', null, {
          text: cap.text, duration: Math.max(0.3, cap.end - cap.start), kind: 'caption',
          anim: { in: { type: 'pop', duration: 0.15 }, out: null, loop: null },
        });
        c.row = row;
        p.tracks.text.push(c);
      }
    });
    notify(`Added ${caps.length} captions`);
  }, [update, withTask, notify]);

  const removeCaptions = useCallback(() => update((p) => {
    p.tracks.text = p.tracks.text.filter((c) => c.kind !== 'caption');
  }), [update]);

  const addRecording = useCallback(async (buffer, ext, start) => {
    const info = await withTask('Saving voiceover', () => window.api.saveRecording(buffer, ext));
    if (!info) return;
    const m = { ...info, id: uid('media'), name: info.name };
    update((p) => {
      p.media.push(m);
      p.tracks.audio.push(makeAudioClip(m, start, p));
    });
  }, [update, withTask]);

  // ---------------------------------------------------------------- files
  const save = useCallback(async (saveAs) => {
    const file = await window.api.saveProject(projectRef.current, saveAs);
    if (file) { update((p) => { p.filePath = file; }, { live: true }); notify(`Saved to ${file}`); }
  }, [update, notify]);

  const open = useCallback(async () => {
    const p = await window.api.openProject();
    if (p) { reset(migrate(p)); setSelectedId(null); setTime(0); setPlaying(false); }
  }, [reset]);

  const newProj = useCallback(async () => {
    const p0 = projectRef.current;
    if (p0.tracks.main.length && !(await new Promise((resolve) => setAsk({ message: 'Start a new project? Unsaved changes will be lost.', ok: 'Start new', resolve })))) return;
    reset(newProject(p0.settings.aspect)); setSelectedId(null); setTime(0); setPlaying(false);
  }, [reset]);

  // ---------------------------------------------------------------- keyboard
  const keyRef = useRef();
  keyRef.current = { split, del, undo, redo, save, duplicate, total: end, fps: project.settings.fps };
  useEffect(() => {
    const onKey = (e) => {
      const tag = (e.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target.isContentEditable) return;
      const k = keyRef.current;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (e.code === 'Space') { e.preventDefault(); setPlaying((p) => !p); }
      else if (mod && key === 'z') { e.preventDefault(); (e.shiftKey ? k.redo : k.undo)(); }
      else if (mod && key === 'y') { e.preventDefault(); k.redo(); }
      else if (mod && key === 's') { e.preventDefault(); k.save(e.shiftKey); }
      else if (mod && key === 'd') { e.preventDefault(); k.duplicate(); }
      else if (mod && key === 'b') { e.preventDefault(); k.split(); }
      else if (!mod && key === 's') k.split();
      else if (e.key === 'Delete' || e.key === 'Backspace') k.del();
      else if (e.key === 'ArrowLeft') setTime((t) => Math.max(0, t - (e.shiftKey ? 1 : 1 / k.fps)));
      else if (e.key === 'ArrowRight') setTime((t) => Math.min(k.total, t + (e.shiftKey ? 1 : 1 / k.fps)));
      else if (e.key === 'Home') setTime(0);
      else if (e.key === 'End') setTime(k.total);
      else if (e.key === 'Escape') { setEditRegion(null); setSelectedId(null); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    const prevent = (e) => { e.preventDefault(); };
    window.addEventListener('dragover', prevent);
    window.addEventListener('drop', prevent);
    return () => { window.removeEventListener('dragover', prevent); window.removeEventListener('drop', prevent); };
  }, []);

  // Test / automation hook.
  useEffect(() => {
    window.__clipforge = {
      getProject: () => projectRef.current,
      setProject: (p) => reset(migrate(structuredClone(p))),
      setTime, setSelectedId, setPlaying, getHover: () => hoverRef.current,
      exportProject: (opts) => exportProject(projectRef.current, opts, (p) => { if (p.frame % 30 === 1) console.log(`export ${p.frame}/${p.frames} ${p.fps.toFixed(1)}fps`); }),
    };
  }, [reset]);

  // ---------------------------------------------------------------- smart audio
  const mediaOf = (p, c) => p.media.find((m) => m.id === c.mediaId);

  /** Cuts out the silent stretches of a clip ("Remove pauses"). */
  const removePauses = useCallback(async (clipId) => {
    const p0 = projectRef.current;
    const f = findClip(p0, clipId);
    if (!f || f.track === 'text') return;
    const c = f.clip;
    const m = mediaOf(p0, c);
    if (!m?.hasAudio) { notify('This clip has no sound to look for pauses in.'); return; }
    if (c.speedCurve) { notify('Remove pauses works on clips without a speed curve.'); return; }
    const pcm = await withTask('Finding pauses', () => window.api.audioPcm({ path: m.path, start: c.in, end: c.out, rate: 8000 }));
    if (!pcm) return;
    const parts = findSpeech(pcm, 8000).map(([a, b]) => [c.in + a, c.in + b]).filter(([a, b]) => b - a > 0.1);
    const saved = (c.out - c.in - parts.reduce((n, [a, b]) => n + b - a, 0)) / (c.speed || 1);
    if (parts.length < 1 || saved < 0.2) { notify('No pauses found in this clip.'); return; }
    update((p) => {
      const g = findClip(p, clipId);
      if (!g) return;
      const orig = g.clip;
      const pieces = parts.map(([a, b], k) => ({
        ...structuredClone(orig), id: k === 0 ? orig.id : uid(g.track), in: a, out: b,
        fadeIn: k === 0 ? orig.fadeIn : 0, fadeOut: k === parts.length - 1 ? orig.fadeOut : 0,
        keyframes: k === 0 ? orig.keyframes : {}, transition: k === parts.length - 1 ? orig.transition : null,
      }));
      if (g.track === 'main') p.tracks.main.splice(g.index, 1, ...pieces);
      else {
        let t = orig.start;
        for (const x of pieces) { x.start = t; t += (x.out - x.in) / (x.speed || 1); }
        p.tracks[g.track].splice(g.index, 1, ...pieces);
      }
    });
    notify(`Removed ${parts.length - 1 + (parts[0][0] > c.in + 0.05 ? 1 : 0) + (parts[parts.length - 1][1] < c.out - 0.05 ? 1 : 0)} pauses: ${saved.toFixed(1)}s shorter.`);
  }, [update, withTask, notify]);

  /** Finds the beats of a music clip; they show as ticks on the timeline. */
  const findBeats = useCallback(async (clipId) => {
    const p0 = projectRef.current;
    const c = findClip(p0, clipId)?.clip;
    const m = c && mediaOf(p0, c);
    if (!m?.hasAudio) return;
    const pcm = await withTask('Detecting beats', () => window.api.audioPcm({ path: m.path, start: c.in, end: c.out, rate: 11025 }));
    if (!pcm) return;
    const { bpm, beats } = detectBeats(pcm, 11025);
    if (!beats.length) { notify('No steady beat found in this clip.'); return; }
    update((p) => { const g = findClip(p, clipId); if (g) { g.clip.beats = beats.map((b) => c.in + b); g.clip.bpm = bpm; } });
    notify(`Found ${beats.length} beats at ${bpm} BPM.`);
  }, [update, withTask, notify]);

  /** Shortens main-track clips so each cut lands on a beat of the music. */
  const snapToBeats = useCallback((clipId) => {
    const p0 = projectRef.current;
    const src = (clipId && findClip(p0, clipId)?.clip?.beats ? findClip(p0, clipId).clip : null) || [...p0.tracks.audio, ...p0.tracks.overlay].find((c) => c.beats?.length);
    if (!src) { notify('Detect the beats of a music clip first.'); return; }
    const start = src.start ?? 0;
    const beatTimes = src.beats.map((b) => start + (b - src.in) / (src.speed || 1));
    let changed = 0;
    update((p) => {
      for (let i = 0; i < p.tracks.main.length; i++) {
        const lay = layoutMain(p)[i];
        const c = lay.clip;
        if (c.speedCurve) continue;
        const candidates = beatTimes.filter((b) => b > lay.start + 0.4 && b <= lay.end - (lay.transitionOut || 0) - 0.02);
        if (!candidates.length) continue;
        const tb = candidates[candidates.length - 1];
        c.out = c.in + (tb - lay.start + (lay.transitionOut || 0)) * (c.speed || 1);
        changed += 1;
      }
    });
    notify(changed ? `Moved ${changed} cut${changed > 1 ? 's' : ''} onto the beat.` : 'No cuts could be moved onto a beat.');
  }, [update, notify]);

  /** Lowers a music clip wherever there is speech in the video clips ("auto-ducking"). */
  const autoDuck = useCallback(async (clipId, level = 0.25) => {
    const p0 = projectRef.current;
    const target = findClip(p0, clipId)?.clip;
    if (!target) return;
    const speakers = [...layoutMain(p0).map((l) => ({ c: l.clip, start: l.start })), ...p0.tracks.overlay.map((c) => ({ c, start: c.start }))]
      .filter(({ c }) => c.id !== clipId && (c.volume ?? 1) > 0 && mediaOf(p0, c)?.hasAudio);
    if (!speakers.length) { notify('There are no clips with speech to duck under.'); return; }
    const ranges = await withTask('Finding speech', async () => {
      const out = [];
      for (const { c, start } of speakers) {
        const m = mediaOf(p0, c);
        const pcm = await window.api.audioPcm({ path: m.path, start: c.in, end: c.out, rate: 8000 });
        const sp = (c.out - c.in) / Math.max(1e-6, clipDuration(c));
        for (const [a, b] of findSpeech(pcm, 8000, { below: 28, minSilence: 0.35, pad: 0.05 })) out.push([start + a / sp, start + b / sp]);
      }
      return out;
    });
    if (!ranges) return;
    update((p) => {
      const g = findClip(p, clipId);
      if (!g) return;
      const keys = duckKeys(ranges, g.clip.start ?? clipStart(p, clipId), freeDuration(g.track, g.clip), { level });
      if (keys.length > 2) g.clip.volumeKeys = keys; else delete g.clip.volumeKeys;
    });
    notify(ranges.length ? 'The music now dips under speech.' : 'No speech found.');
  }, [update, withTask, notify]);

  /** Auto reframe: change the canvas shape and keep each clip's subject in frame. */
  const autoReframe = useCallback(async (aspect) => {
    const p0 = projectRef.current;
    const { width: FW, height: FH } = ASPECTS[aspect];
    const frameAspect = FW / FH;
    const jobs = p0.tracks.main.map((c) => ({ c, m: mediaOf(p0, c) })).filter(({ m }) => m && m.type === 'video' && m.width / m.height > frameAspect + 0.01);
    const results = await withTask('Reframing', async (taskId) => {
      const out = {};
      for (let n = 0; n < jobs.length; n++) {
        const { c, m } = jobs[n];
        let path;
        if (c.track) path = trackPath(c.track);
        else {
          const h = 90;
          const w = Math.max(32, Math.round((h * m.width) / m.height / 2) * 2);
          const frames = await window.api.greyFrames({ path: m.path, start: c.in, end: c.out, fps: 4, width: w, height: h });
          path = interestPath(frames);
        }
        const sm = smoothPath(path);
        const sp = c.speedCurve ? null : c.speed || 1;
        // source time -> clip-local time (constant speed; with a curve, the average speed)
        const avg = (c.out - c.in) / Math.max(1e-6, clipDuration(c));
        out[c.id] = reframeKeys(sm, m.width / m.height, frameAspect, (st) => (st - c.in) / (sp || avg));
        setTask((t) => (t ? { ...t, progress: (n + 1) / jobs.length } : t));
      }
      return out;
    });
    if (!results) return;
    update((p) => {
      p.settings = { ...p.settings, width: FW, height: FH, aspect };
      for (const c of p.tracks.main) {
        const keys = results[c.id];
        if (!keys) continue;
        c.fit = 'cover';
        c.transform = { ...c.transform, x: 0.5, scale: 1 };
        c.keyframes = { ...(c.keyframes || {}), x: keys.length > 1 ? keys : undefined };
        if (keys.length === 1) c.transform.x = keys[0].v;
        if (!c.keyframes.x) delete c.keyframes.x;
      }
    });
    notify(`Reframed ${jobs.length} clip${jobs.length === 1 ? '' : 's'} to ${ASPECTS[aspect].label}.`);
  }, [update, withTask, notify]);

  /** Removal areas (logo / object remover) live on the clip as normalised rectangles. */
  const setRegion = useCallback((clipId, index, patch, opts) => update((p) => {
    const f = findClip(p, clipId);
    const r = f?.clip.removals?.[index];
    if (r) Object.assign(r, patch);
  }, opts), [update]);

  const addRegion = useCallback((clipId) => {
    const f = findClip(projectRef.current, clipId);
    const n = f?.clip.removals?.length || 0;
    if (!f || n >= 4) return;
    update((p) => {
      const c = findClip(p, clipId).clip;
      c.removals = [...(c.removals || []), { id: uid('rm'), x: 0.74, y: 0.04, w: 0.22, h: 0.12, mode: 'fill', feather: 0.06 }];
    });
    setEditRegion({ clipId, kind: 'removal', index: n });
  }, [update]);

  useEffect(() => { if (editRegion && editRegion.clipId !== selectedId) setEditRegion(null); }, [selectedId, editRegion]);

  // ---------------------------------------------------------------- on-canvas boxes, masks, motion tracking
  const writeMask = (p, c, values) => {
    const lt = localTime(p, c, timeRef.current);
    for (const [k, v] of Object.entries(values)) {
      if (MASK_KEYS.includes(k) && c.maskKeyframes?.[k]?.length) {
        const proxy = { keyframes: c.maskKeyframes };
        setKeyframe(proxy, k, lt, v);
        c.maskKeyframes = proxy.keyframes;
      } else c.mask = { ...c.mask, [k]: v };
    }
  };

  /** Applies an edit made on the canvas (see lib/uvedit.js). */
  const applyEdit = useCallback((ue, patch, opts) => update((p) => {
    const f = findClip(p, ue.clipId);
    if (!f) return;
    const c = f.clip;
    if (patch.trackBox) c.trackBox = { ...c.trackBox, ...patch.trackBox };
    if (patch.removal) {
      const { index, ...r } = patch.removal;
      if (c.removals?.[index]) Object.assign(c.removals[index], r);
    }
    if (patch.mask) writeMask(p, c, patch.mask);
    if (patch.points) c.mask = { ...c.mask, points: patch.points };
  }, opts), [update]);

  const setMaskProps = useCallback((id, props, opts) => applyEdit({ clipId: id, kind: 'mask' }, { mask: props }, opts), [applyEdit]);

  const toggleMaskKeyframe = useCallback((id, prop) => update((p) => {
    const f = findClip(p, id);
    if (!f) return;
    const c = f.clip;
    const lt = localTime(p, c, timeRef.current);
    const proxy = { keyframes: c.maskKeyframes || {} };
    if (proxy.keyframes[prop] && keyframeAt(proxy.keyframes[prop], lt) >= 0) removeKeyframe(proxy, prop, lt);
    else setKeyframe(proxy, prop, lt, maskBaseAt(c, prop, lt));
    c.maskKeyframes = proxy.keyframes;
  }), [update]);

  const trackNow = (c) => (c.track ? trackAt(c.track, srcTimeAt(c, localTime(projectRef.current, c, timeRef.current))) : null);

  /** Shows the tracking box on the clip, ready to be placed over the object. */
  const placeTrackBox = useCallback((clipId) => {
    const f = findClip(projectRef.current, clipId);
    if (!f) return;
    const p = trackNow(f.clip);
    update((pr) => {
      const c = findClip(pr, clipId).clip;
      c.trackBox = p ? { x: p.x, y: p.y, w: (c.track.w || 0.2) * p.s, h: (c.track.h || 0.2) * p.s } : (c.trackBox || { x: 0.5, y: 0.5, w: 0.2, h: 0.25 });
    });
    setEditRegion({ clipId, kind: 'track' });
  }, [update]);

  const runTracking = useCallback(async (clipId) => {
    const p0 = projectRef.current;
    const f = findClip(p0, clipId);
    if (!f || !f.clip.trackBox) return;
    const c = f.clip;
    const media = p0.media.find((m) => m.id === c.mediaId);
    if (!media || media.type !== 'video') { notify('Tracking needs a video clip.'); return; }
    const t0 = srcTimeAt(c, localTime(p0, c, timeRef.current));
    const { thumb, strip, wave, ...slim } = media;
    setEditRegion(null);
    const track = await withTask('Tracking', (taskId) => window.api.trackObject({
      media: slim, tin: c.in, tout: c.out, t0, box: c.trackBox, taskId,
    }), () => window.api.cancelTracking());
    if (!track) return;
    update((pr) => { const g = findClip(pr, clipId); if (g) g.clip.track = track; });
    notify(track.lostFrames ? `Tracked. The object was hidden or lost in ${track.lostFrames} frames; the track holds still there.` : 'Tracked the object through the whole clip.');
  }, [update, withTask, notify]);

  const deleteTrack = useCallback((clipId) => update((p) => {
    const f = findClip(p, clipId);
    if (!f) return;
    delete f.clip.track;
    if (f.clip.mask) f.clip.mask = { ...f.clip.mask, follow: false };
    (f.clip.removals || []).forEach((r) => { r.follow = false; });
    for (const tr of ['overlay', 'text']) {
      for (const c of p.tracks[tr]) if (c.follow && c.follow.clipId === clipId) delete c.follow;
    }
  }), [update]);

  /** Makes the clip's own mask or a removal area move with its tracked object. */
  const followOwn = useCallback((clipId, what, on) => update((p) => {
    const c = findClip(p, clipId)?.clip;
    if (!c) return;
    const lt = localTime(p, c, timeRef.current);
    const ref = c.track ? trackAt(c.track, srcTimeAt(c, lt)) : null;
    const set = (o) => ({ ...o, follow: !!on && !!ref, followRef: on && ref ? { x: ref.x, y: ref.y, s: ref.s } : o.followRef });
    if (what === 'mask') c.mask = set(c.mask);
    else if (c.removals?.[what]) c.removals[what] = set(c.removals[what]);
  }), [update]);

  /** Blur / pixelate / fill area that sits on the tracked object and follows it. */
  const coverObject = useCallback((clipId, mode) => {
    const c = findClip(projectRef.current, clipId)?.clip;
    const p = c && trackNow(c);
    if (!p) return;
    if ((c.removals || []).length >= 4) { notify('A clip can have up to 4 areas.'); return; }
    update((pr) => {
      const cc = findClip(pr, clipId).clip;
      const w = Math.min(1, (cc.track.w || 0.2) * p.s * 1.15);
      const h = Math.min(1, (cc.track.h || 0.2) * p.s * 1.15);
      cc.removals = [...(cc.removals || []), {
        id: uid('rm'), x: p.x - w / 2, y: p.y - h / 2, w, h, mode, feather: 0.15, follow: true, followRef: { x: p.x, y: p.y, s: p.s },
      }];
    });
  }, [update, notify]);

  /** Links a layer (overlay / text / sticker) to an object tracked in another clip, keeping where it is now. */
  const setFollow = useCallback((layerId, targetId, scale = true) => update((p) => {
    const f = findClip(p, layerId);
    if (!f) return;
    const c = f.clip;
    const t = timeRef.current;
    const lt = localTime(p, c, t);
    if (!targetId) {
      const q = c.follow && trackedPoint(p, c.follow.clipId, t);
      if (q) c.transform = { ...c.transform, x: q.x + c.follow.dx, y: q.y + c.follow.dy };
      delete c.follow;
      return;
    }
    const q = trackedPoint(p, targetId, t);
    if (!q) return;
    const tf = transformAt(c, lt);
    c.follow = { clipId: targetId, dx: tf.x - q.x, dy: tf.y - q.y, scale, s0: q.s };
  }), [update]);

  /** Adds a text or an emoji sticker that rides on the tracked object. */
  const addFollower = useCallback((clipId, kind) => {
    const p0 = projectRef.current;
    const t = timeRef.current;
    const q = trackedPoint(p0, clipId, t);
    const f = findClip(p0, clipId);
    if (!q || !f) return;
    const end = clipStart(p0, clipId) + freeDuration(f.track, f.clip);
    const c = kind === 'sticker' ? makeSticker('😎', t, p0) : makeTextClip(t, 'Title', p0, { text: 'Look!' });
    c.duration = Math.max(0.5, Math.min(end - t, kind === 'sticker' ? 30 : 5));
    const dy = kind === 'sticker' ? 0 : -Math.max(0.08, (f.clip.track.h || 0.2) * q.s * 0.75);
    c.transform = { ...c.transform, x: q.x, y: q.y + dy };
    if (kind === 'sticker') {
      c.style = { ...c.style, fontSize: Math.max(60, Math.round((f.clip.track.h || 0.2) * q.s * 1080 * 1.1)) };
      c.anim = { in: { type: 'pop', duration: 0.3 }, out: null, loop: null };
    }
    c.follow = { clipId, dx: 0, dy, scale: true, s0: q.s };
    update((p) => { p.tracks.text.push(c); });
    setSelectedId(c.id);
  }, [update]);

  const selected = selectedId ? findClip(project, selectedId) : null;
  const actions = {
    update, begin, commit, setProps, toggleKeyframe, setTransition, transitionAll, addEffect, applyFilter,
    runTool, restoreOriginal, addText, addSticker, addToTimeline, generateCaptions, removeCaptions, addRecording,
    setPlaying, setLeftTab, notify,
    setEditRegion, setRegion, addRegion, setHover, applyEdit, setMaskProps, toggleMaskKeyframe,
    placeTrackBox, runTracking, deleteTrack, followOwn, coverObject, setFollow, addFollower,
    removePauses, findBeats, snapToBeats, autoDuck, autoReframe,
  };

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
          selected={selected} tab={leftTab} setTab={setLeftTab} actions={actions} time={time} playing={playing}
        />
        <Preview
          project={project} time={time} setTime={setTime} playing={playing} setPlaying={setPlaying}
          total={total} selectedId={selectedId} setSelectedId={setSelectedId} actions={actions} editRegion={editRegion} hover={hover}
        />
        <Inspector project={project} selected={selected} time={time} actions={actions} editRegion={editRegion} />
      </div>
      <Timeline
        project={project} time={time} setTime={setTime} end={end}
        selectedId={selectedId} setSelectedId={setSelectedId}
        update={update} begin={begin} commit={commit}
        zoom={zoom} setZoom={setZoom}
        onSplit={split} onDelete={del} onDuplicate={duplicate} onAddText={() => addText()}
        onDropMedia={addToTimeline} onFiles={importFiles} playing={playing}
        onTransition={(i) => { setSelectedId(project.tracks.main[i].id); setLeftTab('Transitions'); }}
      />
      {exportOpen && <ExportDialog project={project} onClose={() => setExportOpen(false)} />}
      {task && (
        <div className="task">
          <span>{task.stage || task.label}…</span>
          <div className="progress small"><div style={{ width: `${Math.round((task.progress || 0) * 100)}%` }} /></div>
          <span className="dim">{Math.round((task.progress || 0) * 100)}%</span>
          {task.cancel && <button className="ghost small" onClick={task.cancel}>Cancel</button>}
        </div>
      )}
      {toast && <div className="toast">{toast}</div>}
      {ask && (
        <div className="modal-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget) { ask.resolve(false); setAsk(null); } }}>
          <div className="modal small-modal">
            <p>{ask.message}</p>
            <div className="modal-actions">
              <button className="ghost" onClick={() => { ask.resolve(false); setAsk(null); }}>Cancel</button>
              <button className="primary" onClick={() => { ask.resolve(true); setAsk(null); }}>{ask.ok || 'OK'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
