# ClipForge

A local, offline desktop video editor with CapCut-style transitions, effects, animation, captions and AI tools.
Everything runs on your computer: no account, no uploads, no watermark.
Built from scratch with Electron, React, WebGL2 and FFmpeg.

## Features

**Editing**
- Magnetic main track (reorder, trim, split `S`, duplicate, delete), plus multi-row **overlay** (picture-in-picture), **text** and **audio** tracks
- Speed 0.1x–8x, fades, undo/redo, autosave, save/open projects
- Canvas sizes 16:9, 9:16, 1:1, 4:5, 4:3, 21:9 with **black, colour or blurred** background fill
- Move, scale and rotate any layer directly in the preview (corner handles, rotate knob, centre snapping)

**Transitions (40)**: Mix, Black/White Fade, Flash, Dissolve, Blur, Wipes, Slides, Pushes, Pull In/Out, Circle Open/Close, Box Open, Clock Wipe, Diagonal, Doors, Blinds, Checkerboard, Pixelize, Spin, Squeeze, Glitch, Ripple, Swirl, Heart, Star, Cross Zoom, Shake, RGB Split, Burn. Click the ⧓ marker between two clips, pick one, set its duration, or apply to all.

**Effects (40, stackable, with intensity and speed)**: Zoom In/Out (Ken Burns), Shake, Pulse, Swing, Spin, Zoom Blur, RGB Split, Glitch, Chroma Pulse, TV Static, Scanlines, VHS, Film Grain, Old Film, B&W Flicker, 8-Bit, Halftone, Strobe Flash, Glow, Light Leak, Mirror, Kaleidoscope, Fisheye, Wave, Swirl, Pixelate, Invert, Sepia, Posterize, Duotone, Thermal, Neon Edges, Sketch, Rainbow, Cinema Bars, Split ×4/×9, Snow, Rain.

**Colour**: 16 filter presets plus brightness, contrast, saturation, temperature, tint, hue, highlights, shadows, sharpen, blur and vignette.

**Animation**
- **Keyframes** for position, scale, rotation and opacity on any clip, text or sticker (◆ buttons in the inspector, diamonds on the timeline)
- **In / Out / Loop presets**: fade, pop, zoom, slide, rotate, spin, drop-bounce, blur, flip, typewriter (text); pulse, heartbeat, wiggle, swing, float, blink, shake, rotate, jelly

**Layers**: masks (linear, mirror, circle, rectangle, heart, star; feather, invert), chroma key (green screen) with spill removal, blend modes (screen, multiply, overlay, lighten, darken, add, difference, soft light), opacity.

**Text & stickers**: 8 text presets, any installed font, outline, box, glow, letter spacing; 48 emoji stickers.

**AI (runs locally)**
- **Auto captions** with Whisper (tiny / base / small, 20 languages). Captions land on their own text row, styled and timed.
- **Background removal** for people (MODNet) or any subject (RMBG-1.4): produces a cut-out you can place over any background.
- The first use downloads the model once (40–250 MB) into the app's data folder; afterwards it works offline.

**Pro tools**
- **Speed curves** (speed ramping): Montage, Hero, Bullet, Jump Cut, Flash In, Flash Out or a custom curve you draw; picture and sound follow the curve. **Smooth slow motion** generates in-between frames (desktop).
- **Colour grading**: RGB curves, HSL per colour range, **LUT import** (.cube), and **Retouch** (smooth, brighten and even out skin).
- **Remove pauses**: finds the silences in a talking clip or voiceover and cuts them out.
- **Beat detection** with beat markers on the music, and **snap cuts to the beat**.
- **Auto-ducking**: the music dips automatically wherever someone speaks.
- **Auto reframe**: turns a landscape video into vertical, square or 4:5, keeping the subject in frame (follows a motion track when there is one).
- **Keyframe easing**: linear, smooth, ease in, ease out, bounce, elastic, overshoot, hold.

**Motion tracking**: draw a box around a moving object (Tracking tab), press Track, and ClipForge follows it forwards and backwards through the clip (template matching with scale estimation; hidden frames are detected and held). Then make things stick to it: one-click **blur** or **pixelate** that follows a face or licence plate, a **sticker** that covers it, a **label** above it, the clip's **mask**, any **remove area**, or any text, sticker or overlay ("Follow a tracked object", optionally growing and shrinking with it).

