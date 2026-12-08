import { execSync } from 'node:child_process';
import { resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const commit = () => {
  try {
    return execSync('git rev-parse --short HEAD').toString().trim();
  } catch {
    return 'local';
  }
};
const BUILD = `${commit()}-${Date.now()}`;

// GitHub Pages cannot send headers, so the policy is in the pages themselves.
const PAGE_POLICY =
  "default-src 'none'; style-src 'self'; img-src 'self' data:; script-src 'self'; base-uri 'none'; form-action 'none'";
const APP_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "connect-src 'self' https://api.anthropic.com wss://api.deepgram.com",
  "worker-src 'self'",
  'frame-src blob:',
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

const site: Plugin = {
  name: 'site',
  apply: 'build',
  transformIndexHtml: (_html, { path }) => [
    {
      tag: 'meta',
      attrs: {
        'http-equiv': 'Content-Security-Policy',
        content: path.startsWith('/app/') ? APP_POLICY : PAGE_POLICY,
      },
      injectTo: 'head-prepend',
    },
  ],
  generateBundle() {
    const source = JSON.stringify({ build: BUILD });
    this.emitFile({ type: 'asset', fileName: 'version.json', source });
    // Otherwise GitHub Pages hides files whose names begin with an underscore.
    this.emitFile({ type: 'asset', fileName: '.nojekyll', source: '' });
  },
};

const pages = ['index', 'privacy', 'terms', 'ru/index', 'ru/privacy', 'ru/terms', 'app/index'];

export default defineConfig({
  root: 'site',
  // The same build works at the root of a domain and in a folder of it.
  base: './',
  define: { __BUILD__: JSON.stringify(BUILD) },
  plugins: [react(), tailwindcss(), site],
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    // The policy does not allow scripts in data: addresses.
    assetsInlineLimit: 0,
    rollupOptions: {
      input: Object.fromEntries(
        pages.map((p) => [p.replace('/', '-'), resolve('site', `${p}.html`)]),
      ),
    },
  },
  worker: { format: 'es' },
  server: {
    port: 5199,
    strictPort: true,
    fs: { allow: ['..'], deny: ['.env', '.env.*', '**/.git/**'] },
  },
});
