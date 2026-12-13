import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { HomePath } from '../../src/home/resolve.js';
import { removeReceptionist } from '../../src/lifecycle/remove.js';
import { RECEPTIONIST_REMOVED } from '../../src/log/audit.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { makeScratchTracker, seedReceptionist } from './helpers.js';

const { scratch, cleanup } = makeScratchTracker();
afterEach(cleanup);

describe('receptionist.remove resume (M5.82)', () => {
  it('interrupted removal can be finished', async () => {
    const home = scratch('cardea-m582-home-') as HomePath;
    const { slug, dir } = await seedReceptionist(home, 'alpha', {
      adapterFile: { dir: 'adapters/memory', name: 'state.json', content: '{}' },
    });

    // Inject a crash after `removing` is set and after half the files are deleted.
    await expect(
      removeReceptionist(home, {
        slug,
        via: 'cli',
        now: true,
        hooks: {
          onBeforeDeleteDir(targetDir) {
            rmSync(join(targetDir, 'adapters'), { recursive: true, force: true });
            throw new Error('simulated crash mid-delete');
          },
        },
      }),
    ).rejects.toThrow('simulated crash mid-delete');

    // Registry row is still present in `removing` state.
    const sysMid = await openSystemStore(home);
    try {
      const row = await sysMid.getReceptionist(slug);
      expect(row?.state).toBe('removing');
    } finally {
      await sysMid.close();
    }

    // Running removal again completes it cleanly.
    const resumed = await removeReceptionist(home, { slug, via: 'cli', now: true });
    expect(resumed.ok).toBe(true);
    expect(existsSync(dir)).toBe(false);

    const sysAfter = await openSystemStore(home);
    try {
      expect(await sysAfter.getReceptionist(slug)).toBeUndefined();
      const audit = await sysAfter.listSystemAudit();
      expect(audit.some((e) => e.kind === RECEPTIONIST_REMOVED && e.receptionistSlug === 'alpha')).toBe(true);
    } finally {
      await sysAfter.close();
    }
  });
});
