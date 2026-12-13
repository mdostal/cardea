// Runs the one browser run against the real service (`npm run ui:e2e:service -w @cardea/operator-ui`).
// It has its own configuration so `npm test` and `scripts/verify` never collect it. The service and its
// fake carrier come from the receptionist's test support, which needs Vitest.
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const engine = (file: string) => here(`../../../packages/conversation/src/${file}`);

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@cardea\/conversation$/, replacement: engine('index.ts') },
      { find: /^@cardea\/conversation\/public$/, replacement: engine('public.ts') },
      { find: /^@cardea\/conversation\/testing$/, replacement: engine('testing/index.ts') },
    ],
  },
  test: {
    root: here('..'),
    include: ['e2e/real-service.e2e.ts'],
    environment: 'node',
    setupFiles: [here('../../../test/setup.ts')],
    testTimeout: 180_000,
    hookTimeout: 60_000,
  },
});
