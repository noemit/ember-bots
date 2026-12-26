import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
// @ts-expect-error -- small build-only JavaScript plugin, tested through its generated worker
import { pwaBuild } from './scripts/pwa-build.mjs';

/**
 * The strict CSP in index.html protects the packaged app, but in `dev:web` it blocks Vite's inline
 * react-refresh preamble, which leaves the page blank. Drop the meta only while serving.
 */
const stripCspInDev = (): Plugin => ({
  name: 'strip-csp-in-dev',
  apply: 'serve',
  transformIndexHtml(html) {
    return html.replace(/\s*<meta[^>]*Content-Security-Policy[^>]*>/i, '');
  },
});

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss(), stripCspInDev(), pwaBuild()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // Renderer packages ship through Vite, not a second node_modules tree in app.asar.
    license: { fileName: 'renderer-licenses.md' },
  },
  server: {
    // Dev-only: lets the browser exercise the renderer against a real Hearth on this host
    // without CORS (the e2e hearth-live test proxies through here). Same-origin for the page.
    proxy: {
      '/hearth-live': {
        target: process.env.HEARTH_LIVE_URL ?? 'http://127.0.0.1:3002',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/hearth-live/, ''),
      },
    },
  },
});