**Masks**: linear, mirror, circle, rectangle, heart, star and a **pen tool** (click up to 24 points in the preview, drag to adjust, double-click to delete). Move, resize and rotate masks directly in the preview, animate them with keyframes, feather and invert them, and make them follow a tracked object.

**Logo & object remover**: draw up to 4 areas per clip (drag and resize them in the preview) to hide a fixed logo, timestamp, burned-in text or small object in footage you own or have rights to. Each area can be filled from its surroundings, blurred, or pixelated, with adjustable edge softness. Areas follow the clip's position, scale and rotation, and look the same in the export.

**Clip tools**: reverse, stabilize (vidstab), freeze frame, extract audio, noise reduction, voice changer (chipmunk, high, deep, monster, robot, echo, hall, telephone, megaphone, underwater), restore original.

**Audio**: music and sound tracks with volume and fades, voiceover recording straight onto the timeline, automatic crossfades under transitions.

**Export**: H.264 or H.265 MP4, 480p to 4K, 24–60 fps, three quality levels, hardware encoding (NVIDIA NVENC, Apple VideoToolbox, Intel Quick Sync, AMD AMF) when your machine supports it.

## Web version

The same editor also runs in a browser (Chrome or Edge). `npm run build` produces `editor/dist/`, a static site:
when there is no desktop main process, `src/renderer/web/webapi.js` stands in for it. Imported files are kept in
the browser's IndexedDB, thumbnails and waveforms are made in the page, motion tracking runs in a Web Worker, and
export uses WebCodecs + mp4-muxer. Features that need FFmpeg or local AI models (reverse, stabilize, noise
reduction, voice changer, auto-captions, background removal, microphone recording) say they are available in the
desktop app.

## Install (desktop app)

The Windows installer is built by GitHub Actions when the **Build ClipForge desktop app** workflow is run from the Actions tab (see `.github/workflows/desktop-build.yml`), and kept for 7 days.
Open the repository's **Actions** tab, choose the latest **Build ClipForge desktop app** run, and download:

| System | File | How to open |
|---|---|---|
| Windows 10/11 | `ClipForge-…-win-x64.exe` (installer) or `…-portable.exe` | Run the installer; it adds a desktop and Start-menu shortcut. Windows SmartScreen may warn because the app isn't code-signed: choose **More info → Run anyway**. |
| macOS | not built automatically | On a Mac, run `npm run dist` (see below) to get a `.dmg`. The first time, right-click the app → **Open** (it isn't notarized by Apple). |
| Linux | not built automatically | Run `npm run dist` on Linux to get an AppImage and a `.deb`. |

To build an installer yourself on your own computer: `cd editor && npm install && npm run dist` (output in `editor/release/`).

## Run it from source

Requires Node.js 18 or newer. `npm install` downloads Electron and a static FFmpeg build (with vidstab and rubberband).

```bash
cd editor
npm install
npm start        # build the UI and launch the app
npm run dev      # development mode with hot reload
npm test         # main-process tests (audio mix, frame decoding, encoder, clip tools, AI plumbing)
npm run dist     # build an installer into release/ (.exe, .dmg or .AppImage)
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
| Esc | Deselect |

## How it works

```
electron/
  main.js          window, dialogs, media:// protocol, IPC for export, tools and AI
  ffmpeg.js        probe, thumbnails, frame-accurate decoders, encoder, clip tools
  audioGraph.js    FFmpeg audio mix of every clip with sound (pure, unit tested)
  ai.js            captions + background removal orchestration
  ai-worker.mjs    Whisper / matting models via transformers.js, off the main thread
src/renderer/
  lib/project.js   data model, layout (transitions overlap clips), split/trim helpers
  lib/animate.js   keyframes and in/out/loop animation presets
  lib/scene.js     which layers are visible at time t, with their transforms (pure)
  lib/gl/          WebGL2 compositor and shaders: layers, effects, transitions, masks, blend modes
  lib/sources.js   preview sources (<video> elements) and export sources (decoded frames)
  lib/exporter.js  frame-by-frame export loop
  components/      React UI
```

**One renderer for preview and export.** The live preview and the exported file are drawn by the same
WebGL2 compositor, so every effect, transition, mask and animation looks identical in both. During
preview the compositor reads from playing `<video>` elements. During export FFmpeg decodes each clip
frame-accurately at the timeline frame rate. The GPU composites each frame and converts it to YUV 4:2:0,
then FFmpeg encodes it together with the audio mix.

Export speed depends on your graphics card: compositing is GPU work. On machines without GPU
acceleration Chromium falls back to software rendering, which is much slower.
