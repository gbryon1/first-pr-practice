const { app, BrowserWindow, ipcMain, dialog, protocol, shell, session } = require('electron');
const path = require('path');
const fs = require('fs');
const { Readable } = require('stream');
const ff = require('./ffmpeg');
const ai = require('./ai');

// media://local/<encoded absolute path> streams local media to the preview, with range support for seeking.
protocol.registerSchemesAsPrivileged([{
  scheme: 'media',
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: true },
}]);

const MIME = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm',
  '.mkv': 'video/x-matroska', '.avi': 'video/x-msvideo', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
  '.aac': 'audio/aac', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.flac': 'audio/flac',
  '.weba': 'audio/webm', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.gif': 'image/gif', '.bmp': 'image/bmp',
};

function registerMediaProtocol() {
  protocol.handle('media', async (request) => {
    try {
      const filePath = decodeURIComponent(new URL(request.url).pathname.slice(1));
      const ext = path.extname(filePath).toLowerCase();
      if (!ff.MEDIA_EXT.has(ext)) return new Response('Forbidden', { status: 403 });
      const { size } = await fs.promises.stat(filePath);
      const headers = { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Accept-Ranges': 'bytes' };
      const range = /bytes=(\d*)-(\d*)/.exec(request.headers.get('range') || '');
      if (range && (range[1] || range[2])) {
        let start = range[1] ? Number(range[1]) : size - Number(range[2]);
        let end = range[1] && range[2] ? Number(range[2]) : size - 1;
        start = Math.max(0, start); end = Math.min(end, size - 1);
        return new Response(Readable.toWeb(fs.createReadStream(filePath, { start, end })), {
          status: 206,
          headers: { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': String(end - start + 1) },
        });
      }
      return new Response(Readable.toWeb(fs.createReadStream(filePath)), {
        status: 200, headers: { ...headers, 'Content-Length': String(size) },
      });
    } catch (e) {
      return new Response(String(e.message), { status: 404 });
    }
  });
}

let win;
function createWindow() {
  win = new BrowserWindow({
    width: 1500,
    height: 940,
    minWidth: 1100,
    minHeight: 680,
    backgroundColor: '#0f1115',
    title: 'ClipForge',
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  win.removeMenu();
  if (process.env.VITE_DEV_SERVER_URL) win.loadURL(process.env.VITE_DEV_SERVER_URL);
  else win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
}

const mediaFilters = [
  { name: 'Media', extensions: [...ff.MEDIA_EXT].map((e) => e.slice(1)) },
  { name: 'All files', extensions: ['*'] },
];

async function importPaths(paths) {
  const results = [];
  for (const p of paths) {
    try { results.push(await ff.importFile(p)); } catch (e) { results.push({ path: p, name: path.basename(p), error: e.message }); }
  }
  return results;
}

const progressTo = (sender, taskId) => (p) => {
  const msg = typeof p === 'number' ? { progress: p } : p;
  if (!sender.isDestroyed()) sender.send('task:progress', { taskId, ...msg });
};

// ------------------------------------------------------------------ media & projects
ipcMain.handle('media:import', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], filters: mediaFilters });
  return r.canceled ? [] : importPaths(r.filePaths);
});

ipcMain.handle('media:importPaths', (_e, paths) =>
  importPaths(paths.filter((p) => ff.MEDIA_EXT.has(path.extname(p).toLowerCase()))));

ipcMain.handle('project:save', async (_e, { project, saveAs }) => {
  let file = project.filePath;
  if (!file || saveAs) {
    const r = await dialog.showSaveDialog(win, {
      defaultPath: `${project.name || 'Untitled'}.clipforge.json`,
      filters: [{ name: 'ClipForge project', extensions: ['json'] }],
    });
    if (r.canceled) return null;
    file = r.filePath;
  }
  const { filePath, ...data } = project;
  await fs.promises.writeFile(file, JSON.stringify(data, null, 2));
  return file;
});

ipcMain.handle('project:open', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'ClipForge project', extensions: ['json'] }] });
  if (r.canceled) return null;
  const project = JSON.parse(await fs.promises.readFile(r.filePaths[0], 'utf8'));
  return { ...project, filePath: r.filePaths[0] };
});

ipcMain.handle('recording:save', async (_e, { data, ext }) => {
  const dir = path.join(app.getPath('userData'), 'recordings');
  await fs.promises.mkdir(dir, { recursive: true });
  const file = path.join(dir, `Voiceover ${new Date().toISOString().replace(/[:.]/g, '-')}.${ext || 'webm'}`);
  await fs.promises.writeFile(file, Buffer.from(data));
  // Re-encode so every part of the pipeline (seeking, export) handles it reliably.
  const m4a = file.replace(/\.[^.]+$/, '.m4a');
  await ff.runFfmpeg(['-i', file, '-vn', '-c:a', 'aac', '-b:a', '192k', m4a]);
  fs.promises.rm(file, { force: true }).catch(() => {});
  return ff.importFile(m4a);
});

