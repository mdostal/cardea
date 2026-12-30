// Booking, moving and cancelling at a calendar service (s46-gate, D179): the service writes to the people itself. It is
// never stopped, since it is what the person asked for a moment ago; it needs a permit like everything else, and it is
// on the record as a calendar change, which is not a message without an answer.
import { mayBeBooked } from '../booking/uncertain.js';
import type { SendPermit } from '../contracts/outgoing.js';
import { newOpaqueId } from '../log/audit.js';
import { ensureContactSalt } from '../store/contact-salt.js';
import type { Store } from '../store/sqlite.js';
import { idsOf, type OutgoingTo, surelyNotSent } from './message.js';
import { calendarText, mintPermit } from './permit.js';
import { recordLeft } from './record.js';

export async function calendarWrite<T>(
  store: Store,
  act: Parameters<typeof calendarText>[0],
  of: unknown,
  to: OutgoingTo,
  call: (permit: SendPermit) => Promise<T>,
): Promise<T> {
  let handed = false;
  const done = async () => {
    try {
      const salt = await ensureContactSalt(store);
      const ref = `cal_${newOpaqueId()}`;
      for (const [n, ids] of idsOf(salt, to).entries())
        await recordLeft(store, salt, {
          contactId: ids[0] as string,
          channelId: 'booking',
          kind: 'calendar',
          ref: n === 0 ? ref : `${ref}:${n}`,
          purpose: 'calendar',
          at: new Date().toISOString(),
        });
    } catch {
      // The booking itself stands, and has its own row.
    }
  };
  const permit = mintPermit({
    thread: '',
    text: calendarText(act, of),
    hand: async () => {
      handed = true;
    },
  });
  try {
    const value = await call(permit);
    await done();
    return value;
  } catch (error) {
    // The service may have written to them all the same; one that surely refused has told nobody.
    if (handed && mayBeBooked(error) && !surelyNotSent(error)) await done();
    throw error;
  }
}
