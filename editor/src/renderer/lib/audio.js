// Audio analysis for the smart tools: pauses (silence), beats and tempo, and auto-ducking curves.
// Pure functions on mono Float32 PCM.

/** Loudness in dBFS per hop. */
export function envelope(pcm, rate, hop = 0.02) {
  const n = Math.max(1, Math.round(rate * hop));
  const out = new Float32Array(Math.ceil(pcm.length / n));
  for (let i = 0; i < out.length; i++) {
    let s = 0;
    const a = i * n;
    const b = Math.min(pcm.length, a + n);
    for (let j = a; j < b; j++) s += pcm[j] * pcm[j];
    out[i] = 10 * Math.log10(s / Math.max(1, b - a) + 1e-12);
  }
  return out;
}

/**
 * Parts of the audio with sound in them, as [[start, end], ...] in seconds from the start of `pcm`.
 * Quiet stretches of at least `minSilence` seconds, more than `below` dB under the loudest part, are left out,
 * keeping `pad` seconds on each side so words are not clipped.
 */
export function findSpeech(pcm, rate, { below = 32, minSilence = 0.5, pad = 0.12, hop = 0.02 } = {}) {
  const env = envelope(pcm, rate, hop);
  if (!env.length) return [];
  const sorted = Array.from(env).sort((a, b) => a - b);
  const loud = sorted[Math.floor(sorted.length * 0.98)];
  const thr = Math.max(loud - below, -60);
  const dur = pcm.length / rate;
  const silences = [];
  let start = -1;
  for (let i = 0; i <= env.length; i++) {
    const quiet = i < env.length && env[i] < thr;
    if (quiet && start < 0) start = i;
    if (!quiet && start >= 0) {
      const a = start * hop;
      const b = Math.min(dur, i * hop);
      if (b - a >= minSilence) silences.push([a, b]);
      start = -1;
    }
  }
  const keep = [];
  let cursor = 0;
  for (const [a, b] of silences) {
    const s0 = a === 0 ? 0 : a + pad;
    const s1 = b >= dur - 1e-6 ? dur : b - pad;
    if (s1 - s0 < 0.05) continue;
    if (s0 > cursor + 0.02) keep.push([cursor, s0]);
    cursor = s1;
  }
  if (dur - cursor > 0.02) keep.push([cursor, dur]);
  return keep;
}

/** Beat tracking: onset strength from rising energy, tempo by autocorrelation, beat grid locked to the onsets. */
export function detectBeats(pcm, rate) {
  const hopN = Math.round(rate * 0.0116); // ~11.6 ms
  const frames = Math.floor(pcm.length / hopN);
  if (frames < 64) return { bpm: 0, beats: [] };
  const energy = new Float32Array(frames);
  let prev = 0;
  for (let i = 0; i < frames; i++) {
    let s = 0;
    for (let j = i * hopN; j < (i + 1) * hopN; j++) { const d = pcm[j] - prev; prev = pcm[j]; s += d * d; }
    energy[i] = Math.log(1e-9 + s);
  }
  const onset = new Float32Array(frames);
  for (let i = 1; i < frames; i++) onset[i] = Math.max(0, energy[i] - energy[i - 1]);
  // remove the slow trend so only accents remain
  const w = 20;
  const flux = new Float32Array(frames);
  let acc = 0;
  for (let i = 0; i < frames; i++) {
    acc += onset[i] - (i >= w ? onset[i - w] : 0);
    flux[i] = Math.max(0, onset[i] - acc / Math.min(i + 1, w));
  }
  const fps = rate / hopN;
  const lagMin = Math.floor((60 / 190) * fps);
  const lagMax = Math.ceil((60 / 60) * fps);
  const ac = (lag) => { let s = 0; for (let i = lag; i < frames; i++) s += flux[i] * flux[i - lag]; return s; };
  let best = 0;
  let bestLag = Math.round((60 / 120) * fps);
  for (let lag = lagMin; lag <= lagMax; lag++) {
    const bpm = (60 * fps) / lag;
    const s = ac(lag) * Math.exp(-0.5 * (Math.log2(bpm / 120) / 1.2) ** 2); // prefer common tempos
    if (s > best) { best = s; bestLag = lag; }
  }
  // Finer than one hop: fit a parabola through the autocorrelation peak, then refine against the whole track
  // by comb-filter search, so a small tempo error doesn't add up over a long song.
  const a0 = ac(bestLag - 1);
  const a1 = ac(bestLag);
  const a2 = ac(bestLag + 1);
  let period = bestLag + (a0 - 2 * a1 + a2 < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a0 - a2)) / (a0 - 2 * a1 + a2))) : 0);
  const comb = (P, ph) => { let s = 0; for (let x = ph; x < frames - 1; x += P) { const i = Math.round(x); s += flux[i] + 0.5 * (flux[i - 1] || 0) + 0.5 * (flux[i + 1] || 0); } return s; };
  let bestSum = -1;
  let bestPhase = 0;
  for (let dp = -0.3; dp <= 0.3001; dp += 0.02) {
    const P = period + dp;
    for (let ph = 0; ph < P; ph += 0.5) {
      const s = comb(P, ph);
      if (s > bestSum) { bestSum = s; bestPhase = ph; best = P; }
    }
  }
  period = best;
  const beats = [];
  for (let x = bestPhase; x < frames; x += period) {
    // nudge each beat onto the strongest onset within +-2 hops
    const i = Math.round(x);
    let k = i;
    for (let j = Math.max(0, i - 2); j <= Math.min(frames - 1, i + 2); j++) if (flux[j] > flux[k]) k = j;
    beats.push(Math.round((k / fps) * 1000) / 1000);
  }
  return { bpm: Math.round(((60 * fps) / period) * 10) / 10, beats };
}

/** Merges overlapping [a, b] ranges. */
export function unionRanges(ranges) {
  const r = [...ranges].sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const x of r) {
    if (out.length && x[0] <= out[out.length - 1][1]) out[out.length - 1][1] = Math.max(out[out.length - 1][1], x[1]);
    else out.push([...x]);
  }
  return out;
}

/**
 * Volume keys for a music clip so it dips to `level` while speech plays.
 * speech: timeline ranges; clip spans [start, start + dur]. Keys are clip-local [{ t, v }].
 */
export function duckKeys(speech, start, dur, { level = 0.25, attack = 0.25, release = 0.5 } = {}) {
  const keys = [{ t: 0, v: 1 }];
  for (const [a0, b0] of unionRanges(speech.map(([a, b]) => [a - attack, b + release]))) {
    const a = a0 - start;
    const b = b0 - start;
    if (b <= 0 || a >= dur) continue;
    const ia = Math.max(0, a);
    const ib = Math.min(dur, b);
    keys.push({ t: ia, v: 1 }, { t: Math.min(ib, ia + attack), v: level }, { t: Math.max(ia + attack, ib - release), v: level }, { t: ib, v: 1 });
  }
  keys.push({ t: dur, v: 1 });
  const sorted = keys.sort((x, y) => x.t - y.t);
  return sorted.filter((k, i) => i === 0 || k.t > sorted[i - 1].t + 1e-4 || k.v !== sorted[i - 1].v);
}
