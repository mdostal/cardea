// A recovery snapshot belongs to the whole install. Keep its salt out of the public manifest.
import { chmodSync, copyFileSync, linkSync, lstatSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { installSharedMemory } from '../settings/install.js';
import {
  INSTALL_DIR,
  INSTALL_MEMORY_APPLICATION_ID,
  INSTALL_MEMORY_DB,
  INSTALL_MEMORY_MIGRATIONS,
} from '../store/install-memory-store.js';
import { migrate } from '../store/migrate.js';
import type { ReceptionistStore } from '../store/receptionist-store.js';
import { openStore, type Store } from '../store/sqlite.js';
import type { SystemStore } from '../store/system-store.js';

export const MEMORY_SNAPSHOT = 'install-memory.db';

export async function snapshotMemory(dir: string, store: ReceptionistStore, sys: SystemStore) {
  const dest = join(dir, MEMORY_SNAPSHOT);
  if (!store.installMemory?.vacuumInto) throw new Error('Install memory snapshot unavailable.');
  await store.installMemory.vacuumInto(dest);
  chmodSync(dest, 0o600);
  const copy = await openStore(dest, { applicationId: INSTALL_MEMORY_APPLICATION_ID });
  try {
    await copy.run("insert into meta (key,value) values ('recovery_salt',?), ('recovery_shared',?)", [
      sys.contactSalt,
      String(installSharedMemory(await sys.installSettings())),
    ]);
  } finally {
    await copy.close();
  }
}

async function metadata(store: Store, key: string) {
  return (await store.get<{ value: string }>('select value from meta where key = ?', [key]))?.value;
}

export async function stageMemory(source: string, work: string, desk: Store) {
  const src = join(source, MEMORY_SNAPSHOT);
  if (!lstatSync(src, { throwIfNoEntry: false })?.isFile()) throw new Error('Missing install memory snapshot.');
  const path = join(work, MEMORY_SNAPSHOT);
  copyFileSync(src, path);
  chmodSync(path, 0o600);
  const copy = await openStore(path, { applicationId: INSTALL_MEMORY_APPLICATION_ID });
  try {
    await migrate(copy, INSTALL_MEMORY_MIGRATIONS);
    const instanceId = z.uuid().parse(await metadata(copy, 'instance_id'));
    if (instanceId !== (await metadata(desk, 'instance_id')))
      throw new Error('Backup databases belong to different installs.');
    const contactSalt = z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .parse(await metadata(copy, 'recovery_salt'));
    const shared = z.enum(['true', 'false']).parse(await metadata(copy, 'recovery_shared'));
    await copy.run("delete from meta where key in ('recovery_salt','recovery_shared')");
    return { instanceId, contactSalt, shared, path };
  } finally {
    await copy.close();
  }
}

export async function originalDeskId(store: Store, instanceId: string) {
  if ((await metadata(store, 'instance_id')) === instanceId)
    return z.uuid().parse(await metadata(store, 'receptionist_id'));
  return undefined;
}

/** Publish only a closed, migrated snapshot. link refuses even a concurrently created database. */
export function publishMemory(home: string, path: string) {
  const dir = join(home, INSTALL_DIR);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!lstatSync(dir).isDirectory()) throw new Error('Invalid install directory.');
  const dest = join(dir, INSTALL_MEMORY_DB);
  for (const suffix of ['-wal', '-shm', '-journal']) {
    if (lstatSync(dest + suffix, { throwIfNoEntry: false }))
      throw new Error('Existing memory journal. Restore into an empty home.');
  }
  linkSync(path, dest);
  rmSync(path);
  return dest;
}
