// Turns a ClipForge project into an FFmpeg argument list.
// Pure function: no file system or process access, so it can be unit tested.

const AUDIO_FMT = 'aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo';

const fmt = (n) => {
  const v = Math.round(n * 1000) / 1000;
  return Object.is(v, -0) ? '0' : String(v);
};

const clipDuration = (c) => (c.out - c.in) / (c.speed || 1);

// atempo only accepts 0.5..2 per instance (older builds), so chain instances.
function atempoChain(speed) {
  const parts = [];
  let s = speed;
  while (s > 2) { parts.push('atempo=2'); s /= 2; }
  while (s < 0.5) { parts.push('atempo=0.5'); s /= 0.5; }
  if (Math.abs(s - 1) > 1e-6) parts.push(`atempo=${fmt(s)}`);
  return parts;
}

// Colour adjustments. The preview uses CSS filters with the same parameters.
function colorFilters(adj = {}) {
  const out = [];
  const b = adj.brightness ?? 0;
  const c = adj.contrast ?? 1;
  const s = adj.saturation ?? 1;
  if (b !== 0 || c !== 1 || s !== 1) {
    out.push(`eq=brightness=${fmt(b * 0.5)}:contrast=${fmt(c)}:saturation=${fmt(s)}`);
  }
  if (adj.hue) out.push(`hue=h=${fmt(adj.hue)}`);
  if (adj.blur > 0) out.push(`gblur=sigma=${fmt(adj.blur)}`);
  if (adj.vignette > 0) out.push(`vignette=angle=${fmt(0.2 + adj.vignette * 0.6)}`);
  return out;
}

function fadeFilters(kind, fadeIn, fadeOut, dur, alpha = false) {
  const out = [];
  const pre = kind === 'audio' ? 'afade' : 'fade';
  const a = alpha ? ':alpha=1' : '';
  if (fadeIn > 0) out.push(`${pre}=t=in:st=0:d=${fmt(Math.min(fadeIn, dur))}${a}`);
  if (fadeOut > 0) {
    const d = Math.min(fadeOut, dur);
    out.push(`${pre}=t=out:st=${fmt(Math.max(0, dur - d))}:d=${fmt(d)}${a}`);
  }
  return out;
}

/**
 * @param {object} opts
 * @param {object} opts.project   ClipForge project (see src/renderer/lib/project.js)
 * @param {Array}  opts.overlays  [{ file, start, end, fadeIn, fadeOut }] full-frame RGBA PNGs
 * @param {string} opts.outPath
 * @param {number} [opts.crf]
 * @returns {{ args: string[], duration: number }}
 */
