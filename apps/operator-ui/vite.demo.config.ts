// The browser demo's build (PANT-3399): the same screens as `dist`, on the demo client, written to
// `dist-demo`. No service worker: the demo is a page to click through, not an installed app, and it
// may be hosted under any path. Like `dist`, nothing inline and nothing from another address, so
// `cardea demo` serves it under the operator UI's CSP.
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/** The demo's page is `demo.html` in the source, beside the app's `index.html`; in the build it is the index. */
function demoIndex(): Plugin {
  return {
    name: 'cardea-demo-index',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const page = bundle['demo.html'];
      if (page) page.fileName = 'index.html';
    },
  };
}

export default defineConfig({
  plugins: [react(), demoIndex()],
  base: './',
  build: {
    outDir: 'dist-demo',
    emptyOutDir: true,
    sourcemap: false,
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
    rollupOptions: { input: { index: 'demo.html' } },
  },
});
