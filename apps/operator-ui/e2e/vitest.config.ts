// Runs the browser runs against the real service (`npm run ui:e2e:service -w @cardea/operator-ui`, and the phone
// path of `npm run ui:e2e:phone`, each naming its files).
// Verify runs this separately from the unit tests. The service and its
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
    maxWorkers: 1,
    root: here('..'),
    include: [
      'e2e/real-service.e2e.ts',
      'e2e/open-here.e2e.ts',
      'e2e/pwa-install.e2e.ts',
      'e2e/phone-path.e2e.ts',
      'e2e/adapter-key.e2e.ts',
      'e2e/thinking.e2e.ts',
      'e2e/gmail-connect.e2e.ts',
      'e2e/google-calendar-connect.e2e.ts',
      'e2e/calendar-connect.e2e.ts',
      'e2e/talk-voice.e2e.ts',
      'e2e/spoken-setup.e2e.ts',
      'e2e/customize.e2e.ts',
      'e2e/room-sound.e2e.ts',
      'e2e/keyboard-walk.e2e.ts',
      'e2e/home-layout.e2e.ts',
      'e2e/everyone.e2e.ts',
      'e2e/insights.e2e.ts',
      'e2e/live-for-all.e2e.ts',
      'e2e/live-face.e2e.ts',
      'e2e/live-face-interrupt.e2e.ts',
      'e2e/own-phone.e2e.ts',
      'e2e/who-answers.e2e.ts',
      'e2e/setup-pages.e2e.ts',
      'e2e/meet-panel.e2e.ts',
      'e2e/one-page.e2e.ts',
    ],
    environment: 'node',
    setupFiles: [here('../../../test/setup.ts')],
    testTimeout: 180_000,
    hookTimeout: 60_000,
    // Vitest's own second is less than a page takes to load on a busy machine; the pages wait 20 s too.
    expect: { poll: { timeout: 20_000 } },
  },
});