function buildExportArgs({ project, overlays = [], outPath, crf = 20, preset = 'medium' }) {
  const { width: W, height: H, fps } = project.settings;
  const media = new Map(project.media.map((m) => [m.id, m]));
  const main = project.tracks.main;
  if (!main.length) throw new Error('The main track is empty: add a clip before exporting.');

  const inputs = [];
  const filters = [];
  const addInput = (args) => { inputs.push(args); return inputs.length - 1; };

  // 1. Main track: normalise every clip to W x H @ fps, then concatenate.
  let total = 0;
  const pairs = [];
  main.forEach((clip, i) => {
    const m = media.get(clip.mediaId);
    if (!m) throw new Error(`Missing media for clip ${clip.id}`);
    const dur = clipDuration(clip);
    total += dur;

    const vf = [];
    let idx;
    if (m.type === 'image') {
      idx = addInput(['-loop', '1', '-framerate', String(fps), '-t', fmt(dur), '-i', m.path]);
      vf.push('setpts=PTS-STARTPTS');
    } else {
      idx = addInput(['-i', m.path]);
      vf.push(`trim=start=${fmt(clip.in)}:end=${fmt(clip.out)}`,
        `setpts=(PTS-STARTPTS)/${fmt(clip.speed || 1)}`);
    }
    vf.push(
      `scale=${W}:${H}:force_original_aspect_ratio=decrease:force_divisible_by=2`,
      `pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=black`,
      'setsar=1', `fps=${fps}`, 'format=yuv420p',
      ...colorFilters(clip.adjust),
      ...fadeFilters('video', clip.fadeIn, clip.fadeOut, dur),
      `trim=duration=${fmt(dur)}`, 'setpts=PTS-STARTPTS',
    );
    filters.push(`[${idx}:v]${vf.join(',')}[v${i}]`);

    if (m.type === 'video' && m.hasAudio && (clip.volume ?? 1) > 0) {
      const af = [
        `atrim=start=${fmt(clip.in)}:end=${fmt(clip.out)}`, 'asetpts=PTS-STARTPTS',
        ...atempoChain(clip.speed || 1),
        `volume=${fmt(clip.volume ?? 1)}`,
        ...fadeFilters('audio', clip.fadeIn, clip.fadeOut, dur),
        AUDIO_FMT, 'apad', `atrim=duration=${fmt(dur)}`,
      ];
      filters.push(`[${idx}:a]${af.join(',')}[a${i}]`);
    } else {
      filters.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${fmt(dur)},${AUDIO_FMT}[a${i}]`);
    }
    pairs.push(`[v${i}][a${i}]`);
  });
  filters.push(`${pairs.join('')}concat=n=${main.length}:v=1:a=1[vcat][acat]`);

  // 2. Text / sticker overlays: pre-rendered transparent PNGs, timed with enable=.
  let vLabel = 'vcat';
  overlays.forEach((ov, i) => {
    if (ov.start >= total) return;
    const end = Math.min(ov.end, total);
    const dur = end - ov.start;
    const idx = addInput(['-loop', '1', '-framerate', String(fps), '-t', fmt(dur), '-i', ov.file]);
    const tf = ['format=rgba', `setpts=PTS-STARTPTS+${fmt(ov.start)}/TB`,
      ...fadeFilters('video', ov.fadeIn, ov.fadeOut, dur, true)
        .map((f) => f.replace(/st=([\d.]+)/, (_, s) => `st=${fmt(Number(s) + ov.start)}`))];
    filters.push(`[${idx}:v]${tf.join(',')}[t${i}]`);
    const next = `vo${i}`;
    filters.push(`[${vLabel}][t${i}]overlay=0:0:enable='between(t,${fmt(ov.start)},${fmt(end)})':eof_action=pass[${next}]`);
    vLabel = next;
  });

  // 3. Audio track: music / voiceover / sound effects, mixed over the main audio.
  const extra = [];
  (project.tracks.audio || []).forEach((clip, i) => {
    const m = media.get(clip.mediaId);
    if (!m || !m.hasAudio || clip.start >= total || (clip.volume ?? 1) <= 0) return;
    const dur = Math.min(clipDuration(clip), total - clip.start);
    const idx = addInput(['-i', m.path]);
    const ms = Math.round(clip.start * 1000);
    const af = [
      `atrim=start=${fmt(clip.in)}:end=${fmt(clip.out)}`, 'asetpts=PTS-STARTPTS',
      ...atempoChain(clip.speed || 1),
      `atrim=duration=${fmt(dur)}`,
      `volume=${fmt(clip.volume ?? 1)}`,
      ...fadeFilters('audio', clip.fadeIn, clip.fadeOut, dur),
      AUDIO_FMT, `adelay=${ms}|${ms}`,
    ];
    filters.push(`[${idx}:a]${af.join(',')}[x${i}]`);
    extra.push(`[x${i}]`);
  });
  let aLabel = 'acat';
  if (extra.length) {
    filters.push(`[acat]${extra.join('')}amix=inputs=${extra.length + 1}:duration=first:dropout_transition=0:normalize=0,atrim=duration=${fmt(total)}[amix]`);
    aLabel = 'amix';
  }

  const args = [
    '-hide_banner', '-y',
    ...inputs.flat(),
    '-filter_complex', filters.join(';'),
    '-map', `[${vLabel}]`, '-map', `[${aLabel}]`,
    '-c:v', 'libx264', '-preset', preset, '-crf', String(crf), '-pix_fmt', 'yuv420p',
    '-r', String(fps),
    '-c:a', 'aac', '-b:a', '192k',
    '-movflags', '+faststart',
    '-t', fmt(total),
    '-progress', 'pipe:1', '-nostats',
    outPath,
  ];
  return { args, duration: total };
}

module.exports = { buildExportArgs, atempoChain, colorFilters, clipDuration };
