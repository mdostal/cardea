// J3.131: the calendar wizard asks for the address invitations are sent to and stores it;
// `select: attendee` with no address causes `cardea doctor` to fail and name the command that fixes it.
import { expect, it } from 'vitest';
import { CALENDAR_ICS_FEED_ID } from '../../src/adapters/calendar/ics-feed/index.js';
import type { Slug } from '../../src/store/slug.js';
import { CALENDAR_WIZARD, calendarRig, DESK, feedReplies, SLUG } from './calendar-support.js';

it('the wizard alone is enough to find an invitation', async () => {
  const rig = await calendarRig();
  try {
    const { setup, server } = rig;
    const missingAddress = async () =>
      (await setup.mechanism.doctor(setup.home)).find(
        (f) => f.adapter === CALENDAR_ICS_FEED_ID && f.level === 'fail' && f.message.includes('invite_address'),
      );

    // With an adapter set by hand and no address to look for, doctor fails and names the commands that fix it.
    await setup.services.setAdapter(
      setup.home,
      { slug: SLUG as Slug, capability: 'calendar', adapter: CALENDAR_ICS_FEED_ID, settings: {} },
      { via: 'cli', actor: 'operator', confirmedVia: 'prompt' },
    );
    const found = await missingAddress();
    expect(found?.fix).toContain(`cardea ${CALENDAR_WIZARD.join(' ')}`);
    expect(found?.fix).toContain('meetings.invite_address');

    // The wizard takes no empty address, asks again for an unusable one, and stores a usable one.
    const empty = await rig.atTerminal(CALENDAR_WIZARD, { ...feedReplies(server.url), 'meetings.invite_address': '' });
    expect(empty.code).toBe(1);
    expect((await setup.settings(SLUG)).meetings).not.toHaveProperty('invite_address');
    const replies = { ...feedReplies(server.url), 'meetings.invite_address': ['not an address', DESK] };
    const run = await rig.atTerminal(CALENDAR_WIZARD, replies);
    expect(run.err).toBe('');
    expect(run.prompter.problems.join(' ')).toContain('must be an email address');
    expect((await setup.settings(SLUG)).meetings).toMatchObject({ invite_address: DESK });
    expect(await missingAddress()).toBeUndefined();
  } finally {
    await rig.close();
  }
});
