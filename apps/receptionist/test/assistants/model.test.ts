// PANT-3378 (s20-character-library): an assistant wears a library character by id (`character`), which
// replaces `characterOf` (a receptionist). S20.52: an assistant that still has `characterOf` after the library
// migration fails to load, with a message naming the field.
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { characterIdField } from '../../src/assistants/model.js';
import { AssistantLoadError, AssistantsError, readAssistants, writeAssistant } from '../../src/assistants/store.js';
import { defaultCharacterDir } from '../../src/character/default.js';
import { CHARACTER_LIBRARY_MARKER } from '../../src/character/library-migration.js';
import { importCharacterFromFolder } from '../../src/character/store.js';
import type { HomePath } from '../../src/home/resolve.js';
import { migrate } from '../../src/store/migrate.js';
import { openStore } from '../../src/store/sqlite.js';
import { INSTANCE_DB, REGISTRY_APPLICATION_ID, REGISTRY_MIGRATIONS } from '../../src/store/system-store.js';
import { settingsHome } from '../settings/helpers.js';

async function sql(home: HomePath, statement: string, params: unknown[] = []): Promise<void> {
  const store = await openStore(join(home, INSTANCE_DB), { applicationId: REGISTRY_APPLICATION_ID });
  try {
    await migrate(store, REGISTRY_MIGRATIONS);
    await store.run(statement, params as never);
  } finally {
    await store.close();
  }
}

describe('an assistant wears a library character (PANT-3378)', () => {
  it('names it by a library id, never by a receptionist or a path', () => {
    expect(characterIdField.safeParse('default').success).toBe(true);
    expect(characterIdField.safeParse('chr_0123456789abcdef').success).toBe(true);
    for (const value of ['studio', '../studio', 'chr_xyz', 'CHR_0123456789ABCDEF', '']) {
      expect(characterIdField.safeParse(value).success, value).toBe(false);
    }
  });

  it('refuses a character the library does not hold', async () => {
    const h = await settingsHome();
    await expect(
      writeAssistant(h.home, { slug: 'ada', name: 'Ada', personality: {}, character: 'chr_0123456789abcdef' }),
    ).rejects.toMatchObject({ code: 'unknown_character' });
    await expect(
      writeAssistant(h.home, { slug: 'ada', name: 'Ada', personality: {}, character: 'chr_0123456789abcdef' }),
    ).rejects.toBeInstanceOf(AssistantsError);
  });

  it('S20.52: an assistant with characterOf after the migration fails to load, naming the field', async () => {
    const h = await settingsHome();
    importCharacterFromFolder(h.home, 'studio', defaultCharacterDir(), { adapter: 'default', source: 'default' });
    await writeAssistant(h.home, { slug: 'ada', name: 'Ada', personality: {}, character: 'default' });
    // The migration has run (opening the registry runs it); then something writes the old field back.
    await sql(h.home, "update assistants set character_of = 'studio' where slug = 'ada'");

    const failed = readAssistants(h.home);
    await expect(failed).rejects.toBeInstanceOf(AssistantLoadError);
    await expect(readAssistants(h.home)).rejects.toThrow(/characterOf/);
    await expect(readAssistants(h.home)).rejects.toThrow(/Assistant ada/);
  });

  it('reads characterOf once, before the migration, as the character that receptionist wears', async () => {
    const h = await settingsHome();
    importCharacterFromFolder(h.home, 'studio', defaultCharacterDir(), { adapter: 'default', source: 'default' });
    await writeAssistant(h.home, { slug: 'ada', name: 'Ada', personality: {}, character: null });
    await sql(h.home, "update assistants set character_of = 'studio' where slug = 'ada'");
    await sql(h.home, 'delete from meta where key = ?', [CHARACTER_LIBRARY_MARKER]);

    const ada = (await readAssistants(h.home)).assistants.find((a) => a.slug === 'ada');
    expect(ada?.character).toBe('default');
    // The migration cleared the old field: a second read is the same.
    expect((await readAssistants(h.home)).assistants.find((a) => a.slug === 'ada')?.character).toBe('default');
  });
});
