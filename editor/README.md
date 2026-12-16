# ClipForge

A local, offline desktop video editor. Everything runs on your computer: no accounts, no uploads, no watermark.
Built from scratch on Electron, React and FFmpeg.

## Features (v0.1)

- **Import** video, photos and audio (button or drag-and-drop from your file manager). Thumbnails, timeline filmstrips and waveforms are generated locally.
- **Magnetic main track**: drag clips to reorder, drag clip edges to trim, split at the playhead (`S`), duplicate, delete.
- **Text layers** with presets (Title, Subtitle, Neon, Label): font, size, weight, fill/outline/box/glow colours, alignment, fade in/out. Drag the text directly in the preview to position it.
- **Audio track** for music and voiceover: trim, move, volume, fades. Mixed under the main clips' own audio.
- **Speed** from 0.1x to 8x, with pitch-preserving audio.
- **Filters and adjustments**: Vivid, Mono, Noir, Faded, Warm, Cool, Dreamy, Cinematic presets, plus brightness, contrast, saturation, hue, blur and vignette sliders.
- **Fades** (to/from black) on every clip.
- **Canvas sizes**: 16:9, 9:16 (Shorts / Reels / TikTok), 1:1, 4:5, 4:3. Footage is letterboxed automatically.
- **Export** H.264 MP4 at 720p / 1080p / 1440p / 4K, 24 to 60 fps, three quality levels, with progress and cancel.
- Undo/redo, autosave, and save/open projects as `.json`.

## Run it

Requires Node.js 18 or newer. FFmpeg is downloaded automatically by `npm install` (via `ffmpeg-static`), so nothing else is needed.

```bash
cd editor
npm install
npm start        # build the UI and launch the app
npm run dev      # development mode with hot reload
npm test         # export-engine tests (uses the bundled FFmpeg)
npm run dist     # build an installer for your OS into release/ (.exe, .dmg or .AppImage)
```

## Keyboard shortcuts

| Key | Action |
|---|---|
| Space | Play / pause |
| S or Ctrl+B | Split at playhead |
| Delete / Backspace | Delete selected clip |
| Ctrl+D | Duplicate |
| Ctrl+Z / Ctrl+Shift+Z | Undo / redo |
| Ctrl+S | Save project |
| ← / → | Step one frame (Shift: one second) |
| Home / End | Jump to start / end |
| Ctrl + mouse wheel | Zoom timeline |

## How it works

```
electron/main.js         window, file dialogs, media:// protocol (streams local files to the preview)
electron/ffmpeg.js       probe, thumbnails, filmstrips, waveforms, export runner with progress
electron/exportGraph.js  turns a project into one FFmpeg filter_complex command (pure, unit tested)
src/renderer/            React UI: media bin, preview, timeline, inspector, export dialog
  lib/project.js         project data model, split/trim helpers, filter presets
  lib/draw.js            canvas drawing shared by preview AND export (text layers)
```

**Preview vs export.** The preview plays your source files with `<video>` elements drawn onto a canvas, with CSS filters for colour adjustments. Export builds a single FFmpeg command that trims, retimes, scales, colour-grades, fades and concatenates every clip, overlays text, and mixes the audio. Text is drawn by the same canvas code in both cases: for export each text layer is rendered to a transparent PNG at output resolution and overlaid by FFmpeg. What you see is what you get, with any font installed on your system.

## Roadmap ideas

- Transitions between clips (cross-dissolve, slide, wipe) via FFmpeg `xfade`
- Auto-captions with a local Whisper model (whisper.cpp)
- Picture-in-picture / overlay video track, stickers
- Keyframe animation for position, scale and opacity
- Background removal, stabilisation, noise reduction
- Hardware-accelerated encoding (NVENC / VideoToolbox / QSV)
