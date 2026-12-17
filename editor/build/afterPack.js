// electron-builder hook: drop binaries the packaged platform never loads
// (other OSes / CPU architectures, NVIDIA CUDA providers, the browser ONNX runtime).
const fs = require('fs');
const path = require('path');

const ARCH = { 0: 'ia32', 1: 'x64', 2: 'armv7l', 3: 'arm64', 4: 'universal' };

module.exports = async function afterPack(context) {
  const platform = context.electronPlatformName; // darwin | win32 | linux
  const arch = ARCH[context.arch] || 'x64';
  const app = platform === 'darwin'
    ? path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources', 'app')
    : path.join(context.appOutDir, 'resources', 'app');
  const nm = path.join(app, 'node_modules');
  const rm = (p) => fs.rmSync(p, { recursive: true, force: true });
  const keepOnly = (dir, keep) => {
    if (!fs.existsSync(dir)) return;
    for (const d of fs.readdirSync(dir)) if (d !== keep) rm(path.join(dir, d));
  };

  rm(path.join(nm, 'onnxruntime-web')); // the Node build of transformers.js bundles what it needs
  const ort = path.join(nm, 'onnxruntime-node', 'bin');
  if (fs.existsSync(ort)) {
    for (const napi of fs.readdirSync(ort)) {
      keepOnly(path.join(ort, napi), platform);
      keepOnly(path.join(ort, napi, platform), arch);
      const libDir = path.join(ort, napi, platform, arch);
      if (fs.existsSync(libDir)) {
        for (const f of fs.readdirSync(libDir)) if (/providers_(cuda|tensorrt)/.test(f)) rm(path.join(libDir, f));
      }
    }
  }
  const probe = path.join(nm, 'ffprobe-static', 'bin');
  keepOnly(probe, platform);
  keepOnly(path.join(probe, platform), arch);
};
