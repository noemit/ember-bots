import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

/**
 * Builds the standalone E2EE Guest SPA directly into `packages/share-relay/public/`
 * so Cloudflare Workers Static Assets serves `/s/<shareId>` at the edge.
 */
export default defineConfig({
  base: '/',
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  build: {
    outDir: 'packages/share-relay/public',
    emptyOutDir: true,
    rollupOptions: {
      input: fileURLToPath(new URL('./guest.html', import.meta.url)),
    },
  },
});
