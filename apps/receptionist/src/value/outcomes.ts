// Deciding the outcome of each rated item under the operator's value policy (s21-value-policy, PANT-3403).
// Runs after the rating sweep. Only fixed values reach the policy: the booking's event type and start, where
// the item came from, and the rating's number, kind, thin mark and hold. The outcome is computed and shown
// here; applying it to a booking (role and `path.assistant`) or a mail draft (which link it offers, D88)
// waits for the operator's confirmation in s21-suggest-confirm.
import { openBookingStore } from '../booking/store.js';
import type { HomePath } from '../home/resolve.js';
import type { Store } from '../store/sqlite.js';
import type { PolicySource } from './policy.js';
import { type DecideFacts, decideValueOutcome, type StoredOutcome } from './policy-store.js';
import { listRatings } from './store.js';
import type { ValueItemRef } from './types.js';

/** Where a thread came from, by its channel adapter id. */
export function threadSource(channel: string): PolicySource {
  return /linkedin/i.test(channel) ? 'linkedin' : 'mail';
}

/** The facts of one item the policy may use; null for a booking that is gone. */
export async function factsOf(db: Store, item: ValueItemRef): Promise<DecideFacts | null> {
  if (item.kind === 'thread') return { source: threadSource(item.channel), eventType: '', at: null };
  const booking = await (await openBookingStore(db)).get(item.id);
  if (!booking) return null;
  const at = Date.parse(booking.slotStart);
  return { source: 'booking', eventType: booking.eventTypeId, at: Number.isFinite(at) ? at : null };
}

const DECIDE_LIMIT = 100;

/**
 * Decides every current rating of one receptionist that has no outcome under the active policy yet, oldest
 * rated first, so the operator's places for a day go to items in the order they came. Returns the new ones.
 */
export async function decideOutcomes(
  home: HomePath,
  slug: string,
  db: Store,
  now: () => number = () => Date.now(),
): Promise<StoredOutcome[]> {
  const ratings = (await listRatings(db, { limit: DECIDE_LIMIT })).reverse();
  const created: StoredOutcome[] = [];
  for (const rating of ratings) {
    const facts = await factsOf(db, rating.item);
    if (facts === null) continue;
    const decided = await decideValueOutcome(home, slug, rating, facts, now);
    if (decided.created) created.push(decided.outcome);
  }
  return created;
}
