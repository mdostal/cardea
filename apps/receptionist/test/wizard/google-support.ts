// A person at the terminal who sets up `calendar.google`: types the client, opens the address that is
// shown in a (pretend) browser and allows what is asked.
import { CALENDAR_GOOGLE_ID, calendarGoogleDescriptor } from '../../src/adapters/calendar/google/index.js';
import { CLIENT_ID, type FakeGoogle, fakeGoogle, googleFields } from '../support/fake-google-calendar.js';
import { CALENDAR_WIZARD, calendarRig, DESK, type Replies } from './calendar-support.js';

/** The address for the browser among the lines of the wizard. */
export const ADDRESS = /^https:\/\/accounts\.google\.com\/\S+$/;

export async function googleRig(waitMs?: number) {
  const google = await fakeGoogle();
  const descriptor = calendarGoogleDescriptor({
    fetchImpl: google.fetchImpl,
    ...(waitMs === undefined ? {} : { waitMs }),
  });
  const rig = await calendarRig([descriptor]);
  return {
    ...rig,
    google,
    /** Runs the calendar wizard; `browser` is what happens with the address shown. */
    async setUp(browser: (address: string, google: FakeGoogle) => Promise<unknown>, replies: Replies = {}) {
      const shown: string[] = [];
      const done: Promise<unknown>[] = [];
      const run = await rig.atTerminal(
        CALENDAR_WIZARD,
        {
          'adapters.calendar': CALENDAR_GOOGLE_ID,
          [googleFields.client]: CLIENT_ID,
          [googleFields.secret]: google.clientSecret,
          'meetings.invite_address': DESK,
          ...replies,
        },
        true,
        (lines) => {
          shown.push(...lines);
          const address = lines.find((line) => ADDRESS.test(line));
          if (address !== undefined) done.push(browser(address, google));
        },
      );
      await Promise.all(done);
      return { ...run, shown, address: shown.find((line) => ADDRESS.test(line)) };
    },
    async close() {
      await rig.close();
      await google.close();
    },
  };
}
export type GoogleRig = Awaited<ReturnType<typeof googleRig>>;
