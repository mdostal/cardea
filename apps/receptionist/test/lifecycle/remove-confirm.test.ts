import { existsSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import type { HomePath } from '../../src/home/resolve.js';
import { operations } from '../../src/operations/index.js';
import { ConfirmationRequiredError } from '../../src/operations/registry.js';
import type { OperationContext, OperationServices } from '../../src/operations/types.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { makeScratchTracker, seedReceptionist } from './helpers.js';

const { scratch, cleanup } = makeScratchTracker();
afterEach(cleanup);

describe('receptionist.remove confirmation (M5.83)', () => {
  it('removal needs the typed slug', async () => {
    const home = scratch('cardea-m583-home-') as HomePath;
    const { slug, dir } = await seedReceptionist(home, 'alpha');

    const ctx: OperationContext = {
      home,
      actor: 'operator',
      via: 'cli',
      services: {} as OperationServices,
    };

    // Invoking with confirmed: false fails with ConfirmationRequiredError, leaves everything intact,
    // and includes the statement of what would be erased.
    let caught: unknown;
    try {
      await operations.invoke(ctx, 'receptionist.remove', { slug }, { confirmed: false });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ConfirmationRequiredError);
    const err = caught as ConfirmationRequiredError;
    expect(err.scriptable).toBe(false);
    expect(err.description).toContain('alpha');
    expect(err.description).toContain('What is erased:');
    expect(err.description).toContain('What is NOT erased:');

    // Nothing changed on disk or in the registry.
    expect(existsSync(dir)).toBe(true);
    const sys = await openSystemStore(home);
    try {
      const row = await sys.getReceptionist(slug);
      expect(row?.state).toBe('ready');
    } finally {
      await sys.close();
    }
  });
});
