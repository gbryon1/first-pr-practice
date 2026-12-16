const { app, BrowserWindow, ipcMain, dialog, protocol, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { Readable } = require('stream');
const { importFile, runExport, MEDIA_EXT } = require('./ffmpeg');

// media://local/<encoded absolute path> streams local media files to the preview,
// with HTTP range support so <video> can seek.
protocol.registerSchemesAsPrivileged([{
  scheme: 'media',
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: true },
}]);

const MIME = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm',
  '.mkv': 'video/x-matroska', '.avi': 'video/x-msvideo', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
  '.aac': 'audio/aac', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.flac': 'audio/flac',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.gif': 'image/gif', '.bmp': 'image/bmp',
};

function registerMediaProtocol() {
  protocol.handle('media', async (request) => {
    try {
      const filePath = decodeURIComponent(new URL(request.url).pathname.slice(1));
      const ext = path.extname(filePath).toLowerCase();
      if (!MEDIA_EXT.has(ext)) return new Response('Forbidden', { status: 403 });
      const { size } = await fs.promises.stat(filePath);
      const headers = { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Accept-Ranges': 'bytes' };
      const range = /bytes=(\d*)-(\d*)/.exec(request.headers.get('range') || '');
      if (range && (range[1] || range[2])) {
        let start = range[1] ? Number(range[1]) : size - Number(range[2]);
        let end = range[1] && range[2] ? Number(range[2]) : size - 1;
        start = Math.max(0, start); end = Math.min(end, size - 1);
        const stream = fs.createReadStream(filePath, { start, end });
        return new Response(Readable.toWeb(stream), {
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
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    backgroundColor: '#0f1115',
    title: 'ClipForge',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.removeMenu();
  if (process.env.VITE_DEV_SERVER_URL) win.loadURL(process.env.VITE_DEV_SERVER_URL);
  else win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
}

const mediaFilters = [
  { name: 'Media', extensions: [...MEDIA_EXT].map((e) => e.slice(1)) },
  { name: 'All files', extensions: ['*'] },
];

async function importPaths(paths) {
  const results = [];
  for (const p of paths) {
    try {
      results.push(await importFile(p));
    } catch (e) {
      results.push({ path: p, name: path.basename(p), error: e.message });
    }
  }
  return results;
}

ipcMain.handle('media:import', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], filters: mediaFilters });
  if (r.canceled) return [];
  return importPaths(r.filePaths);
});

ipcMain.handle('media:importPaths', (_e, paths) =>
  importPaths(paths.filter((p) => MEDIA_EXT.has(path.extname(p).toLowerCase()))));

ipcMain.handle('project:save', async (_e, { project, saveAs }) => {
  let file = project.filePath;
  if (!file || saveAs) {
    const r = await dialog.showSaveDialog(win, {
      defaultPath: 'Untitled.clipforge.json',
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
  const r = await dialog.showOpenDialog(win, {
    properties: ['openFile'], filters: [{ name: 'ClipForge project', extensions: ['json'] }],
  });
  if (r.canceled) return null;
  const project = JSON.parse(await fs.promises.readFile(r.filePaths[0], 'utf8'));
  return { ...project, filePath: r.filePaths[0] };
});

let currentExport = null;
ipcMain.handle('export:start', async (e, { project, overlays, crf, preset, suggestedName }) => {
  const r = await dialog.showSaveDialog(win, {
    defaultPath: suggestedName || 'export.mp4',
    filters: [{ name: 'MP4 video', extensions: ['mp4'] }],
  });
  if (r.canceled) return { canceled: true };
  const tmp = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'clipforge-'));
  try {
    const files = await Promise.all(overlays.map(async (ov, i) => {
      const file = path.join(tmp, `overlay-${i}.png`);
      await fs.promises.writeFile(file, Buffer.from(ov.dataUrl.split(',')[1], 'base64'));
      return { file, start: ov.start, end: ov.end, fadeIn: ov.fadeIn, fadeOut: ov.fadeOut };
    }));
    currentExport = runExport({ project, overlays: files, outPath: r.filePath, crf, preset },
      (p) => e.sender.send('export:progress', p));
    const result = await currentExport.promise;
    return result;
  } catch (err) {
    return { error: err.message };
  } finally {
    currentExport = null;
    fs.promises.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
});

ipcMain.handle('export:cancel', () => { if (currentExport) currentExport.cancel(); });
ipcMain.handle('shell:showItem', (_e, p) => shell.showItemInFolder(p));

app.whenReady().then(() => {
  registerMediaProtocol();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
