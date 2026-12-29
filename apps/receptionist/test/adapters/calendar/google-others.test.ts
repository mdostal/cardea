// PANT-3758: `calendar.google` lists the other calendars its account can read, and reads one by id. With only the
// permission to read events Google refuses the list, and that is told apart from any other failure.
import { afterEach, describe, expect, it } from 'vitest';
import { GOOGLE_CONCIERGE_SCOPE } from '../../../src/adapters/calendar/google/index.js';
import { CalendarListNotAllowedError } from '../../../src/contracts/other-calendars.js';
import { type FakeGoogle, fakeGoogle, googleEvent } from '../../support/fake-google-calendar.js';
import { googleReader, signal, WINDOW } from './google-rig.js';

const START = new Date(Date.parse(WINDOW.from) + 3_600_000).toISOString();

describe('the other calendars of a Google account (PANT-3758)', () => {
  let google: FakeGoogle | undefined;
  afterEach(async () => google?.close());

  it('lists them page by page, and reads one of them', async () => {
    google = await fakeGoogle([googleEvent('own@example.com', START)]);
    google.scope = GOOGLE_CONCIERGE_SCOPE;
    google.calendars.set('team@example.com', [
      googleEvent('single@example.com', START),
      googleEvent('weekly@example.com', START, { originalStartTime: { dateTime: START } }),
    ]);
    google.calendars.set('family@example.com', []);
    google.calendars.set('third@example.com', []);
    const { others } = googleReader(google);
    expect(await others.list(signal())).toEqual(
      ['team', 'family', 'third'].map((name) => ({
        id: `${name}@example.com`,
        name: `Calendar ${name}@example.com`,
      })),
    );
    const { events, complete } = await others.read('team@example.com', WINDOW, signal());
    expect(complete).toBe(true);
    expect(events.map(({ event, series }) => [event.uid, series])).toEqual([
      ['single@example.com', false],
      ['weekly@example.com', true],
    ]);
  });

  it('says when the permission does not let it list them; one it knows is still read', async () => {
    google = await fakeGoogle();
    google.calendars.set('team@example.com', [googleEvent('single@example.com', START)]);
    const { others } = googleReader(google);
    await expect(others.list(signal())).rejects.toBeInstanceOf(CalendarListNotAllowedError);
    expect((await others.read('team@example.com', WINDOW, signal())).events).toHaveLength(1);
    await expect(others.read('gone@example.com', WINDOW, signal())).rejects.toMatchObject({ reason: 'provider_error' });
  });
});
