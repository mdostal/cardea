// PANT-4933: it hosts a meeting and no person came. The owner is told once, after
// `meetings.guest_alert_minutes`, and it goes on waiting until the time it says.
import { clockTime } from './cover/ask.js';

/** The one notice that the guest has not come; the title is the invitation's, on one line. */
export function noGuestNotice(
  { since, waitsUntil }: { since: number; waitsUntil?: number },
  { title, timeZone, now }: { title?: string; timeZone: string; now: number },
): string {
  const which = title === undefined || title === '' ? 'the meeting I host' : `the meeting "${title}"`;
  const minutes = Math.max(1, Math.round((now - since) / 60_000));
  const wait =
    waitsUntil === undefined
      ? 'I keep waiting as long as I may stay.'
      : `I keep waiting until ${clockTime(waitsUntil, timeZone)}, and then leave with "the guest did not come".`;
  return `Nobody has come to ${which} yet: I was let in ${minutes} minute${minutes === 1 ? '' : 's'} ago. ${wait} You can join, or take me out from the Meetings page.`;
}
