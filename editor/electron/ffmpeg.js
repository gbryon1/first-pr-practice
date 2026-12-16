// FFmpeg / FFprobe helpers that run in the Electron main process.
const { spawn } = require('child_process');
const path = require('path');
const { buildExportArgs } = require('./exportGraph');

// Inside a packaged app the binaries live in app.asar.unpacked.
const unpacked = (p) => (p ? p.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`) : p);

function binPath(name) {
  if (process.env[`CLIPFORGE_${name.toUpperCase()}`]) return process.env[`CLIPFORGE_${name.toUpperCase()}`];
  try {
    const p = name === 'ffmpeg' ? require('ffmpeg-static') : require('ffprobe-static').path;
    if (p) return unpacked(p);
  } catch { /* fall back to PATH */ }
  return name;
}

const FFMPEG = binPath('ffmpeg');
const FFPROBE = binPath('ffprobe');

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif']);
const AUDIO_EXT = new Set(['.mp3', '.wav', '.aac', '.m4a', '.ogg', '.flac', '.opus']);
const VIDEO_EXT = new Set(['.mp4', '.mov', '.m4v', '.mkv', '.webm', '.avi']);
const MEDIA_EXT = new Set([...IMAGE_EXT, ...AUDIO_EXT, ...VIDEO_EXT]);

function run(bin, args, { encoding = 'utf8' } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { windowsHide: true });
    const out = [];
    let err = '';
    p.stdout.on('data', (d) => out.push(d));
    p.stderr.on('data', (d) => { err += d.toString(); });
    p.on('error', reject);
    p.on('close', (code) => {
      const buf = Buffer.concat(out);
      if (code === 0) resolve(encoding ? buf.toString(encoding) : buf);
      else reject(new Error(`${path.basename(bin)} exited with ${code}: ${err.slice(-800)}`));
    });
  });
}

async function probeMedia(file) {
  const ext = path.extname(file).toLowerCase();
  const json = JSON.parse(await run(FFPROBE, [
    '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file,
  ]));
  const streams = json.streams || [];
  const v = streams.find((s) => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
  const a = streams.find((s) => s.codec_type === 'audio');
  let type = 'video';
  if (IMAGE_EXT.has(ext)) type = 'image';
  else if (!v && a) type = 'audio';
  else if (!v) throw new Error('No video or audio stream found');

  let width = v ? v.width : 0;
  let height = v ? v.height : 0;
  // Phones store portrait video as landscape + a rotation tag.
  const rot = Number((v && v.tags && v.tags.rotate) ||
    (v && v.side_data_list && (v.side_data_list.find((d) => d.rotation !== undefined) || {}).rotation) || 0);
  if (Math.abs(rot) % 180 === 90) [width, height] = [height, width];

  const duration = type === 'image' ? 5 : Number(json.format.duration || (v && v.duration) || (a && a.duration) || 0);
  return {
    path: file,
    name: path.basename(file),
    type,
    duration,
    width,
    height,
    hasAudio: Boolean(a) && type !== 'image',
  };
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
    // 12-frame filmstrip spanning the whole source, used as the clip background on the timeline.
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

/** Runs an export. Returns { promise, cancel }. onProgress receives 0..1. */
function runExport({ project, overlays, outPath, crf, preset }, onProgress) {
  const { args, duration } = buildExportArgs({ project, overlays, outPath, crf, preset });
  const p = spawn(FFMPEG, args, { windowsHide: true });
  let log = '';
  let cancelled = false;
  p.stdout.on('data', (d) => {
    const m = /out_time_(?:us|ms)=(\d+)/g;
    let match;
    let last = null;
    while ((match = m.exec(d.toString()))) last = Number(match[1]);
    if (last !== null && duration > 0) onProgress(Math.min(1, last / 1e6 / duration));
  });
  p.stderr.on('data', (d) => { log = (log + d.toString()).slice(-4000); });
  const promise = new Promise((resolve, reject) => {
    p.on('error', reject);
    p.on('close', (code) => {
      if (cancelled) reject(new Error('Export cancelled'));
      else if (code === 0) { onProgress(1); resolve({ outPath, duration }); }
      else reject(new Error(`FFmpeg failed (code ${code}):\n${log.slice(-1500)}`));
    });
  });
  return { promise, cancel: () => { cancelled = true; p.kill('SIGKILL'); } };
}

module.exports = { probeMedia, importFile, runExport, MEDIA_EXT, FFMPEG, FFPROBE };
