// PANT-4061: an operator's data waits for the disk; only a test's throwaway home does not.
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { waitsForDisk } from '../../src/home/durable.js';
import { openStore } from '../../src/store/sqlite.js';
import { makeHome } from '../store/fixtures.js';

afterEach(() => {
  vi.unstubAllEnvs();
});

/** SQLite's own name for it: 2 (full) waits for the disk on every commit, 0 never does. */
async function synchronous(): Promise<number | undefined> {
  const store = await openStore(join(makeHome(), 'probe.db'));
  try {
    return (await store.get<{ synchronous: number }>('pragma synchronous'))?.synchronous;
  } finally {
    await store.close();
  }
}

describe('waiting for the disk', () => {
  it('waits on every commit in an operator’s install', async () => {
    for (const value of ['', '0', 'true']) {
      vi.stubEnv('CARDEA_TEST', value);
      expect(waitsForDisk(), `CARDEA_TEST=${value}`).toBe(true);
      expect(await synchronous(), `CARDEA_TEST=${value}`).toBe(2);
    }
    expect(waitsForDisk({})).toBe(true);
  });

  it('does not wait in a test’s home', async () => {
    expect(waitsForDisk()).toBe(false);
    expect(await synchronous()).toBe(0);
  });
});
