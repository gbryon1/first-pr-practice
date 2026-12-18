// Pure analysis code shared by the desktop and web versions.
import { test } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
import { findSpeech, detectBeats, duckKeys } from '../src/renderer/lib/audio.js';
import { curveEval, parseCube } from '../src/renderer/lib/color.js';
import { interestPath, smoothPath, reframeKeys } from '../src/renderer/lib/reframe.js';

const sc = createRequire(import.meta.url)('../electron/speedcurve.js');

test('speed curves: duration, monotonic source time, rate matches slope, split keeps the speed', () => {
  const c = { in: 2, out: 6, speed: 1, speedCurve: sc.presetCurve('hero') };
  const D = sc.clipDuration(c);
  assert.ok(D > 4 && D < 12);
  let prev = -1;
  for (let i = 0; i <= 200; i++) { const s = sc.srcTimeAt(c, (D * i) / 200); assert.ok(s >= prev - 1e-9); prev = s; }
  assert.ok(Math.abs(sc.srcTimeAt(c, D) - 6) < 1e-6);
  const t = D * 0.3; const h = 1e-3;
  assert.ok(Math.abs(sc.rateAt(c, t) - (sc.srcTimeAt(c, t + h) - sc.srcTimeAt(c, t - h)) / (2 * h)) < 0.02);
  const half = sc.sliceCurve(c.speedCurve, 0, 0.5);
  assert.ok(Math.abs(sc.speedAt(half, 1) - sc.speedAt(c.speedCurve, 0.5)) < 0.01);
  assert.strictEqual(sc.clipDuration({ in: 0, out: 4, speed: 2 }), 2);
});

test('remove pauses keeps speech and drops long silences only', () => {
  const rate = 8000;
  const pcm = new Float32Array(rate * 5);
  for (let i = 0; i < pcm.length; i++) { const t = i / rate; pcm[i] = (t > 1 && t < 2) || (t > 3 && t < 3.3) ? 0 : 0.3 * Math.sin(2 * Math.PI * 220 * t); }
  const parts = findSpeech(pcm, rate);
  assert.strictEqual(parts.length, 2);
  assert.ok(Math.abs(parts[0][1] - 1.12) < 0.05 && Math.abs(parts[1][0] - 1.88) < 0.05);
});

test('beat detection finds the tempo and lands on the beats', () => {
  const r = 11025; const m = new Float32Array(r * 12); const P = 60 / 128;
  for (let k = 0; 0.3 + k * P < 12; k++) { const s = Math.round((0.3 + k * P) * r); for (let j = 0; j < 400 && s + j < m.length; j++) m[s + j] += Math.exp(-j / 60) * Math.sin(j * 0.9) * 0.8; }
  const { bpm, beats } = detectBeats(m, r);
  assert.ok(Math.abs(bpm - 128) < 1, `bpm ${bpm}`);
  for (const t of beats) { const k = Math.round((t - 0.3) / P); assert.ok(Math.abs(t - (0.3 + k * P)) < 0.03); }
});

test('auto-duck keys dip under speech and come back', () => {
  const k = duckKeys([[2, 3]], 1, 5, { level: 0.25 });
  const at = (t) => { for (let i = 0; i < k.length - 1; i++) if (t <= k[i + 1].t) return k[i].v + ((k[i + 1].v - k[i].v) * (t - k[i].t)) / (k[i + 1].t - k[i].t); return 1; };
  assert.strictEqual(at(0.2), 1);
  assert.strictEqual(at(1.5), 0.25);
  assert.strictEqual(at(3.9), 1);
});

test('curves and LUTs', () => {
  assert.ok(Math.abs(curveEval([{ x: 0, y: 0 }, { x: 1, y: 1 }], 0.37) - 0.37) < 1e-9);
  const lifted = curveEval([{ x: 0, y: 0 }, { x: 0.5, y: 0.7 }, { x: 1, y: 1 }], 0.5);
  assert.ok(Math.abs(lifted - 0.7) < 1e-9);
  const cube = 'LUT_3D_SIZE 2\n' + [[1, 1, 1], [0, 1, 1], [1, 0, 1], [0, 0, 1], [1, 1, 0], [0, 1, 0], [1, 0, 0], [0, 0, 0]].map((v) => v.join(' ')).join('\n');
  const { size, data } = parseCube(cube);
  assert.strictEqual(size, 2);
  assert.strictEqual(Buffer.from(data, 'base64')[0], 255);
});

test('auto reframe follows a moving bright object', () => {
  const w = 64; const h = 36; const frames = [];
  for (let k = 0; k < 20; k++) {
    const d = new Uint8Array(w * h);
    const cx = 8 + k * 2.4;
    for (let y = 10; y < 26; y++) for (let x = Math.round(cx) - 4; x < Math.round(cx) + 4; x++) d[y * w + x] = 230;
    frames.push({ t: k * 0.25, data: d, w, h });
  }
  const path = interestPath(frames);
  assert.ok(path[19].x > path[2].x + 0.4, `${path[2].x} -> ${path[19].x}`);
  const keys = reframeKeys(smoothPath(path), 16 / 9, 9 / 16, (t) => t);
  assert.ok(keys.length > 3 && keys[0].v > keys[keys.length - 1].v, 'the clip pans left as the subject moves right');
});
