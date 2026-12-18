const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('api', {
  importMedia: () => ipcRenderer.invoke('media:import'),
  importPaths: (paths) => ipcRenderer.invoke('media:importPaths', paths),
  pathForFile: (file) => webUtils.getPathForFile(file),
  saveProject: (project, saveAs = false) => ipcRenderer.invoke('project:save', { project, saveAs }),
  openProject: () => ipcRenderer.invoke('project:open'),
  saveRecording: (data, ext) => ipcRenderer.invoke('recording:save', { data, ext }),
  runTool: (payload) => ipcRenderer.invoke('tool:run', payload),
  transcribe: (payload) => ipcRenderer.invoke('captions:transcribe', payload),
  listEncoders: () => ipcRenderer.invoke('encoders:list'),
  greyFrames: async (opts) => {
    const b = await ipcRenderer.invoke('video:grey', opts);
    const n = opts.width * opts.height;
    const out = [];
    for (let i = 0; i + n <= b.byteLength; i += n) out.push({ t: opts.start + out.length / opts.fps, data: b.subarray(i, i + n), w: opts.width, h: opts.height });
    return out;
  },
  audioPcm: async (opts) => { const b = await ipcRenderer.invoke('audio:pcm', opts); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); },
  trackObject: (payload) => ipcRenderer.invoke('track:run', payload),
  cancelTracking: () => ipcRenderer.invoke('track:cancel'),
  exportBegin: (opts) => ipcRenderer.invoke('export:begin', opts),
  exportFrames: (requests) => ipcRenderer.invoke('export:frames', requests),
  exportWrite: (data) => ipcRenderer.invoke('export:write', data),
  exportFinish: () => ipcRenderer.invoke('export:finish'),
  exportCancel: () => ipcRenderer.invoke('export:cancel'),
  showItem: (p) => ipcRenderer.invoke('shell:showItem', p),
  onTaskProgress: (cb) => {
    const h = (_e, p) => cb(p);
    ipcRenderer.on('task:progress', h);
    return () => ipcRenderer.removeListener('task:progress', h);
  },
  mediaUrl: (p) => `media://local/${encodeURIComponent(p)}`,
});
