// Contact ids (s1-contracts, D10, D32): identity and memory are keyed on the
// contact and the receptionist, never on a channel session.
import { createHmac } from 'node:crypto';

/**
 * The channels a contact id is derived for. `scripted` is the scripted text adapter of the tests;
 * `meeting` is one meeting, keyed on its invitation's event uid (j3-meeting-join-contract).
 */
export type ContactIdKind = 'phone' | 'console' | 'voice-local' | 'local' | 'scripted' | 'meeting' | 'slack';

/**
 * `ct_` plus the first 24 hex characters of HMAC-SHA-256, keyed with the
 * receptionist's salt, over `kind:normalised`. Stable per receptionist,
 * different across receptionists, opaque: it never contains the number and
 * is never a channel session id.
 */
export function deriveContactId(salt: string, kind: ContactIdKind, normalised: string): string {
  const digest = createHmac('sha256', salt).update(`${kind}:${normalised}`, 'utf8').digest('hex');
  return `ct_${digest.slice(0, 24)}`;
}

/**
 * How a text channel identifies an author: the kind its contact ids are derived under, and the one
 * spelling of an account id there. The adapter's descriptor declares it and the adapter's own parts
 * carry the same `normalise`, so a command and a message derive the same id.
 */
export interface ChannelIdentity {
  readonly kind: ContactIdKind;
  normalise(externalId: string): string;
}
