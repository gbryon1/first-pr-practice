// Builds the FFmpeg audio mix for a project: every clip that carries sound is trimmed, retimed,
// faded, delayed to its timeline position and mixed. Pure function, unit tested.

const AUDIO_FMT = 'aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo';

const fmt = (n) => {
  const v = Math.round(n * 1000) / 1000;
  return Object.is(v, -0) ? '0' : String(v);
};

const sc = require('./speedcurve');

const { clipDuration } = sc;

function atempoChain(speed) {
  const parts = [];
  let s = speed;
  while (s > 2) { parts.push('atempo=2'); s /= 2; }
  while (s < 0.5) { parts.push('atempo=0.5'); s /= 0.5; }
  if (Math.abs(s - 1) > 1e-6) parts.push(`atempo=${fmt(s)}`);
  return parts;
}

function maxTransition(main, i) {
  if (i < 0 || i >= main.length - 1) return 0;
  return Math.max(0, Math.min(clipDuration(main[i]), clipDuration(main[i + 1])) / 2 - 0.05);
}

/** Same layout rule as the renderer (src/renderer/lib/project.js): transitions overlap clips. */
function layoutMain(main) {
  let t = 0;
  return main.map((clip, i) => {
    const start = t;
    const end = start + clipDuration(clip);
    const tr = clip.transition && i < main.length - 1 ? Math.min(clip.transition.duration, maxTransition(main, i)) : 0;
    t = end - tr;
    return { clip, start, end, transitionOut: tr };
  });
}

function totalDuration(project) {
  const l = layoutMain(project.tracks.main);
  return l.length ? l[l.length - 1].end : 0;
}

/** Every sound source on the timeline as { mediaId, start, in, out, speed, volume, fadeIn, fadeOut }. */
function audioSources(project) {
  const media = new Map(project.media.map((m) => [m.id, m]));
  const out = [];
  const layout = layoutMain(project.tracks.main);
  layout.forEach((l, i) => {
    const prev = layout[i - 1];
    out.push({
      ...l.clip, start: l.start,
      // Crossfade the sound across a transition.
      fadeIn: Math.max(l.clip.fadeIn || 0, prev ? prev.transitionOut : 0),
      fadeOut: Math.max(l.clip.fadeOut || 0, l.transitionOut),
    });
  });
  for (const c of project.tracks.overlay || []) out.push(c);
  for (const c of project.tracks.audio || []) out.push(c);
  return out.filter((c) => {
    const m = media.get(c.mediaId);
    return m && m.hasAudio && m.type !== 'image' && (c.volume ?? 1) > 0;
  }).map((c) => ({ ...c, path: media.get(c.mediaId).path }));
}

/** FFmpeg expression for a piecewise-linear gain through keys [{ t, v }] (held at the ends). */
function volumeExpr(keys) {
  const k = [...keys].sort((a, b) => a.t - b.t);
  let e = fmt(k[k.length - 1].v);
  for (let j = k.length - 2; j >= 0; j--) {
    const a = k[j];
    const b = k[j + 1];
    const seg = `${fmt(a.v)}+(${fmt(b.v - a.v)})*(t-${fmt(a.t)})/${fmt(Math.max(1e-3, b.t - a.t))}`;
    e = `if(lt(t,${fmt(b.t)}),${seg},${e})`;
  }
  return `if(lt(t,${fmt(k[0].t)}),${fmt(k[0].v)},${e})`;
}

/**
 * @param {object} project
 * @param {number} inputOffset index of the first audio input (inputs before it belong to the caller)
 * @param {number} [total] length of the output; defaults to the main track length
 * @returns {{ inputs: string[][], filter: string, label: string, total: number }}
 */
function buildAudioGraph(project, inputOffset = 0, total = totalDuration(project)) {
  const inputs = [];
  const filters = [];
  const labels = [];
  audioSources(project).forEach((c, i) => {
    if (c.start >= total) return;
    const dur = Math.min(clipDuration(c), total - c.start);
    if (dur <= 0.01) return;
    const idx = inputOffset + inputs.length;
    inputs.push(['-i', c.path]);
    const ms = Math.round(c.start * 1000);
    let src = `[${idx}:a]`;
    let af;
    if (sc.hasCurve(c)) {
      // Speed ramp: mix the clip as short parts, each at the speed that part of the curve plays at.
      const parts = sc.segments(c, 24).filter((g) => g.t0 < dur);
      const split = parts.map((_, j) => `[c${i}_${j}]`).join('');
      filters.push(`[${idx}:a]asplit=${parts.length}${split}`);
      parts.forEach((g, j) => {
        const len = Math.min(g.t1, dur) - g.t0;
        const tempo = Math.max(0.05, (g.s1 - g.s0) / Math.max(1e-6, g.t1 - g.t0));
        filters.push(`[c${i}_${j}]atrim=start=${fmt(g.s0)}:end=${fmt(g.s1)},asetpts=PTS-STARTPTS,${atempoChain(tempo).join(',') || 'anull'},${AUDIO_FMT},apad,atrim=duration=${fmt(len)}[p${i}_${j}]`);
      });
      filters.push(`${parts.map((_, j) => `[p${i}_${j}]`).join('')}concat=n=${parts.length}:v=0:a=1[r${i}]`);
      src = `[r${i}]`;
      af = [`atrim=duration=${fmt(dur)}`, `volume=${fmt(c.volume ?? 1)}`];
    } else {
      af = [
        `atrim=start=${fmt(c.in)}:end=${fmt(c.out)}`, 'asetpts=PTS-STARTPTS',
        ...atempoChain(c.speed || 1),
        `atrim=duration=${fmt(dur)}`,
        `volume=${fmt(c.volume ?? 1)}`,
      ];
    }
    // Volume automation (auto-ducking): piecewise-linear gain over the clip's own time.
    const vk = (c.volumeKeys || []).filter((k) => k.t <= dur + 1e-6);
    if (vk.length) af.push(`volume='${volumeExpr(vk)}':eval=frame`);
    if (c.fadeIn > 0) af.push(`afade=t=in:st=0:d=${fmt(Math.min(c.fadeIn, dur))}`);
    if (c.fadeOut > 0) {
      const d = Math.min(c.fadeOut, dur);
      af.push(`afade=t=out:st=${fmt(Math.max(0, dur - d))}:d=${fmt(d)}`);
    }
    af.push(AUDIO_FMT, `adelay=${ms}|${ms}`);
    filters.push(`${src}${af.join(',')}[s${i}]`);
    labels.push(`[s${i}]`);
  });
  // A silent bed guarantees the output always lasts `total` seconds.
  filters.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${fmt(total)},${AUDIO_FMT}[bed]`);
  filters.push(`[bed]${labels.join('')}amix=inputs=${labels.length + 1}:duration=first:dropout_transition=0:normalize=0,atrim=duration=${fmt(total)}[aout]`);
  return { inputs, filter: filters.join(';'), label: 'aout', total };
}

module.exports = { volumeExpr, buildAudioGraph, atempoChain, layoutMain, totalDuration, clipDuration, audioSources };
