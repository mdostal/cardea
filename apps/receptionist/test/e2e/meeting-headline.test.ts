// J3.67, the headline of the meetings epic (D35): somebody invites the receptionist the way they invite
// a person, and it comes. Nobody does anything at the terminal between the invitation and the record.
// The calendar is a real iCalendar feed read over loopback, set up with the setup wizard.
import { afterEach, describe, expect, it } from 'vitest';
import { FEED, type FeedHome, feedHome } from '../meetings/service-rig.js';
import { MINUTE } from '../meetings/store-rig.js';
import { HOST } from '../support/calendar-double.js';
import { SLUG } from '../support/fake-providers.js';

let h: FeedHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe('from the calendar into the meeting (J3.67)', () => {
  it('an invitation ends with the receptionist in the meeting', async () => {
    h = await feedHome();
    h.script([
      { say: 'Thank you. What should I pass on?', action: null },
      {
        say: 'I will pass that on.',
        action: { type: 'take_message', message: { callerName: 'Riley Sample', note: 'The proofs are ready.' } },
      },
    ]);
    // Screened as a call (`meetings.stance` `screen`), so that the meeting ends in a message.
    await h.set('meetings.stance', 'screen');
    const service = await h.open();
    expect(await h.states()).toEqual([]);

    h.serve({ start: h.in(10) });

    // Read within its interval, and stored.
    await h.pass(5 * MINUTE);
    expect(await h.states()).toEqual([['scheduled', 'trusted_organiser']]);
    expect(h.link.joinCalls).toBe(0);
    // Not a minute early; then it walks in and says what it is before anybody is heard.
    await h.pass(4 * MINUTE);
    expect(h.link.joinCalls).toBe(0);
    await h.pass(30_000);
    await expect.poll(() => h?.states()).toEqual([['in_meeting', null]]);
    expect(h.link.joinCalls).toBe(1);
    await expect.poll(() => h?.media().spoken.length).toBe(1);
    expect(h.media().spoken[0]).toMatch(/Hello, this is /);
    expect(h.media().spoken[0]).toContain('Example Studio');

    h.media().hear('Hello, this is Riley Sample.', 'Riley');
    await expect.poll(() => h?.media().spoken.length).toBe(2);
    h.media().hear('The proofs are ready.', 'Riley');
    await expect.poll(() => h?.states()).toEqual([['ended', 'outcome']]);
    expect(h.media().spoken[1]).toBe('Thank you. What should I pass on?');
    expect(h.link.effectiveLeaves).toBe(1);
    expect(h.published()).toEqual([
      ['scheduled', 'trusted_organiser'],
      ['joining', undefined],
      ['in_meeting', undefined],
      ['left', 'outcome'],
    ]);

    const { calls } = (await service.call('calls.list', { slug: SLUG })).body.data;
    expect(calls).toMatchObject([{ path: 'meeting', channel_id: 'channel.test-meet', leave_reason: 'outcome' }]);

    // It is over: the rest of the meeting's time brings it back no more.
    await h.pass(20 * MINUTE);
    expect(h.link.joinCalls).toBe(1);
    for (const secret of [FEED, 'MARKER-FEED', 'MARKER-LINK', 'Example planning', HOST]) {
      expect(h.printed(), secret).not.toContain(secret);
    }
  });
});
