// Who always gets through and who never does, and whether an urgent caller is put through now (PANT-3530, "Your
// rules"). The operator names callers by phone number or email address (`house_rules.always_through`,
// `house_rules.never_through`); a call only carries an opaque contact id, so each entry is turned into the id the
// channel derives for it with the install's salt and compared with that. Nothing a caller says decides a match:
// only the channel's contact id and how sure the channel is of it.
// - `never`: a listed caller is matched whatever the assurance. The call becomes message-only: no forward, no
//   booking. A spoofed number can only make its own call message-only.
// - `always`: only a caller the channel vouches for (`carrier_attested` or `verified`) is matched, because a caller
//   id can be faked. A claimed number gets the usual screening.
// Never wins over always when an entry is in both lists.
import type { ContactRef } from '@cardea/conversation';
import { deriveContactId } from '../contracts/contact.js';
import type { HouseRules } from '../contracts/index.js';
import { callerKey, type HouseRulesSettings, withinHours } from '../settings/house-rules.js';

/** The contact ids a listed caller is known by: the phone or email id the channel derives with this salt. */
function listedIds(list: readonly string[], salt: string): Set<string> {
  const ids = new Set<string>();
  for (const entry of list) {
    const key = callerKey(entry);
    if (key === undefined) continue;
    ids.add(deriveContactId(salt, key.startsWith('+') ? 'phone' : 'email', key));
  }
  return ids;
}

/** Whether this caller is on the never or the always list, as far as the channel's contact id tells. */
export function callerRuleOf(
  rules: Pick<HouseRulesSettings, 'always_through' | 'never_through'>,
  contact: Pick<ContactRef, 'contactId' | 'assurance'> | undefined,
  salt: string,
): 'always' | 'never' | undefined {
  if (contact === undefined) return undefined;
  if (rules.never_through.length > 0 && listedIds(rules.never_through, salt).has(contact.contactId)) return 'never';
  const vouched = contact.assurance === 'carrier_attested' || contact.assurance === 'verified';
  if (vouched && rules.always_through.length > 0 && listedIds(rules.always_through, salt).has(contact.contactId))
    return 'always';
  return undefined;
}

/** The caller and urgency part of the rules a call runs under; the hours are read in `timeZone` at `atMs`. */
export function throughRulesOf(
  rules: HouseRulesSettings,
  input: {
    contact?: Pick<ContactRef, 'contactId' | 'assurance'> | undefined;
    salt: string;
    atMs: number;
    timeZone: string;
  },
): Pick<HouseRules, 'caller' | 'urgent'> {
  const caller = callerRuleOf(rules, input.contact, input.salt);
  let now = false;
  try {
    now = withinHours(rules.urgent_hours, input.atMs, input.timeZone);
  } catch {
    // An unknown time zone: outside the hours, so an urgent caller leaves a message rather than ringing at night.
  }
  return {
    ...(caller === undefined ? {} : { caller }),
    ...(rules.urgent_signs.length === 0
      ? {}
      : { urgent: { signs: rules.urgent_signs, hours: rules.urgent_hours, now } }),
  };
}
