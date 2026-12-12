// Runs before every operator-ui test file (after the repository's own test/setup.ts).
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';
import { mockViewport } from './viewport';

mockViewport(400);

afterEach(() => {
  cleanup();
  mockViewport(400);
});
