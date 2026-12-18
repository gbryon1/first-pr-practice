// Main-process tests: audio mix, frame decoding, encoding and the clip tools, against real FFmpeg.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

process.env.CLIPFORGE_FAKE_AI = '1';
const { buildAudioGraph, atempoChain, layoutMain } = require('../electron/audioGraph');
const ff = require('../electron/ffmpeg');
const ai = require('../electron/ai');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipforge-test-'));
const f = (n) => path.join(dir, n);
const run = (...args) => execFileSync(ff.FFMPEG, ['-v', 'error', '-y', ...args]);
const probe = (file) => JSON.parse(execFileSync(ff.FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]).toString());
const dur = (file) => Number(probe(file).format.duration);

before(() => {
  ff.setWorkDir(dir);
  run('-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=4', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', f('clip.mp4'));
  // A clip whose brightness ramps up over time, so frame order is checkable.
  run('-f', 'lavfi', '-i', "color=c=black:s=64x64:r=30:d=3,geq=lum='min(255,T*80)':cb=128:cr=128", '-c:v', 'libx264', '-pix_fmt', 'yuv420p', f('ramp.mp4'));
  run('-f', 'lavfi', '-i', 'sine=frequency=220:duration=6', '-c:a', 'libmp3lame', f('music.mp3'));
});
after(() => { ai.shutdown(); fs.rmSync(dir, { recursive: true, force: true }); });

const media = async (id, file) => ({ id, ...(await ff.probeMedia(file)) });
const clip = (o) => ({ speed: 1, volume: 1, fadeIn: 0, fadeOut: 0, transition: null, ...o });

test('atempo chain stays within limits', () => {
  assert.deepStrictEqual(atempoChain(4), ['atempo=2', 'atempo=2']);
  assert.deepStrictEqual(atempoChain(0.25), ['atempo=0.5', 'atempo=0.5']);
});

test('transitions overlap clips in the layout', () => {
  const main = [clip({ in: 0, out: 4, transition: { type: 'fade', duration: 1 } }), clip({ in: 0, out: 4 })];
  const l = layoutMain(main);
  assert.strictEqual(l[1].start, 3);
  assert.strictEqual(l[1].end, 7);
});

test('audio mix covers main, overlay and audio track clips', async () => {
  const project = {
    media: [await media('v', f('clip.mp4')), await media('a', f('music.mp3'))],
    tracks: {
      main: [clip({ id: 1, mediaId: 'v', in: 0, out: 4, transition: { type: 'fade', duration: 1 } }), clip({ id: 2, mediaId: 'v', in: 0, out: 2 })],
      overlay: [clip({ id: 3, mediaId: 'v', start: 1, in: 0, out: 1, volume: 0 })],
      audio: [clip({ id: 4, mediaId: 'a', start: 0.5, in: 1, out: 6, volume: 0.5 })],
      text: [],
    },
  };
  const g = buildAudioGraph(project, 1);
  assert.ok(Math.abs(g.total - 5.05) < 1e-9, 'transition is capped just under half the shorter clip');
  assert.strictEqual(g.inputs.length, 3, 'muted overlay is skipped');
  assert.match(g.filter, /afade=t=out:st=3.05:d=0.95/, 'crossfade under the transition');
  assert.match(g.filter, /adelay=500\|500/);
});

test('frame reader returns exact frames in order and holds the last one', async () => {
  const r = new ff.FrameReader({ path: f('ramp.mp4'), in: 0, out: 3, speed: 1, fps: 30, width: 64, height: 64 });
  const a = await r.frameAt(0);
  const b = await r.frameAt(45);
  const c = await r.frameAt(500);
  r.close();
  assert.strictEqual(a.length, 64 * 64 * 4);
  assert.ok(b[0] > a[0] + 60, `frame 45 (${b[0]}) should be brighter than frame 0 (${a[0]})`);
  assert.ok(c[0] >= b[0], 'past the end repeats the last frame');
});

test('frame reader honours in point and speed', async () => {
  const r = new ff.FrameReader({ path: f('ramp.mp4'), in: 1, out: 3, speed: 2, fps: 30, width: 64, height: 64 });
  const a = await r.frameAt(0); // source 1.0s
  const b = await r.frameAt(15); // source 1.0 + 0.5 * 2 = 2.0s
  r.close();
  const ref = new ff.FrameReader({ path: f('ramp.mp4'), in: 0, out: 3, speed: 1, fps: 30, width: 64, height: 64 });
  const r1 = await ref.frameAt(30);
  const r2 = await ref.frameAt(60);
  ref.close();
  assert.ok(Math.abs(a[0] - r1[0]) <= 4, `in-point frame ${a[0]} vs ${r1[0]}`);
  assert.ok(Math.abs(b[0] - r2[0]) <= 4, `2x speed frame ${b[0]} vs ${r2[0]}`);
});

test('encoder muxes raw frames with the audio mix', async () => {
  const project = { media: [await media('a', f('music.mp3'))], tracks: { main: [], overlay: [], text: [], audio: [clip({ id: 1, mediaId: 'a', start: 0, in: 0, out: 2 })] } };
  const enc = ff.startEncoder({ project, width: 128, height: 72, fps: 30, total: 2, outPath: f('enc.mp4'), codec: 'h264', hw: 'none', crf: 30, preset: 'ultrafast' });
  const frame = Buffer.alloc(128 * 72 * 4, 200);
  for (let i = 0; i < 60; i++) await enc.write(frame);
  await enc.finish();
  const info = probe(f('enc.mp4'));
  assert.ok(info.streams.some((s) => s.codec_type === 'video' && s.width === 128));
  assert.ok(info.streams.some((s) => s.codec_type === 'audio'));
  assert.ok(Math.abs(Number(info.format.duration) - 2) < 0.1);
});

test('encoder detection always offers software', async () => {
  const list = await ff.detectEncoders();
  assert.strictEqual(list[0].id, 'none');
});

test('reverse plays the clip backwards', async () => {
  const info = await ff.probeMedia(f('ramp.mp4'));
  const out = await ff.reverseMedia(info);
  assert.ok(Math.abs(dur(out) - 3) < 0.15);
  const r = new ff.FrameReader({ path: out, in: 0, out: 3, speed: 1, fps: 30, width: 64, height: 64 });
  const first = await r.frameAt(0);
  const last = await r.frameAt(80);
  r.close();
  assert.ok(first[0] > last[0] + 60, 'reversed clip starts bright and ends dark');
  assert.strictEqual(await ff.reverseMedia(info), out, 'result is cached');
});

test('stabilize, denoise, voice changer, freeze frame and extract audio', async () => {
  const info = await ff.probeMedia(f('clip.mp4'));
  const stab = await ff.stabilizeMedia(info, 0.5);
  assert.ok(Math.abs(dur(stab) - 4) < 0.2);
  for (const op of ['denoise', 'voice:chipmunk', 'voice:robot', 'voice:echo', 'voice:deep']) {
    const out = await ff.processAudio(info, op);
    assert.ok(Math.abs(dur(out) - 4) < 0.2, `${op} keeps the length`);
    assert.ok(probe(out).streams.some((s) => s.codec_type === 'video'), `${op} keeps the picture`);
  }
  const png = await ff.freezeFrame(info.path, 1.5);
  assert.strictEqual((await ff.probeMedia(png)).type, 'image');
  const aud = await ff.extractAudio(info);
  assert.strictEqual((await ff.probeMedia(aud)).type, 'audio');
});

test('background removal writes a matte video with the same timing (fake model)', async () => {
  const info = await ff.probeMedia(f('ramp.mp4'));
  const out = await ai.removeBackground({ info, model: 'fake', cacheDir: dir });
  assert.ok(Math.abs(dur(out) - 3) < 0.15);
  const r = new ff.FrameReader({ path: out, in: 0, out: 3, speed: 1, fps: 30, width: 64, height: 64 });
  const early = await r.frameAt(5);
  const late = await r.frameAt(80);
  r.close();
  assert.ok(early[0] < 30 && late[0] > 220, `matte follows the subject (${early[0]} -> ${late[0]})`);
});

test('captions: transcription output is split into short timed lines (fake model)', async () => {
  const project = { media: [await media('v', f('clip.mp4'))], tracks: { main: [clip({ id: 1, mediaId: 'v', in: 0, out: 4 })], overlay: [], text: [], audio: [] } };
  const caps = await ai.transcribeProject({ project, total: 4, model: 'fake', cacheDir: dir });
  assert.ok(caps.length >= 1);
  assert.ok(caps.every((c) => c.end > c.start && c.text));
  const split = ai.toCaptions([{ timestamp: [0, 4], text: 'one two three four five six seven eight nine ten' }], 5);
  assert.strictEqual(split.length, 2);
  assert.ok(Math.abs(split[1].end - 4) < 1e-9);
});

test('motion tracking follows a moving object forwards and backwards through a real video', async () => {
  // A colour-bar card moving along a curve over a static noise background.
  run('-f', 'lavfi', '-i', 'nullsrc=s=640x360,geq=lum=random(1)*255:cb=128:cr=128', '-frames:v', '1', f('noise.png'));
  run('-loop', '1', '-i', f('noise.png'), '-f', 'lavfi', '-i', 'smptebars=s=80x80:r=30', '-filter_complex',
    "[0][1]overlay=x='60+100*t':y='140+60*sin(2*t)':shortest=1,format=yuv420p", '-t', '4', '-r', '30', '-c:v', 'libx264', '-crf', '12', f('moving.mp4'));
  const info = await ff.probeMedia(f('moving.mp4'));
  const truth = (t) => ({ x: (60 + 100 * t + 40) / 640, y: (140 + 60 * Math.sin(2 * t) + 40) / 360 });
  const t0 = 2;
  const job = ff.trackObject({ info, tin: 0, tout: 4, t0, box: { ...truth(t0), w: 80 / 640, h: 80 / 360 } }, () => {});
  const track = await job.promise;
  assert.ok(track.points.length > 100, `points: ${track.points.length}`);
  assert.ok(track.points[0].t < 0.1 && track.points.at(-1).t > 3.8, 'covers the whole clip in both directions');
  let max = 0;
  for (const p of track.points) {
    const g = truth(p.t);
    max = Math.max(max, Math.hypot((p.x - g.x) * 640, (p.y - g.y) * 360));
  }
  assert.ok(max < 4, `max tracking error ${max.toFixed(2)} px`);
  assert.strictEqual(track.lostFrames, 0);
});

test('audio mix handles speed curves and auto-ducking volume keys', async () => {
  const sc = require('../electron/speedcurve');
  const project = {
    media: [await media('v', f('clip.mp4')), await media('a', f('music.mp3'))],
    tracks: {
      main: [clip({ id: 1, mediaId: 'v', in: 0, out: 4, speedCurve: sc.presetCurve('hero') })],
      overlay: [],
      audio: [clip({ id: 2, mediaId: 'a', start: 0, in: 0, out: 6, volumeKeys: [{ t: 0, v: 1 }, { t: 2, v: 1 }, { t: 2.2, v: 0.1 }, { t: 4, v: 0.1 }, { t: 4.2, v: 1 }] })],
      text: [],
    },
  };
  const total = sc.clipDuration(project.tracks.main[0]);
  const g = buildAudioGraph(project, 0, total);
  const pcm = execFileSync(ff.FFMPEG, ['-v', 'error', ...g.inputs.flat(), '-filter_complex', g.filter, '-map', '[aout]', '-ac', '1', '-ar', '8000', '-f', 'f32le', '-']);
  const a = new Float32Array(pcm.buffer, pcm.byteOffset, pcm.length / 4);
  assert.ok(Math.abs(a.length / 8000 - total) < 0.05, `length ${a.length / 8000} vs ${total}`);
  // The music (alone in the second half of the mix, after the 440 Hz clip's audio) is quieter while ducked.
  const peak = (t0, t1) => { let m = 0; for (let i = Math.round(t0 * 8000); i < Math.round(t1 * 8000); i++) m = Math.max(m, Math.abs(a[i])); return m; };
  const clipOnly = buildAudioGraph({ ...project, tracks: { ...project.tracks, audio: [] } }, 0, total);
  const p2 = execFileSync(ff.FFMPEG, ['-v', 'error', ...clipOnly.inputs.flat(), '-filter_complex', clipOnly.filter, '-map', '[aout]', '-ac', '1', '-ar', '8000', '-f', 'f32le', '-']);
  const b = new Float32Array(p2.buffer, p2.byteOffset, p2.length / 4);
  const diffPeak = (t0, t1) => { let m = 0; for (let i = Math.round(t0 * 8000); i < Math.round(t1 * 8000); i++) m = Math.max(m, Math.abs(a[i] - b[i])); return m; };
  assert.ok(diffPeak(2.5, 3.8) < diffPeak(0.5, 1.8) * 0.25, `ducked ${diffPeak(2.5, 3.8)} vs normal ${diffPeak(0.5, 1.8)}`);
  assert.ok(peak(0, total) > 0);
});
