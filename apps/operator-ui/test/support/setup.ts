// Runs before every operator-ui test file (after the repository's own test/setup.ts).
// Files that ask for `@vitest-environment node` (tokens, build scans) have no window, so the DOM
// helpers only run where there is one.
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';
import { mockViewport } from './viewport';

const hasDom = typeof window !== 'undefined';

if (hasDom) mockViewport(400);

afterEach(() => {
  if (!hasDom) return;
  cleanup();
  mockViewport(400);
});
