// FFmpeg / FFprobe helpers that run in the Electron main process.
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { buildAudioGraph } = require('./audioGraph');

// Inside a packaged app the binaries live in app.asar.unpacked.
const unpacked = (p) => (p ? p.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`) : p);

function binPath(name) {
  const env = process.env[`CLIPFORGE_${name.toUpperCase()}`];
  if (env) return env;
  try {
    const p = name === 'ffmpeg' ? require('ffmpeg-static') : require('ffprobe-static').path;
    if (p) return unpacked(p);
  } catch { /* fall back to PATH */ }
  return name;
}

const FFMPEG = binPath('ffmpeg');
const FFPROBE = binPath('ffprobe');

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif']);
const AUDIO_EXT = new Set(['.mp3', '.wav', '.aac', '.m4a', '.ogg', '.flac', '.opus', '.weba']);
const VIDEO_EXT = new Set(['.mp4', '.mov', '.m4v', '.mkv', '.webm', '.avi']);
const MEDIA_EXT = new Set([...IMAGE_EXT, ...AUDIO_EXT, ...VIDEO_EXT]);

let workDir = path.join(os.tmpdir(), 'clipforge');
/** Where derived media (reversed, stabilised, ...) is cached. Set from main.js to the app's data folder. */
function setWorkDir(dir) { workDir = dir; }
function derivedDir() {
  const d = path.join(workDir, 'derived');
  fs.mkdirSync(d, { recursive: true });
  return d;
}

function run(bin, args, { encoding = 'utf8', cwd } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { windowsHide: true, cwd });
    const out = [];
    let err = '';
    p.stdout.on('data', (d) => out.push(d));
    p.stderr.on('data', (d) => { err = (err + d.toString()).slice(-6000); });
    p.on('error', reject);
    p.on('close', (code) => {
      const buf = Buffer.concat(out);
      if (code === 0) resolve(encoding ? buf.toString(encoding) : buf);
      else reject(new Error(`${path.basename(bin)} exited with ${code}: ${err.slice(-800)}`));
    });
  });
}

/** Runs FFmpeg reporting 0..1 progress against an expected output duration. */
function runFfmpeg(args, { duration = 0, onProgress, cwd } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(FFMPEG, ['-hide_banner', '-y', '-progress', 'pipe:1', '-nostats', ...args], { windowsHide: true, cwd });
    let err = '';
    p.stdout.on('data', (d) => {
      const m = /out_time_(?:us|ms)=(\d+)/g;
      let x;
      let last = null;
      while ((x = m.exec(d.toString()))) last = Number(x[1]);
      if (last !== null && duration > 0 && onProgress) onProgress(Math.min(1, last / 1e6 / duration));
    });
    p.stderr.on('data', (d) => { err = (err + d.toString()).slice(-6000); });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`FFmpeg failed (${code}): ${err.slice(-1200)}`))));
  });
}

// ------------------------------------------------------------------ import
async function probeMedia(file) {
  const ext = path.extname(file).toLowerCase();
  const json = JSON.parse(await run(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]));
  const streams = json.streams || [];
  const v = streams.find((s) => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
  const a = streams.find((s) => s.codec_type === 'audio');
  let type = 'video';
  if (IMAGE_EXT.has(ext)) type = 'image';
  else if (!v && a) type = 'audio';
  else if (!v) throw new Error('No video or audio stream found');

  let width = v ? v.width : 0;
  let height = v ? v.height : 0;
  const rot = Number((v && v.tags && v.tags.rotate) ||
    (v && v.side_data_list && (v.side_data_list.find((d) => d.rotation !== undefined) || {}).rotation) || 0);
  if (Math.abs(rot) % 180 === 90) [width, height] = [height, width];
  const [fn, fd] = String((v && v.avg_frame_rate) || "30/1").split("/").map(Number);
  const fps = fd ? fn / fd : 30;
  const duration = type === 'image' ? 5 : Number(json.format.duration || (v && v.duration) || (a && a.duration) || 0);
  return { path: file, name: path.basename(file), type, duration, width, height, fps, hasAudio: Boolean(a) && type !== 'image' };
}

async function thumbnail(file, info) {
  if (info.type === 'audio') {
    const png = await run(FFMPEG, ['-v', 'error', '-i', file, '-filter_complex',
      'aformat=channel_layouts=mono,showwavespic=s=1200x120:colors=#5eead4', '-frames:v', '1',
      '-f', 'image2pipe', '-c:v', 'png', 'pipe:1'], { encoding: null });
    return { thumb: null, wave: `data:image/png;base64,${png.toString('base64')}` };
  }
  const at = info.type === 'image' ? 0 : Math.min(1, info.duration / 2);
  const jpg = await run(FFMPEG, ['-v', 'error', '-ss', String(at), '-i', file, '-frames:v', '1',
    '-vf', 'scale=320:-2', '-f', 'image2pipe', '-c:v', 'mjpeg', 'pipe:1'], { encoding: null });
  const result = { thumb: `data:image/jpeg;base64,${jpg.toString('base64')}` };
  if (info.type === 'video') {
    const n = 12;
    const strip = await run(FFMPEG, ['-v', 'error', '-i', file, '-vf',
      `fps=${n}/${Math.max(info.duration, 0.1)},scale=-2:72,tile=${n}x1`, '-frames:v', '1',
      '-f', 'image2pipe', '-c:v', 'mjpeg', 'pipe:1'], { encoding: null }).catch(() => null);
    if (strip) result.strip = `data:image/jpeg;base64,${strip.toString('base64')}`;
    if (info.hasAudio) {
      const png = await run(FFMPEG, ['-v', 'error', '-i', file, '-filter_complex',
        'aformat=channel_layouts=mono,showwavespic=s=1200x60:colors=#5eead4', '-frames:v', '1',
        '-f', 'image2pipe', '-c:v', 'png', 'pipe:1'], { encoding: null }).catch(() => null);
      if (png) result.wave = `data:image/png;base64,${png.toString('base64')}`;
    }
  }
  return result;
}

async function importFile(file) {
  const info = await probeMedia(file);
  const pics = await thumbnail(file, info).catch(() => ({}));
  return { ...info, ...pics };
}

// ------------------------------------------------------------------ frame-accurate decoding for export
/** Decodes one clip to raw RGBA frames at the timeline frame rate; frame k = clip-local time k / fps. */
class FrameReader {
  constructor({ path: file, in: tin, out: tout, speed = 1, fps, width, height, gray = false }) {
    this.size = width * height * 4;
    this.width = width;
    this.height = height;
    this.chunks = [];
    this.len = 0;
    this.ended = false;
    this.index = -1;
    this.last = null;
    this.waiter = null;
    const vf = [`setpts=(PTS-STARTPTS)/${speed}`, `fps=${fps}`, `scale=${width}:${height}:flags=bicubic`];
    if (gray) vf.push('format=gray');
    vf.push('format=rgba');
    this.proc = spawn(FFMPEG, ['-v', 'error', '-ss', String(tin), '-i', file, '-t', String(Math.max(0.01, tout - tin)),
      '-an', '-sn', '-vf', vf.join(','), '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'], { windowsHide: true });
    this.proc.stdout.on('data', (d) => {
      this.chunks.push(d);
      this.len += d.length;
      if (this.len > this.size * 4) this.proc.stdout.pause();
      this.wake();
    });
    this.proc.stdout.on('end', () => { this.ended = true; this.wake(); });
    this.proc.on('error', () => { this.ended = true; this.wake(); });
    this.proc.stderr.on('data', () => {});
  }

  wake() { if (this.waiter) { const w = this.waiter; this.waiter = null; w(); } }

  take(n) {
    const out = Buffer.allocUnsafe(n);
    let off = 0;
    while (off < n) {
      const c = this.chunks[0];
      const k = Math.min(c.length, n - off);
      c.copy(out, off, 0, k);
      off += k;
      if (k === c.length) this.chunks.shift();
      else this.chunks[0] = c.subarray(k);
    }
    this.len -= n;
    if (this.len < this.size * 2) this.proc.stdout.resume();
    return out;
  }

  async next() {
    while (this.len < this.size && !this.ended) {
      this.proc.stdout.resume();
      await new Promise((r) => { this.waiter = r; });
    }
    if (this.len < this.size) return null;
    return this.take(this.size);
  }

  /** Frame k (monotonic). Past the end of the source, repeats the last frame. */
  async frameAt(k) {
    while (this.index < k) {
      const f = await this.next();
      if (!f) break;
      this.last = f;
      this.index += 1;
    }
    return this.last;
  }

  close() { try { this.proc.kill('SIGKILL'); } catch { /* already gone */ } }
}

// ------------------------------------------------------------------ encoders
const HW = {
  nvenc: { h264: 'h264_nvenc', hevc: 'hevc_nvenc', label: 'NVIDIA NVENC' },
  videotoolbox: { h264: 'h264_videotoolbox', hevc: 'hevc_videotoolbox', label: 'Apple VideoToolbox' },
  qsv: { h264: 'h264_qsv', hevc: 'hevc_qsv', label: 'Intel Quick Sync' },
  amf: { h264: 'h264_amf', hevc: 'hevc_amf', label: 'AMD AMF' },
};

let encoderCache = null;
/** Hardware encoders that are compiled in AND actually work on this machine. */
async function detectEncoders() {
  if (encoderCache) return encoderCache;
  const list = await run(FFMPEG, ['-hide_banner', '-encoders']).catch(() => '');
  const result = [{ id: 'none', label: 'Software (best quality)' }];
  for (const [id, e] of Object.entries(HW)) {
    if (!list.includes(e.h264)) continue;
    const ok = await run(FFMPEG, ['-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=256x256:d=0.1',
      '-frames:v', '2', '-c:v', e.h264, '-f', 'null', '-']).then(() => true, () => false);
    if (ok) result.push({ id, label: e.label, hevc: list.includes(e.hevc) });
  }
  encoderCache = result;
  return result;
}

function videoCodecArgs({ codec = 'h264', hw = 'none', crf = 20, preset = 'medium' }) {
  const hevc = codec === 'hevc';
  const tag = hevc ? ['-tag:v', 'hvc1'] : [];
  switch (hw) {
    case 'nvenc': return ['-c:v', HW.nvenc[codec], '-preset', 'p5', '-rc', 'vbr', '-cq', String(crf + 2), '-b:v', '0', ...tag];
    case 'videotoolbox': return ['-c:v', HW.videotoolbox[codec], '-q:v', String(Math.round(Math.max(20, 100 - crf * 2.2))), '-allow_sw', '1', ...tag];
    case 'qsv': return ['-c:v', HW.qsv[codec], '-global_quality', String(crf + 2), '-preset', 'medium', ...tag];
    case 'amf': return ['-c:v', HW.amf[codec], '-rc', 'cqp', '-qp_i', String(crf), '-qp_p', String(crf + 2), '-quality', 'balanced', ...tag];
    default: return hevc
      ? ['-c:v', 'libx265', '-preset', preset, '-crf', String(crf + 3), ...tag]
      : ['-c:v', 'libx264', '-preset', preset, '-crf', String(crf)];
  }
}

/**
 * Starts the final encoder: raw RGBA frames on stdin + the project's audio mix.
 * Returns { write(buf), finish(), cancel() }.
 */
function startEncoder({ project, width, height, fps, total, outPath, codec, hw, crf, preset, pixFmt = 'rgba' }) {
  const audio = buildAudioGraph(project, 1, total);
  // yuv420p frames arrive already converted (BT.709, limited range) by the renderer's GPU.
  const vf = pixFmt === 'yuv420p'
    ? 'setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709'
    : 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p';
  const filter = `[0:v]${vf}[vout];${audio.filter}`;
  const args = [
    '-hide_banner', '-y',
    '-f', 'rawvideo', '-pix_fmt', pixFmt, '-s', `${width}x${height}`, '-r', String(fps), '-i', 'pipe:0',
    ...audio.inputs.flat(),
    '-filter_complex', filter,
    '-map', '[vout]', '-map', `[${audio.label}]`,
    ...videoCodecArgs({ codec, hw, crf, preset }),
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
    '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart',
    '-t', String(total),
    outPath,
  ];
  const p = spawn(FFMPEG, args, { windowsHide: true });
  let log = '';
  let failed = null;
  p.stderr.on('data', (d) => { log = (log + d.toString()).slice(-6000); });
  p.stdin.on('error', (e) => { failed = failed || e; });
  const done = new Promise((resolve, reject) => {
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`Encoder failed (${code}):\n${log.slice(-1500)}`))));
  });
  done.catch(() => {});
  return {
    args,
    write(buf) {
      if (failed) return Promise.reject(new Error(`Encoder stopped: ${log.slice(-800) || failed.message}`));
      if (p.stdin.write(buf)) return Promise.resolve();
      return new Promise((r) => p.stdin.once('drain', r));
    },
    finish() { p.stdin.end(); return done; },
    cancel() { try { p.kill('SIGKILL'); } catch { /* gone */ } },
  };
}

/** Renders just the project's audio mix (for transcription) as 16 kHz mono float PCM. */
async function renderAudioMix(project, total) {
  const audio = buildAudioGraph(project, 0, total);
  const pcm = await run(FFMPEG, ['-v', 'error', ...audio.inputs.flat(), '-filter_complex', audio.filter,
    '-map', `[${audio.label}]`, '-ac', '1', '-ar', '16000', '-f', 'f32le', 'pipe:1'], { encoding: null });
  return new Float32Array(pcm.buffer, pcm.byteOffset, Math.floor(pcm.length / 4));
}

// ------------------------------------------------------------------ derived media (clip tools)
function cacheName(file, op, ext) {
  const st = fs.statSync(file);
  const h = crypto.createHash('sha1').update(`${file}|${st.size}|${st.mtimeMs}|${op}`).digest('hex').slice(0, 16);
  return path.join(derivedDir(), `${path.parse(file).name}.${op.replace(/[^a-z0-9]+/gi, '-')}.${h}${ext}`);
}

const ENC = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-pix_fmt', 'yuv420p'];

/** Video codec args for ops that only change the audio: copy when the container allows it. */
function keepVideo(file) {
  return ['.mp4', '.mov', '.m4v'].includes(path.extname(file).toLowerCase()) ? ['-c:v', 'copy'] : ENC;
}

async function cached(out, make) {
  if (fs.existsSync(out)) return out;
  const tmp = `${out}.part${path.extname(out)}`;
  await make(tmp);
  fs.renameSync(tmp, out);
  return out;
}

async function reverseMedia(info, onProgress) {
  const isAudio = info.type === 'audio';
  const out = cacheName(info.path, 'reverse', isAudio ? '.m4a' : '.mp4');
  return cached(out, async (tmp) => {
    // Reverse in 8 s chunks to keep memory bounded, then join the chunks in reverse order.
    const dir = fs.mkdtempSync(path.join(derivedDir(), 'rev-'));
    try {
      const n = Math.max(1, Math.ceil(info.duration / 8));
      const parts = [];
      for (let i = 0; i < n; i++) {
        const part = path.join(dir, `p${i}${isAudio ? '.m4a' : '.mp4'}`);
        const filters = isAudio ? ['-af', 'areverse'] : ['-vf', 'reverse', ...(info.hasAudio ? ['-af', 'areverse'] : [])];
        await runFfmpeg(['-ss', String(i * 8), '-t', '8', '-i', info.path, ...filters,
          ...(isAudio ? ['-vn'] : ENC), '-c:a', 'aac', '-b:a', '192k', part]);
        parts.unshift(`file '${part.replace(/'/g, "'\\''")}'`);
        if (onProgress) onProgress((i + 1) / (n + 1));
      }
      const list = path.join(dir, 'list.txt');
      fs.writeFileSync(list, parts.join('\n'));
      await runFfmpeg(['-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', tmp]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

let filterCache = null;
/** Names of the filters this FFmpeg build has (builds differ between Windows, macOS and Linux). */
async function availableFilters() {
  if (!filterCache) {
    const list = await run(FFMPEG, ['-hide_banner', '-filters']).catch(() => '');
    filterCache = new Set([...list.matchAll(/^\s*[.A-Z|]{3}\s+(\w+)/gm)].map((m) => m[1]));
  }
  return filterCache;
}
const hasFilter = async (name) => (await availableFilters()).has(name);

async function stabilizeMedia(info, strength = 0.5, onProgress) {
  const out = cacheName(info.path, `stab${Math.round(strength * 10)}`, '.mp4');
  if (!(await hasFilter('vidstabdetect'))) {
    // Fallback: FFmpeg's built-in single-pass stabiliser.
    const r = 16 * Math.round(1 + strength * 3); // deshake needs a multiple of 16, at most 64
    return cached(out, (tmp) => runFfmpeg(['-i', info.path, '-vf', `deshake=rx=${r}:ry=${r}:edge=mirror`,
      ...ENC, '-c:a', 'aac', '-b:a', '192k', tmp], { duration: info.duration, onProgress }));
  }
  return cached(out, async (tmp) => {
    const dir = fs.mkdtempSync(path.join(derivedDir(), 'stab-'));
    try {
      const shaky = Math.round(4 + strength * 6);
      const smooth = Math.round(10 + strength * 30);
      await runFfmpeg(['-i', info.path, '-vf', `vidstabdetect=shakiness=${shaky}:accuracy=15:result=t.trf`, '-f', 'null', '-'],
        { cwd: dir, duration: info.duration, onProgress: (p) => onProgress && onProgress(p * 0.5) });
      await runFfmpeg(['-i', info.path, '-vf', `vidstabtransform=input=t.trf:smoothing=${smooth}:zoom=3:optzoom=0,unsharp=5:5:0.5`,
        ...ENC, '-c:a', 'aac', '-b:a', '192k', tmp],
      { cwd: dir, duration: info.duration, onProgress: (p) => onProgress && onProgress(0.5 + p * 0.5) });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

const VOICES = {
  chipmunk: 'rubberband=pitch=1.6:formant=shifted',
  high: 'rubberband=pitch=1.25',
  deep: 'rubberband=pitch=0.72',
  monster: 'rubberband=pitch=0.55,aecho=0.8:0.7:30:0.3',
  robot: "afftfilt=real='hypot(re,im)*sin(0)':imag='hypot(re,im)*cos(0)':win_size=512:overlap=0.75,volume=1.6",
  echo: 'aecho=0.8:0.88:220:0.45',
  hall: 'aecho=0.8:0.9:500|900|1500:0.35|0.25|0.15',
  telephone: 'highpass=f=400,lowpass=f=3200,acompressor=threshold=0.1:ratio=6,volume=1.6',
  megaphone: 'highpass=f=600,lowpass=f=4000,acrusher=bits=10:mix=0.3,volume=2',
  underwater: 'lowpass=f=500,aecho=0.6:0.6:60:0.4,volume=1.4',
};

/** Audio processing (noise reduction, voice effects); the picture is kept. */
async function processAudio(info, op, onProgress) {
  let af;
  if (op === 'denoise') af = 'highpass=f=70,afftdn=nf=-28:tn=1,anlmdn=s=4';
  else if (op.startsWith('voice:')) af = VOICES[op.slice(6)];
  if (!af) throw new Error(`Unknown audio effect ${op}`);
  if (af.includes('rubberband') && !(await hasFilter('rubberband'))) {
    // Fallback pitch shift without rubberband: resample, then restore the speed.
    af = af.replace(/rubberband=pitch=([\d.]+)(:formant=\w+)?/, (_, k) =>
      `asetrate=48000*${k},aresample=48000,atempo=${(1 / Number(k)).toFixed(4)}`);
  }
  if (af.includes('afftfilt') && !(await hasFilter('afftfilt'))) af = 'aecho=0.8:0.88:6:0.4,aecho=0.8:0.88:12:0.3,volume=1.4';
  const isAudio = info.type === 'audio';
  const out = cacheName(info.path, op, isAudio ? '.m4a' : '.mp4');
  return cached(out, (tmp) => runFfmpeg(['-i', info.path, ...(isAudio ? ['-vn'] : keepVideo(info.path)),
    '-af', af, '-c:a', 'aac', '-b:a', '192k', '-t', String(info.duration), tmp], { duration: info.duration, onProgress }));
}

/** Motion-interpolated copy with 4x the frames, so slowed-down clips play smoothly. */
async function smoothSlow(info, onProgress) {
  const fps = Math.min(120, Math.round((info.fps || 30) * 4));
  const out = cacheName(info.path, `smooth${fps}`, '.mp4');
  return cached(out, (tmp) => runFfmpeg(['-i', info.path, '-vf', `minterpolate=fps=${fps}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1`,
    ...ENC, '-c:a', 'aac', '-b:a', '192k', tmp], { duration: info.duration, onProgress }));
}

async function freezeFrame(file, t) {
  const out = cacheName(file, `still-${Math.round(t * 1000)}`, '.png');
  return cached(out, (tmp) => runFfmpeg(['-ss', String(t), '-i', file, '-frames:v', '1', '-update', '1', tmp]));
}

async function extractAudio(info) {
  const out = cacheName(info.path, 'audio', '.m4a');
  return cached(out, (tmp) => runFfmpeg(['-i', info.path, '-vn', '-c:a', 'aac', '-b:a', '192k', tmp]));
}

module.exports = {
  FFMPEG, FFPROBE, MEDIA_EXT, setWorkDir, derivedDir, run, runFfmpeg,
  probeMedia, importFile, FrameReader, detectEncoders, videoCodecArgs, startEncoder, renderAudioMix,
  reverseMedia, stabilizeMedia, processAudio, availableFilters, smoothSlow, freezeFrame, extractAudio, cacheName, cached, VOICES, ENC,
};

// ------------------------------------------------------------------ motion tracking
const { Worker } = require('worker_threads');

/**
 * Tracks the object inside `box` (normalised x, y = centre, w, h on the source frame at source time t0)
 * through [tin, tout] of the source. Returns { promise, cancel }.
 */
function trackObject({ info, tin, tout, t0, box }, onProgress) {
  const file = path.join(__dirname, 'track-worker.js').replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
  const w = new Worker(file, {
    workerData: { ffmpeg: FFMPEG, path: info.path, tin, tout, t0, box, fps: info.fps, width: info.width, height: info.height },
  });
  const promise = new Promise((resolve, reject) => {
    w.on('message', (m) => {
      if (m.type === 'progress') onProgress && onProgress(m.progress);
      else if (m.type === 'done') { resolve(m.track); w.terminate(); } else if (m.type === 'cancelled') { reject(new Error('Tracking cancelled')); w.terminate(); } else if (m.type === 'error') { reject(new Error(m.error)); w.terminate(); }
    });
    w.on('error', reject);
  });
  return { promise, cancel: () => w.postMessage('cancel') };
}

module.exports.trackObject = trackObject;
