// The registered-name lookup of a number can also be switched on the phone company's own page (PANT-4168). What the
// company has is what happens on a call and what it bills, so Cardea takes that over and notes when it found it; the
// Phone numbers page says so and offers the switch. Nothing is ever sent to the phone company here.
import type { NumbersAdapter } from '../contracts/numbers.js';
import type { HomePath } from '../home/resolve.js';
import { adoptNameLookup, type PhoneEntry } from './lines.js';

/** Asks the phone company whether the lookup is on for `line`; returns the new state when it was changed there. */
export async function followNameLookup(
  home: HomePath,
  numbers: Pick<NumbersAdapter, 'nameLookupNow'>,
  line: Pick<PhoneEntry, 'number' | 'provider_id'>,
  now: () => number = Date.now,
): Promise<boolean | undefined> {
  const on = await numbers.nameLookupNow?.(line.provider_id);
  return on !== undefined && (await adoptNameLookup(home, line.number, on, now())) ? on : undefined;
}
