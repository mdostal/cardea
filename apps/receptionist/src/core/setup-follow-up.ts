import { openBookingStore } from '../booking/index.js';
import { createCallRecordsAccess } from '../calls/sqlite-store.js';
import type { HomePath } from '../home/resolve.js';
import { dueInterview, followUpOf, rememberFollowUp } from '../intake/follow-up.js';
import { createIntakeStore } from '../intake/store.js';
import type { HandJoin } from '../operations/types.js';
import type { Slug } from '../store/slug.js';
import { withReceptionistFile } from './meetings-access.js';

export async function joinFollowUp(
  home: HomePath,
  slug: Slug,
  now: number,
  join: (host: Slug, wanted: HandJoin, feedback: string) => Promise<void>,
) {
  const plan = followUpOf(home, slug);
  const id = plan?.booking;
  if (!plan || !id || plan.attempted) return;
  const booking = await withReceptionistFile(home, slug, async (db) => (await openBookingStore(db)).get(id));
  const wanted = booking && dueInterview(plan, booking, now);
  if (!wanted) return;
  const original = await withReceptionistFile(home, plan.host, (db) => createIntakeStore(db).get(plan.name));
  if (!original || original.createdAt !== plan.interviewStarted) return;
  const calls = await withReceptionistFile(home, slug, (db) => createCallRecordsAccess(db).listCalls({ limit: 10 }));
  const messages = calls.filter((c) => c.outcome.kind === 'message_taken').length;
  const forwarded = calls.filter((c) => c.outcome.kind === 'forwarded').length;
  const feedback = calls.length
    ? `In the latest ${calls.length} calls, I took ${messages} messages and forwarded ${forwarded}. Let's check whether that fits what you wanted.`
    : 'There are no calls to review yet.';
  rememberFollowUp(home, slug, { ...plan, attempted: true });
  await join(plan.host, wanted, feedback);
}
