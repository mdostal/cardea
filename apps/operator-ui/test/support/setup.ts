// Runs before every operator-ui test file (after the repository's own test/setup.ts).
// Files that ask for `@vitest-environment node` (tokens, build scans) have no window, so the DOM
// helpers only run where there is one.
import { cleanup, configure } from '@testing-library/react';
import { afterEach } from 'vitest';
import { mockViewport } from './viewport';

const hasDom = typeof window !== 'undefined';

// findBy and waitFor give up after one second by default, which a busy machine can take to render a
// screen. A wait still ends as soon as its check passes (PANT-2998).
if (hasDom) configure({ asyncUtilTimeout: 5000 });
if (hasDom) mockViewport(400);

afterEach(() => {
  if (!hasDom) return;
  cleanup();
  // The app remembers the receptionist chosen last; one test's choice is not the next one's.
  window.localStorage?.removeItem('cardea-receptionist');
  mockViewport(400);
});
