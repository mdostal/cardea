// Runs before every test file in every vitest project. Tests never touch the real data directory:
// TMPDIR points at a scratch directory for the file and every test gets a fresh CARDEA_HOME inside it.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, expect, vi } from 'vitest';
import { cleanFixtures } from './support/fixture-cleanup.js';

// The application project shares loaded modules between the test files of a worker. A file that replaces a
// module needs everything that imports it loaded anew, and must not leave the replacement behind.
const file = expect.getState().testPath;
if (file !== undefined && /\bvi\.(?:mock|doMock)\(/.test(readFileSync(file, 'utf8'))) {
  vi.resetModules();
  afterAll(() => {
    vi.resetModules();
  });
}

process.env.CARDEA_TEST = '1';

const originalTmpdir = process.env.TMPDIR;
// The one place every test process of the machine shares: test/support/free-port.ts keeps its claims there.
process.env.CARDEA_TEST_SHARED_TMP ??= tmpdir();
// Never nest a file's scratch under another file's scratch in a reused worker. Keep the prefix short:
// Chromium adds its own directory and SingletonSocket, which must fit Linux's 108-byte socket path.
const scratch = mkdtempSync(join(process.env.CARDEA_TEST_SHARED_TMP, 'ct-'));
process.env.TMPDIR = scratch;
process.env.CARDEA_HOME = mkdtempSync(join(scratch, 'home-'));

beforeEach(() => {
  process.env.CARDEA_HOME = mkdtempSync(join(scratch, 'home-'));
});

afterEach(() => {
  const home = process.env.CARDEA_HOME;
  if (home?.startsWith(scratch)) rmSync(home, { recursive: true, force: true });
});

// Registered last of these, so it runs before the home is removed.
afterEach(cleanFixtures);

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
  // The worker process may run another test file next; give it back the TMPDIR it started with.
  if (originalTmpdir === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = originalTmpdir;
  delete process.env.CARDEA_HOME;
});
