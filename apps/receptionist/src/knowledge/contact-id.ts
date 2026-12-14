// The single place that turns a phone number or email into a receptionist-salted contact id
// (plan section 4.11, M5.93). Every operator command and phone key row uses this helper so a call
// from a number and a person node stored with that number resolve to the exact same contact id.
import { normaliseKey } from '@cardea/conversation/public';
import { type ChannelIdentity, type ContactIdKind, deriveContactId } from '../contracts/contact.js';

export type ContactIdScope = string | { readonly contactSalt: string };

export type ContactLookupKind = 'phone' | 'email';

/** An account on a channel: the adapter's id, and where its identity is looked up. */
export interface ChannelLookup {
  readonly adapterId: string;
  identityOf(adapterId: string): ChannelIdentity | undefined;
}

/** The named adapter is none this build knows, or one whose accounts cannot be named by hand. */
export class UnknownChannelIdentityError extends TypeError {
  override readonly name = 'UnknownChannelIdentityError';
}

function saltOf(scope: ContactIdScope): string {
  const salt = typeof scope === 'string' ? scope : scope.contactSalt;
  if (typeof salt !== 'string' || salt.length === 0) {
    throw new TypeError('contactIdFor requires a non-empty receptionist contactSalt');
  }
  return salt;
}

/**
 * Normalises `value` for `kind` and derives the receptionist-scoped contact id via `deriveContactId`.
 * For `phone`, produces the exact same `ct_<24 hex>` id that the phone channel adapter derives; for an
 * account on a text channel, the one that channel's sessions get.
 */
export function contactIdFor(scope: ContactIdScope, kind: ContactLookupKind | ChannelLookup, value: string): string {
  const salt = saltOf(scope);
  if (typeof kind !== 'string') {
    const identity = kind.identityOf(kind.adapterId);
    if (identity === undefined) {
      throw new UnknownChannelIdentityError(`${kind.adapterId} is no text channel whose accounts can be named`);
    }
    const account = identity.normalise(value);
    if (account.length === 0) throw new TypeError('contactIdFor: empty account id after normalisation');
    return deriveContactId(salt, identity.kind, account);
  }
  const normalised = normaliseKey(kind, value);
  if (normalised.length === 0) {
    throw new TypeError(`contactIdFor: empty ${kind} value after normalisation`);
  }
  if (kind === 'phone') {
    return deriveContactId(salt, 'phone', normalised);
  }
  // Email has no channel ContactIdKind in this phone-only release; derive under 'local' with an explicit prefix.
  return deriveContactId(salt, 'local' as ContactIdKind, `email:${normalised}`);
}
