import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { defineConfig, type Plugin } from 'vite';
import preact from '@preact/preset-vite';

/** Writes sw.js with the list of built files, so the installed app opens offline. */
function serviceWorker(): Plugin {
  return {
    name: 'dogear-sw',
    apply: 'build',
    // After Vite's own steps, which drop chunks that turned out to hold only CSS: with one of
    // those still on the list, no browser could install the service worker.
    generateBundle: { order: 'post', handler(_opts, bundle) {
      // Precache the app itself; code-language modes and other lazy chunks are cached when first used.
      const entry = Object.values(bundle).find((c) => c.type === 'chunk' && c.isEntry);
      const keep = new Set<string>();
      const walk = (name: string) => {
        if (keep.has(name)) return;
        keep.add(name);
        const c = bundle[name];
        if (c && c.type === 'chunk') for (const i of c.imports) walk(i);
      };
      if (entry) walk(entry.fileName);
      const files = Object.keys(bundle)
        .filter((f) => !f.endsWith('.map') && f !== 'index.html')
        .filter((f) => keep.has(f) || /\.(css|woff2)$/.test(f) || /markdown|katex/.test(f))
        .map((f) => `/${f}`);
      const publicDir = path.resolve(__dirname, 'web/public');
      const extra = ['/manifest.webmanifest', '/favicon.svg', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/apple-touch-icon.png'].filter((f) =>
        fs.existsSync(path.join(publicDir, f)),
      );
      const assets = [...new Set([...files, ...extra])];
      const version = crypto.createHash('sha256').update(assets.join('\n')).digest('hex').slice(0, 12);
      const template = fs.readFileSync(path.resolve(__dirname, 'web/sw.template.js'), 'utf8');
      this.emitFile({
        type: 'asset',
        fileName: 'sw.js',
        source: template.replace('__VERSION__', version).replace('__ASSETS__', JSON.stringify(assets)),
      });
    } },
    writeBundle(opts) {
      const sw = fs.readFileSync(path.join(opts.dir!, 'sw.js'), 'utf8');
      const missing = (JSON.parse(/const ASSETS = (\[.*?\]);/s.exec(sw)![1]) as string[]).filter((f) => !fs.existsSync(path.join(opts.dir!, f)));
      if (missing.length) this.error(`sw.js lists files that aren't there, so it couldn't be installed: ${missing.join(', ')}`);
    },
  };
}

export default defineConfig({
  root: 'web',
  plugins: [preact(), serviceWorker()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 1500,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': { target: 'http://localhost:3643', ws: true, changeOrigin: false },
      '/healthz': 'http://localhost:3643',
    },
  },
});
