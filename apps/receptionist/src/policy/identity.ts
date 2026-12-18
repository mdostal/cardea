// Who a recipient is, for the booking tiers (S13.5, PANT-2938, grill G1 and G12).
//
// A recipient's tier comes from their contact's knowledge level only when their identity is verified.
// For mail that means both: DMARC passed for the domain of the From address, and the address is a
// known contact of this install. Anything less (a forged or unauthenticated From, an unknown
// address, a phone caller, a chat account) is `outsiders`, whatever the person says about themselves.
//
// The authentication result is an input: the mail listener reads it from the message's
// Authentication-Results and hands it over in this narrow shape. Nothing here reads headers.
import type { RecipientIdentity } from '../contracts/recipient.js';
import { contactIdFor } from '../knowledge/contact-id.js';
import type { ReceptionistStore } from '../store/receptionist-store.js';
import type { Store } from '../store/sqlite.js';
import { type BookingTier, type CalendarPolicy, tiersOf } from './schema.js';

export {
  DMARC_RESULTS,
  type DmarcResult,
  type MailAuthentication,
  type RecipientIdentity,
} from '../contracts/recipient.js';

/** Looks up the knowledge level of a contact of this install by their mail address. */
export interface ContactLevelLookup {
  levelOfEmail(address: string): Promise<string | undefined>;
}

export type TierDecision = {
  tier: BookingTier;
  verified: boolean;
  /** Why, as a fixed id: for logs and tests, never shown to the recipient. */
  why: 'verified_contact' | 'not_mail' | 'no_authentication' | 'dmarc_not_pass' | 'domain_mismatch' | 'unknown_contact';
};

const domainOf = (address: string): string | undefined => {
  const at = address.lastIndexOf('@');
  if (at <= 0 || at === address.length - 1) return undefined;
  return address
    .slice(at + 1)
    .trim()
    .toLowerCase()
    .replace(/\.$/, '');
};

/**
 * Whether a mail identity counts as verified before the contact lookup: DMARC passed, and when the
 * server named the domain it checked, that domain is the From address's own.
 */
export function mailAuthenticated(identity: RecipientIdentity): TierDecision['why'] | true {
  if (identity.kind !== 'mail') return 'not_mail';
  if (identity.authentication === undefined) return 'no_authentication';
  if (identity.authentication.dmarc !== 'pass') return 'dmarc_not_pass';
  const from = domainOf(identity.address);
  if (from === undefined) return 'domain_mismatch';
  const checked = identity.authentication.dmarcDomain?.trim().toLowerCase().replace(/\.$/, '');
  if (checked !== undefined && checked !== from) return 'domain_mismatch';
  return true;
}

/** The tier whose levels hold `level`, or `outsiders`. */
export function tierOfLevel(policy: CalendarPolicy, level: string | undefined): BookingTier {
  if (level === undefined) return 'outsiders';
  for (const [name, t] of tiersOf(policy)) if (t.levels.includes(level)) return name;
  return 'outsiders';
}

/** The booking tier of a recipient: their contact's tier only when their identity is verified. */
export async function recipientTier(
  policy: CalendarPolicy,
  identity: RecipientIdentity,
  contacts: ContactLevelLookup,
): Promise<TierDecision> {
  const authenticated = mailAuthenticated(identity);
  if (authenticated !== true || identity.kind !== 'mail')
    return { tier: 'outsiders', verified: false, why: authenticated === true ? 'not_mail' : authenticated };
  const level = await contacts.levelOfEmail(identity.address);
  if (level === undefined) return { tier: 'outsiders', verified: false, why: 'unknown_contact' };
  return { tier: tierOfLevel(policy, level), verified: true, why: 'verified_contact' };
}

// Some adapter scopes expose only a bare Store. Without an install identity we
// cannot establish a contact and the recipient must stay an outsider.
export function storedContactLevels(
  store: Pick<Store, 'get'> & Pick<ReceptionistStore, 'contactSalt' | 'installMemory'>,
): ContactLevelLookup {
  return {
    async levelOfEmail(address) {
      if (address.trim() === '' || !store.contactSalt || !store.installMemory) return undefined;
      const row = await store.installMemory.get<{ level: string }>(
        'SELECT level FROM contact_levels WHERE contact_id = ?',
        [contactIdFor(store.contactSalt, 'email', address)],
      );
      return row?.level;
    },
  };
}
