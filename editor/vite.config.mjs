import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// electron/tracker.js and electron/speedcurve.js are CommonJS so the desktop main process can require them;
// this turns their `module.exports = { ... }` into ES exports for the renderer (dev server and build).
const sharedCjs = {
  name: 'clipforge-shared-cjs',
  transform(code, id) {
    if (!/electron[\\/](tracker|speedcurve)\.js$/.test(id)) return null;
    return code
      .replace(/const (\w+) = require\([^)]*\);?/g, '')
      .replace(/module\.exports\s*=\s*\{([^}]*)\};?/, 'export {$1};\nexport default {$1};');
  },
};

export default defineConfig({
  root: 'src/renderer',
  base: './',
  plugins: [sharedCjs, react()],
  server: { port: 5173, strictPort: true },
  build: {
    outDir: '../../dist',
    emptyOutDir: true,
    target: 'es2022',
  },
  worker: { format: 'es', plugins: () => [sharedCjs] },
});
