import React from 'react';
import { ASPECTS } from '../lib/project.js';

export default function TopBar({
  project, update, setAspect, undo, redo, canUndo, canRedo, onNew, onOpen, onSave, onExport, canExport,
}) {
  const bg = project.settings.background || 'black';
  const bgKind = bg.startsWith('#') ? 'color' : bg;
  return (
    <header className="topbar">
      <div className="brand"><span className="logo">◆</span> ClipForge</div>
      <div className="group">
        <button className="ghost" onClick={onNew} title="New project">New</button>
        <button className="ghost" onClick={onOpen} title="Open project">Open</button>
        <button className="ghost" onClick={onSave} title="Save (Ctrl+S)">Save</button>
      </div>
      <div className="group">
        <button className="ghost icon" onClick={undo} disabled={!canUndo} title="Undo (Ctrl+Z)">↶</button>
        <button className="ghost icon" onClick={redo} disabled={!canRedo} title="Redo (Ctrl+Shift+Z)">↷</button>
      </div>
      <input
        className="project-name"
        value={project.name}
        onChange={(e) => update((p) => { p.name = e.target.value; })}
        spellCheck={false}
      />
      <div className="spacer" />
      <label className="aspect">
        Background
        <select
          value={bgKind}
          onChange={(e) => update((p) => { p.settings.background = e.target.value === 'color' ? '#1e293b' : e.target.value; })}
        >
          <option value="black">Black</option>
          <option value="blur">Blur</option>
          <option value="color">Colour</option>
        </select>
        {bgKind === 'color' && (
          <input type="color" className="swatch" value={bg} onChange={(e) => update((p) => { p.settings.background = e.target.value; })} />
        )}
      </label>
      <label className="aspect">
        Canvas
        <select value={project.settings.aspect} onChange={(e) => setAspect(e.target.value)}>
          {Object.entries(ASPECTS).map(([k, a]) => <option key={k} value={k}>{a.label}</option>)}
        </select>
      </label>
      <button className="primary" onClick={onExport} disabled={!canExport}>Export</button>
    </header>
  );
}
