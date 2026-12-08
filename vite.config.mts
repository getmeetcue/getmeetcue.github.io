import { defineConfig } from 'vite';

export default defineConfig({
  root: 'site',
  server: {
    port: 5199,
    strictPort: true,
    fs: { allow: ['..'], deny: ['.env', '.env.*', '**/.git/**'] },
  },
});
