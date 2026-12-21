// The install-wide caller memory store (`<home>/install/memory.db`, D58, S8-02).
// Opened beside the receptionist files as a second SQLite connection (ATTACH stays refused).
// Holds caller cards, `memory_conversations`, `conversation_index`, `conversation_vectors`,
// `caller_last_receptionist` and the contacts outbox (`contacts_outbox`). Calls and transcripts stay in each receptionist's own file.
import { lstatSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from './migrate.js';
import type { HomePath } from './slug.js';
import { openStore, type Store, StoreOpenError } from './sqlite.js';

export const INSTALL_DIR = 'install';
export const INSTALL_MEMORY_DB = 'memory.db';

/** `pragma application_id` of `<home>/install/memory.db` ("CRM1"). */
export const INSTALL_MEMORY_APPLICATION_ID = 0x43524d31;

/** The install memory migrations, next to this module in `src/` and, after `build`, in `dist/`. */
export const INSTALL_MEMORY_MIGRATIONS = (() => {
  try {
    return fileURLToPath(new URL('./migrations/install-memory/', import.meta.url));
  } catch {
    return '';
  }
})();

export interface InstallMemoryStore extends Store {
  readonly home: HomePath;
  readonly dbPath: string;
  /** Reads the receptionist id that last handled `contactId`, or `undefined`. */
  getLastReceptionist(contactId: string): Promise<string | undefined>;
  /** Records the receptionist id that last handled `contactId`. */
  setLastReceptionist(contactId: string, receptionistId: string, at?: string): Promise<void>;
  /** Erases all install-level memory rows for `contactIds` in one transaction. */
  forgetContacts(contactIds: readonly string[]): Promise<{
    conversationsRemoved: number;
    vectorsRemoved: number;
    recordsRemoved: number;
  }>;
}

function ensureInstallDir(home: HomePath): string {
  let homeStat: ReturnType<typeof lstatSync> | undefined;
  try {
    homeStat = lstatSync(home);
  } catch {
    homeStat = undefined;
  }
  if (homeStat === undefined || homeStat.isSymbolicLink() || !homeStat.isDirectory()) {
    throw new StoreOpenError('bad_home', `${home} is not a directory; run cardea init to create the instance home`);
  }
  const dir = join(home, INSTALL_DIR);
  let dirStat: ReturnType<typeof lstatSync> | undefined;
  try {
    dirStat = lstatSync(dir);
  } catch {
    dirStat = undefined;
  }
  if (dirStat !== undefined) {
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      throw new StoreOpenError('bad_directory', `${dir} is not a directory`);
    }
  } else {
    mkdirSync(dir, { mode: 0o700 });
  }
  return dir;
}

const IN = '(select value from json_each(?))';

/** Opens `<home>/install/memory.db`, creating and migrating it when needed. */
export async function openInstallMemoryStore(
  home: HomePath,
  opts: { instanceId?: string; migrationsDir?: string } = {},
): Promise<InstallMemoryStore> {
  const dir = ensureInstallDir(home);
  const dbPath = join(dir, INSTALL_MEMORY_DB);
  const store = await openStore(dbPath, { applicationId: INSTALL_MEMORY_APPLICATION_ID });
  try {
    await migrate(store, opts.migrationsDir ?? INSTALL_MEMORY_MIGRATIONS);
    if (opts.instanceId !== undefined) {
      const existing = await store.get<{ value: string }>("select value from meta where key = 'instance_id'");
      if (existing === undefined) {
        await store.run("insert into meta (key, value) values ('instance_id', ?) on conflict (key) do nothing", [
          opts.instanceId,
        ]);
      } else if (existing.value !== opts.instanceId) {
        throw new StoreOpenError('wrong_instance_id', `${dbPath} belongs to another Cardea instance; move it aside`);
      }
    }
  } catch (error) {
    await store.close();
    throw error;
  }

  return {
    ...store,
    home,
    dbPath,
    async getLastReceptionist(contactId: string): Promise<string | undefined> {
      const row = await store.get<{ receptionist_id: string }>(
        'select receptionist_id from caller_last_receptionist where contact_id = ?',
        [contactId],
      );
      return row?.receptionist_id;
    },
    async setLastReceptionist(contactId: string, receptionistId: string, at?: string): Promise<void> {
      await store.run(
        `insert into caller_last_receptionist (contact_id, receptionist_id, updated_at)
         values (?, ?, ?)
         on conflict (contact_id) do update set
           receptionist_id = excluded.receptionist_id,
           updated_at = excluded.updated_at`,
        [contactId, receptionistId, at ?? new Date().toISOString()],
      );
    },
    async forgetContacts(contactIds: readonly string[]) {
      const unique = [...new Set(contactIds)];
      if (unique.length === 0) return { conversationsRemoved: 0, vectorsRemoved: 0, recordsRemoved: 0 };
      const contacts = JSON.stringify(unique);
      return store.transaction(async (tx) => {
        await tx.run('pragma secure_delete = on');
        const conv = await tx.run(`delete from memory_conversations where contact_id in ${IN}`, [contacts]);
        await tx.run(`delete from memory_conversations_fts where contact_id in ${IN}`, [contacts]);
        await tx.run("insert into memory_conversations_fts(memory_conversations_fts) values('optimize')");
        await tx.run(`delete from conversation_index where contact_id in ${IN}`, [contacts]);
        const vec = await tx.run(`delete from conversation_vectors where contact_id in ${IN}`, [contacts]);
        await tx.run(`delete from caller_last_receptionist where contact_id in ${IN}`, [contacts]);
        const levels = await tx.run(`delete from contact_levels where contact_id in ${IN}`, [contacts]);
        const handovers = await tx.run(`delete from handovers where contact_id in ${IN}`, [contacts]);
        // A proposal that waits to be offered to the contact book is a record about the person too (PANT-2881).
        const outbox = await tx.run(`delete from contacts_outbox where contact_id in ${IN}`, [contacts]);
        const kv = await tx.run(
          `delete from adapter_kv where exists (select 1 from json_each(?) c where instr(adapter_kv.key, c.value) > 0)`,
          [contacts],
        );
        return {
          conversationsRemoved: conv.changes,
          vectorsRemoved: vec.changes,
          recordsRemoved: kv.changes + levels.changes + handovers.changes + outbox.changes,
        };
      });
    },
  };
}
