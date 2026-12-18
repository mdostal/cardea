// The leak guard on a mail Cardea is about to send (PANT-2940, on PANT-2938's `guardOutbound`). The
// recipients' tier is the lowest of theirs: a recipient is above `outsiders` only when the channel
// handed over the answered sender's authentication and DMARC passed for a known contact (G12). A
// recipient the operator added in Gmail is never verified. A text with a higher-tier page in it is
// refused whole: Cardea sends a draft as it stands or not at all, and never rewrites the operator's
// draft. With no calendar policy imported there are no tier pages to keep back.
import type { RecipientIdentity } from '../policy/identity.js';
import { recipientTier, storedContactLevels } from '../policy/identity.js';
import { guardOutbound, type PolicyRefusal } from '../policy/leak-guard.js';
import { BOOKING_TIERS, type BookingTier, type CalendarPolicy, tierRank } from '../policy/schema.js';
import type { Store } from '../store/sqlite.js';

export async function mailMayLeave(opts: {
  policy: CalendarPolicy | undefined;
  store: Pick<Store, 'get'>;
  text: string;
  recipients: readonly RecipientIdentity[];
  refused(refusal: PolicyRefusal): void;
}): Promise<boolean> {
  if (opts.policy === undefined) return true;
  let tier: BookingTier = opts.recipients.length === 0 ? 'outsiders' : (BOOKING_TIERS.at(-1) as BookingTier);
  for (const recipient of opts.recipients) {
    const decision = await recipientTier(opts.policy, recipient, storedContactLevels(opts.store));
    if (tierRank(decision.tier) < tierRank(tier)) tier = decision.tier;
  }
  const guarded = guardOutbound(opts.policy, opts.text, { tier, surface: 'reply' });
  for (const refusal of guarded.refusals) opts.refused(refusal);
  return guarded.refusals.length === 0;
}
