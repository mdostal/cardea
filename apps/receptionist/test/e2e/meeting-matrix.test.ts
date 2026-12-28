// J3.119 and J3.120, the headline of the epic for everything a setting can choose: an invitation is read
// from each calendar and joined through each way in, with nobody at the terminal, and it is the same
// meeting every time. A second receptionist of the same install has a calendar of its own.
import { afterEach, describe, expect, it } from 'vitest';
import { MINUTE } from '../meetings/store-rig.js';
import { SLUG } from '../support/fake-providers.js';
import {
  type AcceptanceHome,
  acceptanceHome,
  HEADLINE_MODEL,
  headline,
  invitation,
  JOIN_WAYS,
  JOINER_OF,
  OTHER_DESK,
  OTHER_SLUG,
  throughTheMeeting,
} from './acceptance-rig.js';
import { CALENDARS } from './calendars.js';

let h: AcceptanceHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const CELLS = CALENDARS.flatMap((calendar) => JOIN_WAYS.map((way) => ({ calendar, way })));

describe('an invitation ends with a record (J3.119)', () => {
  it.each(CELLS)('every way in, every calendar: $calendar and $way', async ({ calendar, way }) => {
    h = await acceptanceHome();
    await h.chooseCalendar(calendar);
    await h.set('meetings.order', way);
    // The other receptionist reads the next calendar of the list, and trusts nobody.
    const others = CALENDARS[(CALENDARS.indexOf(calendar) + 1) % CALENDARS.length] as (typeof CALENDARS)[number];
    await h.chooseCalendar(others, OTHER_SLUG, OTHER_DESK);
    h.calendars.serve(others, [invitation(h.in(8), { uid: 'event-0002@example.com', attendees: [OTHER_DESK] })]);
    await h.open();

    await headline(h, calendar, way);

    expect(h.published()).toEqual([
      ['scheduled', 'trusted_organiser'],
      ['joining', undefined],
      ['in_meeting', undefined],
      ['left', 'outcome'],
    ]);
    const { calls } = (await h.api('calls.list', { slug: SLUG })).body.data;
    expect(calls).toMatchObject([{ path: 'meeting', channel_id: JOINER_OF[way], leave_reason: 'outcome' }]);
    expect(h.tried()).toEqual({ dial_in: 0, browser: 0, hosted: 0, [way]: 1 });

    expect((await h.states(OTHER_SLUG)).map(([state]) => state)).toEqual(['scheduled']);
    expect((await h.api('calls.list', { slug: OTHER_SLUG })).body.data.calls).toEqual([]);
    expect((await h.api('meetings.list', { slug: SLUG })).body.data.meetings).toHaveLength(1);
  });
});

describe('when a way in does not work (J3.120)', () => {
  it('falls back once, and only when the way in is broken', async () => {
    h = await acceptanceHome();
    const [feed] = CALENDARS;
    await h.chooseCalendar(feed);
    await h.open();

    // Nothing was chosen, so it phones first. Nobody picks up: the next way in takes the meeting.
    h.script(HEADLINE_MODEL);
    const before = h.mark();
    h.calendars.serve(feed, [invitation(h.in(6))]);
    await h.pass(5 * MINUTE);
    await h.pass(45_000);
    const unanswered = await h.callPlaced(0);
    expect((await unanswered.status('no-answer')).status).toBe(204);
    await throughTheMeeting(h, await h.attend('browser', before));
    expect(h.tried()).toEqual({ dial_in: 1, browser: 1, hosted: 0 });
    const { calls } = (await h.api('calls.list', { slug: SLUG })).body.data;
    expect(calls).toMatchObject([{ path: 'meeting', channel_id: JOINER_OF.browser }]);

    // The host says no to the first one that is asked. Nobody else is sent to the same door.
    await h.set('meetings.order', 'browser,hosted,dial_in');
    h.browser.next = 'denied';
    h.calendars.serve(feed, [invitation(h.in(6), { uid: 'event-0003@example.com' })]);
    await h.pass(5 * MINUTE);
    await h.pass(45_000);
    await h.until(
      'the meeting was given up',
      async () => (await h?.states())?.some(([state]) => state === 'failed') === true,
    );
    expect((await h.states()).filter(([state]) => state === 'failed')).toEqual([['failed', 'not_admitted']]);
    await h.pass(10 * MINUTE);
    expect(h.tried()).toEqual({ dial_in: 1, browser: 2, hosted: 0 });
    expect((await h.api('calls.list', { slug: SLUG })).body.data.calls).toHaveLength(1);
  });
});
