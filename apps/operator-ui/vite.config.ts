// Build and development server for the operator UI.
//
// The production bundle is static and self-contained: no inline script or style, nothing loaded from
// another address (the operator listener serves it under a strict CSP, see `ui-auth-session`).
//
// Development only: `vite dev` proxies `/api` to the operator listener (`CARDEA_HOST`:`CARDEA_PORT`,
// default 127.0.0.1:8752) and adds the `Authorization` header read from the header file named by the
// development variable below (`cardea token show --header-file` writes one). Nothing of this reaches
// `dist`; `test/build/dist-scan.test.ts` fails the build if the variable's name appears there.
import { readFileSync } from 'node:fs';
import react from '@vitejs/plugin-react';
import { defineConfig, type ProxyOptions } from 'vite';

const DEV_HEADER_FILE = 'CARDEA_UI_DEV_HEADER_FILE';

/** Reads `Authorization: Bearer <token>` from a curl-style header file. */
export function readDevHeader(path: string): string | null {
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const match = /^authorization:\s*(.+)$/i.exec(line.trim());
    if (match?.[1]) return match[1].trim();
  }
  return null;
}

function devProxy(): Record<string, ProxyOptions> {
  const host = process.env.CARDEA_HOST && process.env.CARDEA_HOST !== '0.0.0.0' ? process.env.CARDEA_HOST : '127.0.0.1';
  const port = process.env.CARDEA_PORT ?? '8752';
  const headerFile = process.env[DEV_HEADER_FILE];
  return {
    '/api': {
      target: `http://${host}:${port}`,
      configure(proxy) {
        proxy.on('proxyReq', (request) => {
          // Read per request so a rotated token is picked up without a restart.
          const value = headerFile ? readDevHeader(headerFile) : null;
          if (value) request.setHeader('authorization', value);
        });
      },
    },
  };
}

export default defineConfig(({ command }) => ({
  plugins: [react()],
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    // Every asset is a file of its own, so the CSP needs no `data:` script or style.
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
  },
  server: command === 'serve' ? { host: '127.0.0.1', proxy: devProxy() } : undefined,
}));
