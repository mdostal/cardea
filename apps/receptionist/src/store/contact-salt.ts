// The contact-id salt of one install (D58, s8-install-contact-identity). A contact id is the
// caller's address hashed with this salt, so one caller has the same id at every receptionist of
// one install and a different id in another install; an id says nothing about the number behind it.
// The salt is made once, on first open of `instance.db`, and kept in `instance.db` `meta`; it is
// never printed, logged or returned by an operation.
import { randomBytes } from 'node:crypto';
import type { Store } from './sqlite.js';

export const CONTACT_SALT_KEY = 'contact_salt';

export type ContactSaltStore = Store & { readonly contactSalt?: string };

/**
 * The install's contact salt. When `store` is a `ReceptionistStore` (opened against `instance.db`),
 * returns the install salt attached from `instance.db`. When `store` is `instance.db` itself (or a
 * standalone test database with no registry), reads or creates `meta.contact_salt` in `store`.
 */
export async function ensureContactSalt(store: ContactSaltStore): Promise<string> {
  if (typeof store.contactSalt === 'string' && store.contactSalt.length > 0) {
    return store.contactSalt;
  }
  const read = () => store.get<{ value: string }>('select value from meta where key = ?', [CONTACT_SALT_KEY]);
  const found = await read();
  if (found !== undefined) return found.value;
  await store.run('insert into meta (key, value) values (?, ?) on conflict (key) do nothing', [
    CONTACT_SALT_KEY,
    randomBytes(32).toString('hex'),
  ]);
  const made = await read();
  if (made === undefined) throw new Error('the contact salt could not be stored');
  return made.value;
}
