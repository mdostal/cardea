// How the desk names a sender's thread. By itself, so that forgetting a person can find their rows.
import { createHash } from 'node:crypto';

/** Groups items of one sender on one connection; a hash, so the sender's address is not a key. */
export function deskThreadKey(connectionId: string, profile: string): string {
  return createHash('sha256')
    .update(JSON.stringify([connectionId, profile]))
    .digest('hex');
}
