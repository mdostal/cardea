// J3.74: the calendar holds more than invitations to the receptionist. Everything else on it is dropped
// before it is stored, logged, published or answered.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { invite } from '../support/calendar-double.js';
import { SLUG } from '../support/fake-providers.js';
import { type CalendarHome, calendarHome } from './service-rig.js';
import { MINUTE } from './store-rig.js';

let h: CalendarHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const MARKS = ['MARKER-TITLE-0c11', 'MARKER-NOTES-5d22', 'marker-guest-8e33', 'marker-host-9f44', 'marker-uid-1a55'];
const [TITLE, NOTES, GUEST, OWNER, UID] = MARKS as [string, string, string, string, string];

/** Every file under a folder, as bytes a marker can be looked for in. */
function bytesUnder(dir: string): string {
  return readdirSync(dir, { recursive: true })
    .map((name) => join(dir, String(name)))
    .filter((file) => statSync(file).isFile())
    .map((file) => readFileSync(file, 'latin1'))
    .join('\n');
}

describe('what is not an invitation (J3.74)', () => {
  it('private events never enter Cardea', async () => {
    h = await calendarHome();
    const service = await h.open();
    const secret = (n: number, change = {}) =>
      invite(h?.in(40 + n) as number, {
        uid: `${UID}-${n}@example.com`,
        organiser: { address: `${OWNER}@example.com` },
        attendees: [{ address: `${GUEST}@example.com` }],
        text: {
          summary: `${TITLE} ${n}`,
          description: NOTES,
          location: `https://example.zoom.us/j/22222222222?pwd=${NOTES}`,
        },
        ...change,
      });
    h.calendar.events = [
      secret(1),
      invite(h.in(60)),
      secret(2, { attendees: [] }),
      secret(3, { status: 'cancelled' }),
      // An address that only looks like the receptionist's.
      secret(4, { attendees: [{ address: 'desk@example.com.example.net' }, { address: 'my-desk@example.com' }] }),
    ];
    const synced = await service.call('meetings.sync', { slug: SLUG });
    expect(synced.body.data).toMatchObject({ complete: true });
    await h.pass(6 * MINUTE);
    expect(h.calendar.reads.length).toBeGreaterThan(1);
    expect(await h.withStore((meetings) => meetings.list(50))).toHaveLength(1);

    const answers = [
      synced,
      await service.call('meetings.sync', { slug: SLUG }),
      await service.call('meetings.list', { slug: SLUG }),
      await service.call('status.get', {}),
      await service.call('doctor.run', {}),
    ];
    const places = {
      answers: JSON.stringify(answers),
      events: JSON.stringify(h.events),
      printed: h.printed(),
      files: bytesUnder(h.home),
    };
    // The search finds what is there: the one invitation is in the file.
    expect(places.files).toContain('Example planning');
    expect(h.events).toHaveLength(1);
    for (const [place, text] of Object.entries(places)) {
      for (const mark of MARKS)
        expect(text.toLowerCase().includes(mark.toLowerCase()), `${mark} in ${place}`).toBe(false);
    }
  });

  it('a calendar of its own: what its account accepted is an invitation', async () => {
    h = await calendarHome();
    await h.set('meetings.select', 'every_event');
    await h.open();
    h.calendar.events = [invite(h.in(60), { attendees: [], answer: 'accepted' })];
    await h.pass(6 * MINUTE);
    expect(await h.states()).toEqual([['scheduled', 'trusted_organiser']]);
  });
});
