// Shared set-up for the store tests: a fresh instance home under TMPDIR, never the default data directory.
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixtureCleanup } from '../../../../test/support/fixture-cleanup.js';
import {
  createReceptionistDatabase,
  RECEPTIONIST_DB,
  type ReceptionistStoreOptions,
} from '../../src/store/receptionist-store.js';
import {
  containedReceptionistDir,
  type HomePath,
  makeReceptionistDirExclusive,
  parseSlug,
  RECEPTIONISTS_DIR,
  type Slug,
} from '../../src/store/slug.js';
import type { SystemStore } from '../../src/store/system-store.js';

const cleanup: (() => Promise<void> | void)[] = [];

fixtureCleanup(async () => {
  for (const task of cleanup.splice(0).reverse()) await task();
});

/** Runs `task` after the current test, newest first. */
export function onCleanup(task: () => Promise<void> | void): void {
  cleanup.push(task);
}

/** A fresh, empty instance home with its `receptionists/` directory (0700). */
export function makeHome(): HomePath {
  const home = mkdtempSync(join(tmpdir(), 'cardea-home-'));
  mkdirSync(join(home, RECEPTIONISTS_DIR), { mode: 0o700 });
  onCleanup(() => rmSync(home, { recursive: true, force: true }));
  return home as HomePath;
}

export function slug(input: string): Slug {
  const parsed = parseSlug(input);
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.slug;
}

export function receptionistDbPath(home: HomePath, name: string): string {
  return join(home, RECEPTIONISTS_DIR, name, RECEPTIONIST_DB);
}

/** Builds and registers a receptionist the way the create path will (minus the `.tmp-*` rename). */
export async function addReceptionist(
  home: HomePath,
  system: SystemStore,
  name: string,
  profile: { brand?: string; blurb?: string } = {},
  opts: ReceptionistStoreOptions = {},
): Promise<{ id: string; slug: Slug }> {
  const s = slug(name);
  const dir = containedReceptionistDir(home, s);
  if (!dir.ok) throw new Error(dir.reason);
  const made = makeReceptionistDirExclusive(dir.dir);
  if (!made.ok) throw new Error(made.reason);
  const id = randomUUID();
  const input = { brand: profile.brand ?? 'Example Studio', blurb: profile.blurb ?? 'Design consulting.' };
  const store = await createReceptionistDatabase(
    dir.dir,
    { receptionistId: id, instanceId: system.instanceId, ...input },
    opts,
  );
  try {
    await system.registerReceptionist(store, { id, slug: s, ...input, actor: 'operator' });
  } finally {
    await store.close();
  }
  return { id, slug: s };
}
