import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: 'src/renderer',
  base: './',
  plugins: [react()],
  server: { port: 5173, strictPort: true },
  build: {
    outDir: '../../dist',
    emptyOutDir: true,
    target: 'es2022',
    // electron/tracker.js is CommonJS shared with the desktop main process.
    commonjsOptions: { include: [/node_modules/, /electron[\\/]tracker\.js$/] },
  },
  worker: { format: 'es' },
});
