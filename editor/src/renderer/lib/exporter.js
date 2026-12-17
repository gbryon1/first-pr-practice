// Frame-by-frame export: every frame is drawn by the same compositor as the preview, then encoded by FFmpeg.
import { Compositor } from './gl/compositor.js';
import { buildScene } from './scene.js';
import { ExportSources } from './sources.js';
import { mainDuration } from './project.js';

/** Strips thumbnails (large data URLs) before sending a project to the main process. */
export const slimProject = (project) => ({
  ...project,
  media: project.media.map(({ thumb, strip, wave, ...m }) => m),
});

/**
 * @param {object} project
 * @param {{ width, height, fps, codec, hw, crf, preset, outPath?, suggestedName? }} opts
 * @param {(p: { progress: number, fps: number, frame: number, frames: number }) => void} onProgress
 * @param {{ cancelled: boolean }} control  set control.cancelled = true to stop
 */
export async function exportProject(project, opts, onProgress, control = {}) {
  if (window.api.isWeb) {
    const { exportWeb } = await import('../web/webExport.js');
    return exportWeb(project, opts, onProgress, control);
  }
  const { width: W, height: H, fps } = opts;
  const total = mainDuration(project);
  if (total <= 0) throw new Error('The main track is empty: add a clip before exporting.');
  const frames = Math.max(1, Math.round(total * fps));

  const yuv = W % 8 === 0 && H % 2 === 0;
  const begin = await window.api.exportBegin({
    project: slimProject(project), width: W, height: H, fps, total: frames / fps, pixFmt: yuv ? 'yuv420p' : 'rgba',
    codec: opts.codec, hw: opts.hw, crf: opts.crf, preset: opts.preset,
    outPath: opts.outPath, suggestedName: opts.suggestedName,
  });
  if (begin.canceled) return { canceled: true };

  const canvas = document.createElement('canvas');
  canvas.width = 2;
  canvas.height = 2;
  const comp = new Compositor(canvas);
  const sources = new ExportSources(project, W, H);
  const buf = new Uint8Array(yuv ? (W * H * 3) / 2 : W * H * 4);
  const started = performance.now();
  try {
    await sources.preload(project);
    const plan = (f) => {
      const scene = buildScene(project, f / fps);
      const reqs = sources.requests(scene, fps);
      const strip = reqs.map(({ layer, kind, ...r }) => r);
      return { scene, reqs, pending: strip.length ? window.api.exportFrames(strip) : Promise.resolve([]) };
    };
    const stats = { decode: 0, render: 0, read: 0, write: 0 };
    let writing = Promise.resolve();
    let next = plan(0);
    for (let f = 0; f < frames; f++) {
      if (control.cancelled) { await writing.catch(() => {}); await window.api.exportCancel(); return { canceled: true }; }
      const cur = next;
      let t = performance.now();
      const got = await cur.pending;
      stats.decode += performance.now() - t;
      if (f + 1 < frames) next = plan(f + 1); // decode the next frame while this one renders
      t = performance.now();
      sources.accept(cur.reqs, got);
      const fb = comp.render(cur.scene, sources, { W, H, background: project.settings.background });
      stats.render += performance.now() - t;
      t = performance.now();
      if (yuv) comp.readYUV(fb, buf); else comp.read(fb, buf);
      stats.read += performance.now() - t;
      t = performance.now();
      await writing; // the previous frame must be handed over before this one
      stats.write += performance.now() - t;
      writing = window.api.exportWrite(buf); // the buffer is copied when sent, so it can be reused
      if (f % 3 === 0 || f === frames - 1) {
        const secs = (performance.now() - started) / 1000;
        onProgress({ progress: (f + 1) / frames, frame: f + 1, frames, fps: (f + 1) / Math.max(secs, 1e-3) });
      }
      if (f % 60 === 0) comp.gc(30);
    }
    await writing;
    const r = await window.api.exportFinish();
    const ms = (v) => Math.round(v / frames);
    return { outPath: r.outPath, seconds: (performance.now() - started) / 1000, perFrameMs: { decode: ms(stats.decode), render: ms(stats.render), read: ms(stats.read), write: ms(stats.write) } };
  } catch (e) {
    await window.api.exportCancel().catch(() => {});
    throw e;
  } finally {
    comp.dispose();
  }
}
