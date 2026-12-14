// J3.35: the operator decides about one held meeting. Both decisions need a confirmation and leave one
// audit row with who decided and no word of the invitation.
import { afterEach, describe, expect, it } from 'vitest';
import { SLUG } from '../support/fake-providers.js';
import { LINK, type MeetingsHome, meetingsHome, NUMBER, OTHER_SLUG } from './meetings-home.js';

let h: MeetingsHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const ORGANISER = 'stranger@example.org';
const TITLE = 'Quarterly zirconquartz review';

describe('deciding about a meeting (J3.35)', () => {
  it('approve and decline one meeting', async () => {
    h = await meetingsHome();
    await h.addJoiner();
    const one = await h.hold({ title: TITLE, organiser: ORGANISER });
    const later = new Date(Date.now() + 3 * 3_600_000).toISOString();
    const end = new Date(Date.now() + 4 * 3_600_000).toISOString();
    const two = await h.hold({ eventUid: 'event-0002@example.com', startsAt: later, endsAt: end, title: TITLE });

    for (const name of ['meetings.approve', 'meetings.decline']) {
      const refused = await h.api(name, { slug: SLUG, id: one });
      expect(refused.status, name).toBe(409);
    }
    expect((await h.run(['meetings', 'approve', SLUG, one])).exitCode).toBe(1);
    expect(await h.states()).toEqual([
      ['held', 'unknown_organiser'],
      ['held', 'unknown_organiser'],
    ]);
    expect(await h.audit()).toEqual([]);

    const confirm = `Have ${SLUG} join meeting ${one} at its start.`;
    const approved = await h.api('meetings.approve', { slug: SLUG, id: one, confirm });
    expect(approved.body.data).toEqual({ id: one, state: 'scheduled', changed: true });
    // Asking again changes nothing and writes nothing.
    const again = await h.api('meetings.approve', { slug: SLUG, id: one, confirm });
    expect(again.body.data).toEqual({ id: one, state: 'scheduled', changed: false });
    const declined = await h.run(['meetings', 'decline', SLUG, two, '--yes', '--json']);
    expect(JSON.parse(declined.out)).toEqual({ id: two, state: 'declined', changed: true });

    expect(await h.states()).toEqual([
      ['declined', 'operator'],
      ['scheduled', 'operator'],
    ]);
    expect(await h.audit()).toEqual([
      { subject_id: one, reason: 'approve', surface: 'api', via: 'api', actor: 'operator' },
      { subject_id: two, reason: 'decline', surface: 'cli', via: 'cli', actor: 'operator' },
    ]);
    const log = await h.withStore((_meetings, store) => store.all('select * from audit_log'));
    for (const text of ['zirconquartz', ORGANISER, LINK]) expect(JSON.stringify(log)).not.toContain(text);

    const approve = async (id: string, name = SLUG) => (await h?.run(['meetings', 'approve', name, id, '--yes']))?.err;
    expect(await approve(two)).toContain('this one is declined');
    expect(await approve('meeting-none')).toContain('There is no such meeting');
    // Another receptionist's meeting is not there to approve (D10).
    expect(await approve(one, OTHER_SLUG)).toContain('There is no such meeting');
  });

  it('an approval obeys the limits as they stand now', async () => {
    h = await meetingsHome();
    const approve = async (id: string) => (await h?.run(['meetings', 'approve', SLUG, id, '--yes']))?.err;
    const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();

    const link = await h.hold();
    expect(await approve(link)).toContain('no joiner for its link');
    await h.addJoiner();
    await h.addPhone();

    const cancelled = await h.hold({ eventUid: 'cancelled@example.com' });
    await h.withStore((meetings) => meetings.move(cancelled, 'cancelled', { reason: 'cancelled' }));
    expect(await approve(cancelled)).toContain('this one is cancelled');
    const past = await h.hold({ eventUid: 'past@example.com', startsAt: inMinutes(-90), endsAt: inMinutes(-60) });
    expect(await approve(past)).toContain('it is over');
    const far = { platform: 'unknown' as const, target: { dialIn: { e164: '+442079460123', digits: '1#' } } };
    const abroad = await h.hold({ eventUid: 'abroad@example.com', ...far });
    expect(await approve(abroad)).toContain('may not call its number');
    const near = { platform: 'unknown' as const, target: { dialIn: { e164: NUMBER, digits: '1#' } } };
    const phone = await h.hold({ eventUid: 'phone@example.com', ...near });
    expect(await approve(phone)).toBe('');
    expect(await approve(link)).toContain('in another meeting');

    await h.run(['settings', 'set', SLUG, 'meetings.max_joins_per_day', '1'], { confirm: true });
    const sameDay = await h.withStore((meetings) => meetings.get(phone));
    const startsAt = new Date(Date.parse(sameDay?.endsAt ?? '') + 60_000);
    if (startsAt.toDateString() === new Date(sameDay?.startsAt ?? '').toDateString()) {
      const full = await h.hold({
        eventUid: 'full@example.com',
        startsAt: startsAt.toISOString(),
        endsAt: new Date(startsAt.getTime() + 60_000).toISOString(),
      });
      expect(await approve(full)).toContain('as many meetings that day');
    }
    // Nothing that was refused moved or left an audit row.
    expect((await h.audit()).map((row) => row.reason)).toEqual(['approve']);
  });
});
