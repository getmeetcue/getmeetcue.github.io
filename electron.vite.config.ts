import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const CSP =
  "default-src 'self'; script-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'";

export default defineConfig({
  main: {
    build: {
      rollupOptions: {
        input: {
          index: 'src/main/index.ts',
          voices: 'src/main/speakers/worker.ts',
          extract: 'src/main/attachments/worker.ts',
        },
      },
    },
  },
  // A sandboxed preload must be a single CommonJS file.
  preload: { build: { rollupOptions: { output: { format: 'cjs', entryFileNames: 'index.js' } } } },
  renderer: {
    plugins: [
      react(),
      tailwindcss(),
      {
        // Not in dev: hot reload relies on inline scripts and a websocket.
        name: 'csp',
        apply: 'build',
        transformIndexHtml: () => [
          {
            tag: 'meta',
            attrs: { 'http-equiv': 'Content-Security-Policy', content: CSP },
            injectTo: 'head-prepend',
          },
        ],
      },
    ],
  },
});
