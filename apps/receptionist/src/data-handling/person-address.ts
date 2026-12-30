// Whose address a row holds. By itself: the install's own store asks it, and that store is reached from everywhere,
// also from code that must never come near what the operator thinks of a person.
import { deriveContactId } from '../contracts/contact.js';
import { addressIds } from '../outgoing/record.js';

/** Something a rating was made of: a mail thread or a booking. */
export interface RatedItem {
  readonly kind: 'booking' | 'thread';
  readonly channel: string;
  readonly id: string;
}

/** The contact ids a written address (mail, phone number or profile link) can have. */
export function idsOfAddress(salt: string, raw: string | null): string[] {
  const address = raw?.trim() ?? '';
  if (address === '') return [];
  if (address.startsWith('https://')) return [deriveContactId(salt, 'linkedin', address)];
  return addressIds(salt, address.includes('@') ? { email: address } : { phone: address });
}

/** Whether a written address (mail, phone number or profile link) is one of these contacts. */
export function addressTest(salt: string, contactIds: Iterable<string>): (address: string | null) => boolean {
  const ids = new Set(contactIds);
  const known = new Map<string, boolean>();
  return (raw) => {
    const address = raw?.trim() ?? '';
    if (address === '') return false;
    let theirs = known.get(address);
    if (theirs === undefined) {
      theirs = idsOfAddress(salt, address).some((id) => ids.has(id));
      known.set(address, theirs);
    }
    return theirs;
  };
}
