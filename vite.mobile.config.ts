import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';

/**
 * The note editor that runs inside the Android app's WebView (and the iPhone, iPad and Mac
 * apps' web view: `npm run build:apple` builds it into apple/Resources/editor). Built into the
 * Android app's assets; `npm run dev:mobile` serves it in a browser against a DogEar server
 * on :3643.
 */
export default defineConfig({
  root: 'mobile/editor',
  base: './',
  plugins: [preact()],
  build: {
    outDir: '../../android/app/src/main/assets/editor',
    emptyOutDir: true,
    target: 'es2020',
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 2000,
    modulePreload: { polyfill: false },
  },
  server: {
    port: 5174,
    proxy: {
      '/api': { target: 'http://localhost:3643', ws: true, changeOrigin: false },
      '/files': { target: 'http://localhost:3643', rewrite: (p) => p.replace(/^\/files\//, '/api/files/') },
    },
  },
});
