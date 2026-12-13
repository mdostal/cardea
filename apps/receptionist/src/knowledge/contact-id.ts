// The single place that turns a phone number or email into a receptionist-salted contact id
// (plan section 4.11, M5.93). Every operator command and phone key row uses this helper so a call
// from a number and a person node stored with that number resolve to the exact same contact id.
import { normaliseKey } from '@cardea/conversation/public';
import { type ContactIdKind, deriveContactId } from '../contracts/contact.js';

export type ContactIdScope = string | { readonly contactSalt: string };

export type ContactLookupKind = 'phone' | 'email';

function saltOf(scope: ContactIdScope): string {
  const salt = typeof scope === 'string' ? scope : scope.contactSalt;
  if (typeof salt !== 'string' || salt.length === 0) {
    throw new TypeError('contactIdFor requires a non-empty receptionist contactSalt');
  }
  return salt;
}

/**
 * Normalises `value` for `kind` and derives the receptionist-scoped contact id via `deriveContactId`.
 * For `phone`, produces the exact same `ct_<24 hex>` id that the phone channel adapter derives.
 */
export function contactIdFor(scope: ContactIdScope, kind: ContactLookupKind, value: string): string {
  const salt = saltOf(scope);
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
