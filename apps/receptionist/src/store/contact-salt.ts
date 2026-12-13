// The contact-id salt of one receptionist (s1-wizard-e2e). A contact id is the caller's address
// hashed with this salt, so one caller has one id in one receptionist and an id says nothing about
// the number behind it. The salt is made once, on first use, and kept in the receptionist's own
// file; it is never printed, logged or returned by an operation.
import { randomBytes } from 'node:crypto';
import type { Store } from './sqlite.js';

const KEY = 'contact_salt';

/** The receptionist's salt, created when it has none yet. */
export async function ensureContactSalt(store: Store): Promise<string> {
  const read = () => store.get<{ value: string }>('select value from meta where key = ?', [KEY]);
  const found = await read();
  if (found !== undefined) return found.value;
  await store.run('insert into meta (key, value) values (?, ?) on conflict (key) do nothing', [
    KEY,
    randomBytes(32).toString('hex'),
  ]);
  const made = await read();
  if (made === undefined) throw new Error('the contact salt could not be stored');
  return made.value;
}
