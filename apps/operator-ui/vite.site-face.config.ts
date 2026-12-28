// The website's face (PANT-3713): one small script the public site loads, `face.js`, with the 3D view in a
// separate chunk fetched only when a visitor asks for it. Written to `dist-site-face`; `scripts/site-build`
// copies it under the page's `face/`. Nothing inline and nothing from another address, so the page's CSP
// (`script-src 'self'`, `connect-src 'none'`) holds: the 3D head is built in code, not fetched.
import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  publicDir: false,
  build: {
    outDir: 'dist-site-face',
    emptyOutDir: true,
    sourcemap: false,
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
    target: 'es2022',
    // The 3D chunk is three.js, fetched only when a visitor presses "Show in 3D".
    chunkSizeWarningLimit: 1000,
    rollupOptions: {
      input: { face: 'src/site-face/entry.ts' },
      output: {
        entryFileNames: '[name].js',
        chunkFileNames: 'face-[name]-[hash].js',
        assetFileNames: 'face-[name]-[hash][extname]',
      },
    },
  },
});
