// The Vitest configuration of the Ariadne judge (PANT-2703). `scripts/research/ariadne-judge` runs it; `npm test`
// and `scripts/verify` never collect it. The test install comes from the receptionist's test support (the same
// fakes as `apps/operator-ui/e2e/real-service.e2e.ts`), which needs Vitest.
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const engine = (file: string) => here(`../../packages/conversation/src/${file}`);

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@cardea\/conversation$/, replacement: engine('index.ts') },
      { find: /^@cardea\/conversation\/public$/, replacement: engine('public.ts') },
      { find: /^@cardea\/conversation\/testing$/, replacement: engine('testing/index.ts') },
    ],
  },
  test: {
    root: here('../..'),
    include: ['scripts/research/ariadne-judge.e2e.ts'],
    environment: 'node',
    setupFiles: [here('../../test/setup.ts')],
    // A crawl of both sizes, the contrast pass and the digest take a while.
    testTimeout: 3 * 60 * 60_000,
    hookTimeout: 120_000,
  },
});
