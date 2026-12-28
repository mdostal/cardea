// Contact ids (s1-contracts, D10, D32): identity and memory are keyed on the
// contact and the receptionist, never on a channel session.
import { createHmac } from 'node:crypto';

/**
 * The channels a contact id is derived for. `scripted` is the scripted text adapter of the tests;
 * `meeting` is one meeting, keyed on its invitation's event uid (j3-meeting-join-contract); `a2a`
 * is another agent, keyed on the peer its token belongs to (c4-a2a-exposure);
 * `operator` is the operator on a call Cardea placed to them, a fixed value and never their number, so nobody who
 * calls in is taken for them (PANT-3665).
 */
export type ContactIdKind =
  | 'email'
  | 'phone'
  | 'console'
  | 'voice-local'
  | 'local'
  | 'scripted'
  | 'meeting'
  | 'slack'
  | 'telegram'
  | 'discord'
  | 'a2a'
  | 'dm'
  | 'linkedin'
  | 'operator';

/**
 * `ct_` plus the first 24 hex characters of HMAC-SHA-256, keyed with the
 * install's salt (D58), over `kind:normalised`. Stable per install,
 * different across installs, opaque: it never contains the number and
 * is never a channel session id.
 */
export function deriveContactId(salt: string, kind: ContactIdKind, normalised: string): string {
  const digest = createHmac('sha256', salt).update(`${kind}:${normalised}`, 'utf8').digest('hex');
  return `ct_${digest.slice(0, 24)}`;
}

/**
 * How an operator names an account on a text channel: the kind its contact ids are derived under, and
 * the spelling the platform itself uses for an account id, from whatever a person typed. The adapter's
 * descriptor declares it, so a command and a message derive the same id.
 */
export interface ChannelIdentity {
  readonly kind: ContactIdKind;
  normalise(externalId: string): string;
}
