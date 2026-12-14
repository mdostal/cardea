import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

// Tests run against the engine source, so a single package test needs no prior build.
const resolve = {
  alias: [
    { find: /^@cardea\/conversation$/, replacement: here('./packages/conversation/src/index.ts') },
    { find: /^@cardea\/conversation\/public$/, replacement: here('./packages/conversation/src/public.ts') },
    { find: /^@cardea\/conversation\/testing$/, replacement: here('./packages/conversation/src/testing/index.ts') },
  ],
};

const project = (name: string, root: string) => ({
  resolve,
  test: {
    name,
    root: here(root),
    include: ['test/**/*.test.ts'],
    environment: 'node',
    setupFiles: [here('./test/setup.ts')],
    // Only catches hangs: a saturated build host (load 45+) slows real tests past 30 s.
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});

export default defineConfig({
  test: {
    projects: [
      project('engine', './packages/conversation'),
      project('application', './apps/receptionist'),
      project('root', '.'),
      {
        // The browser app: components render in happy-dom, offline, against the fakes in test/support.
        plugins: [react()],
        // For the contract tests, which start the server; no source of the app imports the engine.
        resolve,
        test: {
          name: 'operator-ui',
          root: here('./apps/operator-ui'),
          include: ['test/**/*.test.{ts,tsx}'],
          environment: 'happy-dom',
          setupFiles: [here('./test/setup.ts'), here('./apps/operator-ui/test/support/setup.ts')],
          // Rendering whole screens is slow on a saturated build host too: the same headroom as the rest.
          testTimeout: 120_000,
          hookTimeout: 120_000,
        },
      },
    ],
  },
});
