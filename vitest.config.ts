import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';
import { BaseSequencer, type TestSpecification } from 'vitest/node';

// The longest file, two full installs, starts first: left to the end, the other workers wait for it.
class LongestFirst extends BaseSequencer {
  override async sort(files: TestSpecification[]) {
    const sorted = await super.sort(files);
    const long = (spec: TestSpecification) => spec.moduleId.endsWith('/test/scripts/pack.test.ts');
    return [...sorted.filter(long), ...sorted.filter((spec) => !long(spec))];
  }
}

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

// A new receptionist takes the zone of the machine, and the date fixtures are written for America/Chicago. The
// same zone on every host, so a build host on UTC reads "Tuesday 10 March at 2 PM" as the developer's does.
// Set here, before the workers start, so each of them has it.
process.env.TZ = 'America/Chicago';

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
    // Loading the whole service again for each of 1,300 files took as long as the tests themselves. The
    // files of a worker share it; test/setup.ts loads it anew around a file that replaces a module.
    isolate: name !== 'application',
    include: ['test/**/*.test.ts'],
    environment: 'node',
    setupFiles: [here('./test/setup.ts')],
    // Only catches hangs: a saturated build host (load 45+) slows real tests past 30 s.
    testTimeout: 120_000,
    hookTimeout: 120_000,
    // The same for a wait inside a test: the default second is too short for a file to appear on a busy host.
    expect: { poll: { timeout: 30_000 } },
  },
});

export default defineConfig({
  test: {
    sequence: { sequencer: LongestFirst },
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
          expect: { poll: { timeout: 30_000 } },
        },
      },
    ],
  },
});
