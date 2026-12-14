// J3.121: the calendar and the order of the ways in are two settings of a receptionist that runs. The
// next invitation comes from the new calendar and is joined through the new first choice; every other
// setting, the meetings already stored and their records stay as they were.
import { afterEach, describe, expect, it } from 'vitest';
import { CALENDAR_CALDAV_ID } from '../../src/adapters/calendar/caldav/index.js';
import { CALENDAR_ICS_FEED_ID } from '../../src/adapters/calendar/ics-feed/index.js';
import type { SettingsDocument } from '../../src/settings/schema.js';
import { receptionistSettings } from '../../src/settings/service.js';
import { slug } from '../store/fixtures.js';
import { SLUG } from '../support/fake-providers.js';
import { type AcceptanceHome, acceptanceHome, headline, invitation, JOINER_OF } from './acceptance-rig.js';

let h: AcceptanceHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const settingsOf = async (home: AcceptanceHome): Promise<SettingsDocument> => {
  const stored = await receptionistSettings(home.home, slug(SLUG));
  if (!stored.ok) throw new Error(stored.reason);
  return structuredClone(stored.settings.document) as SettingsDocument;
};

describe('another calendar and another way in (J3.121)', () => {
  it('swapped by a setting', async () => {
    h = await acceptanceHome();
    await h.chooseCalendar(CALENDAR_ICS_FEED_ID);
    const service = await h.open();
    await headline(h, CALENDAR_ICS_FEED_ID, 'dial_in');
    const first = (await h.api('calls.list', { slug: SLUG })).body.data.calls[0];
    const [shown] = (await h.api('meetings.list', { slug: SLUG })).body.data.meetings;
    const record = async (id: string) => (await h?.api('calls.show', { slug: SLUG, id }))?.body;
    const before = { settings: await settingsOf(h), record: await record(first.id) };

    await h.chooseCalendar(CALENDAR_CALDAV_ID);
    await h.set('meetings.order', 'hosted,browser');
    const feedReads = h.calendars.asked(CALENDAR_ICS_FEED_ID);
    const next = invitation(h.in(6), { uid: 'event-0004@example.com' });
    await headline(h, CALENDAR_CALDAV_ID, 'hosted', next);

    expect(h.started).toEqual([service]);
    expect(h.tried()).toEqual({ dial_in: 1, browser: 0, hosted: 1 });
    expect(h.calendars.asked(CALENDAR_ICS_FEED_ID)).toBe(feedReads);
    const { calls } = (await h.api('calls.list', { slug: SLUG })).body.data;
    expect(calls.map((call: { channel_id: string }) => call.channel_id)).toEqual([JOINER_OF.hosted, JOINER_OF.dial_in]);

    const after = await settingsOf(h);
    expect(after).toEqual({
      ...before.settings,
      adapters: { ...before.settings.adapters, calendar: after.adapters.calendar },
      meetings: { ...before.settings.meetings, order: ['hosted', 'browser'] },
    });
    expect(after.adapters.calendar?.id).toBe(CALENDAR_CALDAV_ID);
    expect(await record(first.id)).toEqual(before.record);
    const { meetings } = (await h.api('meetings.list', { slug: SLUG })).body.data;
    expect(meetings).toHaveLength(2);
    expect(meetings.find((one: { id: string }) => one.id === shown.id)).toEqual(shown);
  });
});
