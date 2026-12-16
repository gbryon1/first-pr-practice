// Integration tests: build a project from generated media, export it with FFmpeg, check the result.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { buildExportArgs, atempoChain } = require('../electron/exportGraph');
const { probeMedia, importFile, runExport, FFMPEG, FFPROBE } = require('../electron/ffmpeg');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipforge-test-'));
const f = (n) => path.join(dir, n);
const ff = (...args) => execFileSync(FFMPEG, ['-v', 'error', '-y', ...args]);

before(() => {
  // 4s landscape clip with a tone, 3s portrait clip with no audio, a PNG, and a music file.
  ff('-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=4', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', f('land.mp4'));
  ff('-f', 'lavfi', '-i', 'smptebars=size=720x1280:rate=25:duration=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', f('portrait.mp4'));
  ff('-f', 'lavfi', '-i', 'color=c=orange:size=800x600', '-frames:v', '1', f('photo.png'));
  ff('-f', 'lavfi', '-i', 'sine=frequency=220:duration=10', '-c:a', 'libmp3lame', f('music.mp3'));
  // Transparent overlay PNG standing in for a rendered text layer.
  ff('-f', 'lavfi', '-i', 'color=c=red:size=300x80,format=rgba,pad=1280:720:100:100:color=black@0.0',
    '-frames:v', '1', f('text.png'));
});

after(() => fs.rmSync(dir, { recursive: true, force: true }));

const probeOut = (file) => JSON.parse(execFileSync(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]).toString());

test('atempo chain stays within the filter limits', () => {
  assert.deepStrictEqual(atempoChain(1), []);
  assert.deepStrictEqual(atempoChain(4), ['atempo=2', 'atempo=2']);
  assert.deepStrictEqual(atempoChain(0.25), ['atempo=0.5', 'atempo=0.5']);
  assert.deepStrictEqual(atempoChain(3), ['atempo=2', 'atempo=1.5']);
});

test('probes video, audio and images', async () => {
  const land = await probeMedia(f('land.mp4'));
  assert.strictEqual(land.type, 'video');
  assert.strictEqual(land.hasAudio, true);
  assert.ok(Math.abs(land.duration - 4) < 0.1);
  const por = await probeMedia(f('portrait.mp4'));
  assert.strictEqual(por.hasAudio, false);
  assert.strictEqual(por.width, 720);
  assert.strictEqual((await probeMedia(f('photo.png'))).type, 'image');
  assert.strictEqual((await probeMedia(f('music.mp3'))).type, 'audio');
});

test('import generates thumbnails, filmstrip and waveform', async () => {
  const v = await importFile(f('land.mp4'));
  assert.match(v.thumb, /^data:image\/jpeg;base64,/);
  assert.match(v.strip, /^data:image\/jpeg;base64,/);
  assert.match(v.wave, /^data:image\/png;base64,/);
  const a = await importFile(f('music.mp3'));
  assert.match(a.wave, /^data:image\/png;base64,/);
});

test('exports a full project: trims, speed, photo, filters, fades, text and music', async () => {
  const media = [
    { id: 'm1', ...(await probeMedia(f('land.mp4'))) },
    { id: 'm2', ...(await probeMedia(f('portrait.mp4'))) },
    { id: 'm3', ...(await probeMedia(f('photo.png'))) },
    { id: 'm4', ...(await probeMedia(f('music.mp3'))) },
  ];
  const base = { speed: 1, volume: 1, fadeIn: 0, fadeOut: 0, adjust: { brightness: 0, contrast: 1, saturation: 1, hue: 0, blur: 0, vignette: 0 } };
  const project = {
    settings: { width: 1280, height: 720, fps: 30 },
    media,
    tracks: {
      main: [
        { ...base, id: 'a', mediaId: 'm1', in: 0.5, out: 3.5, fadeIn: 0.5 },                    // 3s
        { ...base, id: 'b', mediaId: 'm2', in: 0, out: 3, speed: 2, adjust: { ...base.adjust, saturation: 0, vignette: 0.5 } }, // 1.5s
        { ...base, id: 'c', mediaId: 'm3', in: 0, out: 2, fadeOut: 1, adjust: { ...base.adjust, hue: 30, blur: 2 } }, // 2s
        { ...base, id: 'd', mediaId: 'm1', in: 0, out: 4, speed: 0.5, volume: 1.5 },             // 8s
      ],
      text: [],
      audio: [{ id: 'x', mediaId: 'm4', start: 1, in: 2, out: 8, speed: 1, volume: 0.5, fadeIn: 1, fadeOut: 1 }],
    },
  };
  const out = f('out.mp4');
  const progress = [];
  const job = runExport({
    project, outPath: out, crf: 28, preset: 'ultrafast',
    overlays: [{ file: f('text.png'), start: 1, end: 4, fadeIn: 0.3, fadeOut: 0.3 }],
  }, (p) => progress.push(p));
  const r = await job.promise;
  assert.ok(Math.abs(r.duration - 14.5) < 1e-6);

  const info = probeOut(out);
  const v = info.streams.find((s) => s.codec_type === 'video');
  const a = info.streams.find((s) => s.codec_type === 'audio');
  assert.strictEqual(v.width, 1280);
  assert.strictEqual(v.height, 720);
  assert.strictEqual(v.codec_name, 'h264');
  assert.strictEqual(a.codec_name, 'aac');
  assert.ok(Math.abs(Number(info.format.duration) - 14.5) < 0.15, `duration ${info.format.duration}`);
  assert.strictEqual(progress.at(-1), 1);

  // Text overlay is visible at 2s: the red box region should be red.
  const px = execFileSync(FFMPEG, ['-v', 'error', '-ss', '2', '-i', out, '-frames:v', '1',
    '-vf', 'crop=10:10:245:135,scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1']);
  assert.ok(px[0] > 180 && px[1] < 80 && px[2] < 80, `expected red, got ${[...px]}`);

  // ...and gone after its end time (4s).
  const px2 = execFileSync(FFMPEG, ['-v', 'error', '-ss', '6', '-i', out, '-frames:v', '1',
    '-vf', 'crop=10:10:245:135,scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1']);
  assert.ok(!(px2[0] > 180 && px2[1] < 80 && px2[2] < 80), 'overlay should be hidden after it ends');
});

test('vertical canvas letterboxes landscape footage', async () => {
  const media = [{ id: 'm1', ...(await probeMedia(f('land.mp4'))) }];
  const project = {
    settings: { width: 720, height: 1280, fps: 30 },
    media,
    tracks: { main: [{ id: 'a', mediaId: 'm1', in: 0, out: 1, speed: 1, volume: 0, fadeIn: 0, fadeOut: 0 }], text: [], audio: [] },
  };
  const out = f('vert.mp4');
  await runExport({ project, overlays: [], outPath: out, crf: 30, preset: 'ultrafast' }, () => {}).promise;
  const v = probeOut(out).streams.find((s) => s.codec_type === 'video');
  assert.strictEqual(`${v.width}x${v.height}`, '720x1280');
});

test('empty timeline is rejected with a clear message', () => {
  assert.throws(() => buildExportArgs({ project: { settings: { width: 1, height: 1, fps: 30 }, media: [], tracks: { main: [] } }, outPath: 'x' }),
    /main track is empty/);
});
