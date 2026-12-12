import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openReceptionistStore, RECEPTIONIST_APPLICATION_ID } from '../../src/store/receptionist-store.js';
import { RECEPTIONISTS_DIR } from '../../src/store/slug.js';
import { openStore } from '../../src/store/sqlite.js';
import { INSTANCE_DB, openSystemStore } from '../../src/store/system-store.js';
import { addReceptionist, makeHome, onCleanup, receptionistDbPath, slug } from './fixtures.js';

async function setup() {
  const home = makeHome();
  const registry = await openSystemStore(home);
  onCleanup(() => registry.close().catch(() => undefined));
  const a = await addReceptionist(home, registry, 'alpha');
  const b = await addReceptionist(home, registry, 'bravo');
  return { home, registry, a, b };
}

describe('openReceptionistStore (B2.7)', () => {
  it('opens its own file', async () => {
    const { home, registry, b } = await setup();
    const store = await openReceptionistStore(home, b.slug, registry);
    onCleanup(() => store.close());
    expect(store.receptionistId).toBe(b.id);
    expect(await store.get('pragma application_id')).toEqual({ application_id: RECEPTIONIST_APPLICATION_ID });
    expect(await store.get('pragma journal_mode')).toEqual({ journal_mode: 'wal' });
    expect(await store.get('pragma foreign_keys')).toEqual({ foreign_keys: 1 });
  });

  it('wrong-file guard', async () => {
    const { home, registry, b } = await setup();
    const bravo = receptionistDbPath(home, 'bravo');
    const open = () => openReceptionistStore(home, b.slug, registry);

    // Another receptionist's file in bravo's place.
    renameSync(bravo, `${bravo}.orig`);
    copyFileSync(receptionistDbPath(home, 'alpha'), bravo);
    await expect(open()).rejects.toMatchObject({ code: 'wrong_receptionist_id' });

    // A SQLite file that is not a receptionist file.
    rmSync(bravo);
    const stranger = await openStore(bravo);
    await stranger.exec('create table meta (key text primary key, value text not null)');
    await stranger.close();
    await expect(open()).rejects.toMatchObject({ code: 'wrong_application_id' });

    // Bravo's own file, but from another instance.
    rmSync(bravo);
    renameSync(`${bravo}.orig`, bravo);
    const own = await openStore(bravo, { applicationId: RECEPTIONIST_APPLICATION_ID });
    const instance = await own.get<{ value: string }>("select value from meta where key = 'instance_id'");
    await own.run("update meta set value = ? where key = 'instance_id'", [randomUUID()]);
    await own.close();
    await expect(open()).rejects.toMatchObject({ code: 'wrong_instance_id' });

    // Restored, it opens again.
    const fixed = await openStore(bravo, { applicationId: RECEPTIONIST_APPLICATION_ID });
    await fixed.run("update meta set value = ? where key = 'instance_id'", [instance?.value]);
    await fixed.close();
    await (await open()).close();
  });

  it('a registry file must be a registry', async () => {
    const { home, registry } = await setup();
    await registry.close();
    rmSync(join(home, INSTANCE_DB));
    copyFileSync(receptionistDbPath(home, 'alpha'), join(home, INSTANCE_DB));
    await expect(openSystemStore(home)).rejects.toMatchObject({ code: 'wrong_application_id' });
  });

  it('refuses an unregistered slug, a missing file and a symlinked directory', async () => {
    const { home, registry } = await setup();
    await expect(openReceptionistStore(home, slug('charlie'), registry)).rejects.toMatchObject({
      code: 'not_registered',
    });

    rmSync(receptionistDbPath(home, 'bravo'));
    await expect(openReceptionistStore(home, slug('bravo'), registry)).rejects.toMatchObject({ code: 'missing_file' });
    expect(existsSync(receptionistDbPath(home, 'bravo'))).toBe(false);

    const alphaDir = join(home, RECEPTIONISTS_DIR, 'alpha');
    renameSync(alphaDir, join(home, 'elsewhere'));
    symlinkSync(join(home, 'elsewhere'), alphaDir);
    await expect(openReceptionistStore(home, slug('alpha'), registry)).rejects.toMatchObject({
      code: 'bad_directory',
    });
  });
});
