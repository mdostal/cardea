// The files of the whole install, open for reading together (s46-gate, D181): what was last said to a person is known
// only when every receptionist's record can be read.
import { StoppedError } from '../contracts/outgoing.js';
import { type ReceptionistStore, readReceptionistFile } from '../store/receptionist-store.js';
import { MOVED_AWAY, SETUP_INCOMPLETE } from '../store/system-store.js';
import type { InstallFile } from './person.js';

export const UNREADABLE = (what: string) =>
  `Not sent: ${what} could not be read, so it is not known what was last said to this person. Nothing goes out until it can be read. Run cardea doctor.`;

export const installOf = (store: ReceptionistStore): NonNullable<ReceptionistStore['install']> => {
  if (store.install === undefined) throw new StoppedError(UNREADABLE('this install'));
  return store.install;
};

/**
 * Runs `read` over the file of every receptionist, all open at once; the store's own file is the first. A receptionist
 * that is blocked counts as a record that cannot be read. Three have none to read or are fine as they are: one whose
 * setup never ended has spoken to nobody, one being removed is gone, and one that moved away keeps a readable file.
 */
export async function withInstallFiles<T>(
  store: ReceptionistStore,
  read: (files: InstallFile[]) => Promise<T>,
  warn: (error: unknown, message: string) => void = () => {},
): Promise<T> {
  const install = installOf(store);
  const others = (await install.listReceptionists()).filter(
    (row) =>
      row.id !== store.receptionistId &&
      row.state !== 'removing' &&
      !(row.state === 'blocked' && row.lastError === SETUP_INCOMPLETE),
  );
  const blocked = others.find((row) => row.state === 'blocked' && row.lastError !== MOVED_AWAY);
  if (blocked !== undefined) throw new StoppedError(UNREADABLE(`the record of ${blocked.slug}`));
  const open = async (files: InstallFile[], n: number): Promise<T> => {
    const next = others[n];
    if (next === undefined) return read(files);
    let reached = false;
    try {
      return await readReceptionistFile(install.home, next.slug, async (db) => {
        // The first read says whether the file can be read at all.
        await db.get('select 1 from message_record limit 1');
        reached = true;
        return open([...files, { receptionistId: next.id, db }], n + 1);
      });
    } catch (error) {
      if (reached) throw error;
      warn(error, 'the record of a receptionist could not be read before sending');
      throw new StoppedError(UNREADABLE(`the record of ${next.slug}`));
    }
  };
  return open([{ receptionistId: store.receptionistId, db: store }], 0);
}