// ------------------------------------------------------------------ clip tools
ipcMain.handle('tool:run', async (e, { op, media, params = {}, taskId }) => {
  const onProgress = progressTo(e.sender, taskId);
  let out;
  if (op === 'reverse') out = await ff.reverseMedia(media, onProgress);
  else if (op === 'stabilize') out = await ff.stabilizeMedia(media, params.strength ?? 0.5, onProgress);
  else if (op === 'smoothSlow') out = await ff.smoothSlow(media, onProgress);
  else if (op === 'denoise' || op.startsWith('voice:')) out = await ff.processAudio(media, op, onProgress);
  else if (op === 'freeze') out = await ff.freezeFrame(media.path, params.time || 0);
  else if (op === 'extractAudio') out = await ff.extractAudio(media);
  else if (op === 'removeBg') {
    out = await ai.removeBackground({ info: media, model: params.model || 'Xenova/modnet', cacheDir: path.join(app.getPath('userData'), 'models') }, onProgress);
  } else throw new Error(`Unknown tool ${op}`);
  return ff.importFile(out);
});

ipcMain.handle('captions:transcribe', async (e, { project, total, model, language, taskId }) =>
  ai.transcribeProject({ project, total, model, language, cacheDir: path.join(app.getPath('userData'), 'models') },
    progressTo(e.sender, taskId)));

ipcMain.handle('encoders:list', () => ff.detectEncoders());

// Small grey frames of part of a video, for auto reframe: one Uint8Array of w*h bytes per frame, back to back.
ipcMain.handle('video:grey', async (_e, { path: file, start = 0, end, fps = 4, width = 160, height = 90 }) => {
  const buf = await ff.run(ff.FFMPEG, ['-v', 'error', '-ss', String(start), '-i', file, '-t', String(Math.max(0.05, end - start)),
    '-an', '-vf', `fps=${fps},scale=${width}:${height}:flags=area,format=gray`, '-f', 'rawvideo', 'pipe:1'], { encoding: null });
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
});

// Mono float PCM of part of a file, for the smart audio tools (pauses, beats, ducking).
ipcMain.handle('audio:pcm', async (_e, { path: file, start = 0, end, rate = 8000 }) => {
  const args = ['-v', 'error', '-ss', String(start), '-i', file];
  if (end) args.push('-t', String(Math.max(0.01, end - start)));
  const buf = await ff.run(ff.FFMPEG, [...args, '-vn', '-ac', '1', '-ar', String(rate), '-f', 'f32le', 'pipe:1'], { encoding: null });
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
});

let tracking = null;
ipcMain.handle('track:run', async (e, { media, tin, tout, t0, box, taskId }) => {
  if (tracking) tracking.cancel();
  tracking = ff.trackObject({ info: media, tin, tout, t0, box }, progressTo(e.sender, taskId));
  try { return await tracking.promise; } finally { tracking = null; }
});
ipcMain.handle('track:cancel', () => { if (tracking) tracking.cancel(); });

// ------------------------------------------------------------------ export
let job = null;

function closeReaders(all) {
  if (!job) return;
  for (const [k, r] of job.readers) {
    if (all || r.lastCall < job.calls - 2) { r.reader.close(); job.readers.delete(k); }
  }
}

ipcMain.handle('export:begin', async (_e, opts) => {
  if (job) { job.encoder.cancel(); closeReaders(true); job = null; }
  let outPath = opts.outPath;
  if (!outPath) {
    const r = await dialog.showSaveDialog(win, { defaultPath: opts.suggestedName || 'export.mp4', filters: [{ name: 'MP4 video', extensions: ['mp4'] }] });
    if (r.canceled) return { canceled: true };
    outPath = r.filePath;
  }
  const encoder = ff.startEncoder({ ...opts, outPath });
  job = { encoder, outPath, readers: new Map(), calls: 0 };
  return { outPath };
});

ipcMain.handle('export:frames', async (_e, requests) => {
  if (!job) throw new Error('No export in progress');
  job.calls += 1;
  const frames = await Promise.all(requests.map(async (q) => {
    let r = job.readers.get(q.key);
    if (!r) {
      r = { reader: new ff.FrameReader(q), lastCall: job.calls };
      job.readers.set(q.key, r);
    }
    r.lastCall = job.calls;
    return r.reader.frameAt(q.k);
  }));
  closeReaders(false);
  return frames;
});

ipcMain.handle('export:write', async (_e, data) => {
  if (!job) throw new Error('No export in progress');
  await job.encoder.write(Buffer.from(data.buffer, data.byteOffset, data.byteLength));
  return true;
});

ipcMain.handle('export:finish', async () => {
  if (!job) throw new Error('No export in progress');
  const j = job;
  closeReaders(true);
  try { await j.encoder.finish(); } finally { job = null; }
  return { outPath: j.outPath };
});

ipcMain.handle('export:cancel', () => {
  if (!job) return;
  job.encoder.cancel();
  closeReaders(true);
  fs.promises.rm(job.outPath, { force: true }).catch(() => {});
  job = null;
});

ipcMain.handle('shell:showItem', (_e, p) => shell.showItemInFolder(p));

app.whenReady().then(() => {
  ff.setWorkDir(app.getPath('userData'));
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'media'));
  registerMediaProtocol();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { ai.shutdown(); if (process.platform !== 'darwin') app.quit(); });
