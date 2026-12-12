import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

// Tests run against the engine source, so a single package test needs no prior build.
const resolve = {
  alias: [
    { find: /^@cardea\/conversation$/, replacement: here('./packages/conversation/src/index.ts') },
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
    // Process-spawning and store tests need headroom on a saturated build host.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});

export default defineConfig({
  test: {
    projects: [
      project('engine', './packages/conversation'),
      project('application', './apps/receptionist'),
      project('root', '.'),
    ],
  },
});
