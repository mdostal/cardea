// J3.137: meetings need no public address, and each receptionist has a loop of its own that ends with it.
import { afterEach, describe, expect, it } from 'vitest';
import { LINK_JOINER, OTHER_SLUG } from '../operations/meetings-home.js';
import { CALENDAR_DOUBLE, calendarDouble, invite } from '../support/calendar-double.js';
import { SLUG } from '../support/fake-providers.js';
import { type CalendarHome, calendarHome } from './service-rig.js';
import { MINUTE } from './store-rig.js';

let h: CalendarHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe('the loop in the service (J3.137)', () => {
  it('runs without a public address and stops with its receptionist', async () => {
    h = await calendarHome();
    await h.addJoiner(LINK_JOINER, OTHER_SLUG);
    // Set up as the first one is: its model, its rules, its calendar and who it trusts.
    const like = await h.withStore((_meetings, store) =>
      store.get<{ document: string }>('select document from settings'),
    );
    await h.withStore(
      (_meetings, store) => store.run('update settings set document = ?', [like?.document as string]),
      OTHER_SLUG,
    );
    h.link.script({ state: 'hold' });
    await h.open();
    expect(h.started.at(-1)?.publicUrl).toBeUndefined();
    h.calendar.events = [invite(h.in(10)), invite(h.in(60), { uid: 'event-0002@example.com' })];
    await h.pass(6 * MINUTE);
    await h.run(['meetings', 'decline', OTHER_SLUG, await first(h, OTHER_SLUG), '--yes']);
    await h.pass(3.5 * MINUTE);
    await expect
      .poll(() => h?.states())
      .toEqual([
        ['scheduled', 'trusted_organiser'],
        ['joining', null],
      ]);
    expect(h.published().at(-1)).toEqual(['waiting', undefined]);
    expect(h.link.joinCalls).toBe(1);

    // Removed while it stands at the door: it lets go and leaves, and its loop is over.
    const removed = await h.run(['receptionist', 'remove', SLUG, '--json'], { confirm: true });
    expect(removed.err).toBe('');
    expect(h.link.leaveCalls).toHaveLength(1);
    expect(h.link.media).toHaveLength(0);
    expect(h.published().at(-1)).toEqual(['left', 'drain']);

    // The other one goes on: it reads its calendar and joins its next meeting, and only that one.
    h.link.script({ state: 'joined' });
    const reads = h.calendar.reads.length;
    await h.pass(50 * MINUTE);
    await expect
      .poll(() => h?.states(OTHER_SLUG))
      .toEqual([
        ['in_meeting', null],
        ['declined', 'operator'],
      ]);
    expect(h.calendar.reads.length).toBeGreaterThan(reads);
    expect(h.link.joinCalls).toBe(2);
  });

  it('a receptionist with no calendar reads none, and joins nothing', async () => {
    const calendar = calendarDouble();
    h = await calendarHome({ calendar });
    await h.choose(SLUG, null);
    const service = await h.open();
    calendar.events = [invite(h.in(2))];
    await h.pass(10 * MINUTE);
    expect(calendar.reads).toEqual([]);
    const asked = await service.call('meetings.sync', { slug: SLUG });
    expect(asked.status).toBe(400);
    expect(asked.body.error.message).toContain(`cardea settings wizard ${SLUG} calendar`);
    // Choosing one is enough; the service is not started again.
    await h.choose(SLUG, CALENDAR_DOUBLE);
    calendar.events = [invite(h.in(40))];
    await h.pass(6 * MINUTE);
    expect(await h.states()).toEqual([['scheduled', 'trusted_organiser']]);
  });
});

async function first(home: CalendarHome, slug: string): Promise<string> {
  const rows = await home.withStore((meetings) => meetings.list(10), slug);
  return rows.at(-1)?.id as string;
}
