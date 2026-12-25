// S16-11 (PANT-3291): the setup interview runs on every way in. A new install with only a model and a voice
// can talk now; the setup page shows only the ways that work, each with what it needs when it does not. A
// person's first booking on a setup link is the intake call, in its invitation and its calendar title; a
// second booking by the same person is an ordinary call.
import { afterEach, describe, expect, it } from 'vitest';
import { createBookingService, type NewMeeting } from '../../src/booking/index.js';
import type { BookedAppointment, BookingAdapter, BookingRequest } from '../../src/contracts/booking.js';
import { INTAKE_READY, INTAKE_TITLE_PREFIX, INTAKE_WAYS, intakeInvitation, waysIn } from '../../src/intake/channels.js';
import { bookingDb } from '../support/booking-store.js';
import { type FakeInstall, fakeInstall, NO_PHONE, SLUG } from '../support/fake-providers.js';

const closers: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (closers.length > 0) await closers.pop()?.();
});

/** A calendar that books every request and keeps what it was sent: the title and the invitation note. */
function recordingCalendar(): { adapter: BookingAdapter; sent: BookingRequest[] } {
  const sent: BookingRequest[] = [];
  const adapter: BookingAdapter = {
    eventTypes: async () => [],
    slots: async () => [],
    async book(request): Promise<BookedAppointment> {
      sent.push(request);
      return {
        bookingId: `booked-${sent.length}`,
        eventTypeId: request.slot.eventTypeId,
        start: request.slot.start,
        status: 'confirmed',
      };
    },
    link: async () => ({ url: 'https://booking.example.test/one-use', oneUse: true }),
    cancel: async () => undefined,
  };
  return { adapter, sent };
}

const SETUP: NewMeeting = {
  title: 'Getting started',
  start: '2026-12-15T10:00:00.000Z',
  eventTypeId: '101',
  attendees: [{ name: 'Alex Example', email: 'alex@example.com' }],
  setupLink: true,
};

describe('S16-11 the ways into a setup interview', () => {
  it('S16.110: a new install with only a model and a voice, "talk now" works', async () => {
    const facts = { llm: 'llm.openai', voice_runtime: 'voice_runtime.livekit', channel: null, booking: null };
    const ways = waysIn(SLUG, facts);
    expect(ways.map((w) => w.way)).toEqual([...INTAKE_WAYS]);
    const byWay = Object.fromEntries(ways.map((w) => [w.way, w]));
    expect(byWay.talk_now).toMatchObject({ label: 'Talk now', works: true });
    expect(byWay.talk_now?.how).toContain(`cardea talk ${SLUG} --voice --intake`);
    expect(byWay.type_instead).toMatchObject({ label: 'Type instead', works: true });
    expect(byWay.call_me).toMatchObject({ works: false, how: expect.stringContaining('phone number') });
    expect(byWay.book_a_time).toMatchObject({ works: false, how: expect.stringContaining('calendar') });

    // Without a voice, talking now says what it needs; without a model, nothing works.
    expect(waysIn(SLUG, { llm: 'llm.openai' })[0]).toMatchObject({
      works: false,
      how: `It needs browser voice: run cardea settings wizard ${SLUG} voice_runtime.`,
    });
    // Browser voice held beside the phone company's speech still talks now.
    const beside = {
      llm: 'llm.openai',
      voice_runtime: 'voice_runtime.carrier_speech',
      browser_voice: 'voice_runtime.livekit',
    };
    expect(waysIn(SLUG, beside)[0]?.works).toBe(true);
    expect(waysIn(SLUG, { ...beside, browser_voice: null })[0]?.works).toBe(false);
    expect(waysIn(SLUG, {}).every((w) => !w.works)).toBe(true);
    // A phone line is not enough to call a person while this build places no call of its own.
    const phone = { ...facts, channel: 'channel.phone-twilio' };
    expect(waysIn(SLUG, phone).find((w) => w.way === 'call_me')?.works).toBe(false);
    expect(waysIn(SLUG, phone, true).find((w) => w.way === 'call_me')?.works).toBe(true);

    // The same answer from the command line of a freshly set-up install with no phone.
    const install: FakeInstall = fakeInstall();
    closers.push(() => install.close());
    expect((await install.run(['init', '--answers', install.answersFile(NO_PHONE)])).err).toBe('');
    const got = await install.run(['intake', 'ways', SLUG, '--json']);
    expect(got.err).toBe('');
    const shown = JSON.parse(got.out) as { ways: { way: string; works: boolean }[] };
    expect(shown.ways.find((w) => w.way === 'talk_now')?.works).toBe(true);
    expect(shown.ways.find((w) => w.way === 'call_me')?.works).toBe(false);
  });

  it('S16.111: a first booking on a setup link, the invitation says it is the intake call and what to have ready', async () => {
    const { db, store } = await bookingDb();
    closers.push(() => db.close());
    const calendar = recordingCalendar();
    const service = createBookingService(store, calendar.adapter, {
      time_zone: 'UTC',
      meet_link: true,
      now: () => Date.parse(SETUP.start) - 86_400_000,
    });

    const made = await service.create({ ...SETUP, note: 'Mornings suit me best.' }, { mode: 'book' });
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    expect(made.booking).toMatchObject({ state: 'booked', intakeCall: true, title: 'Setup call: Getting started' });

    const [sent] = calendar.sent;
    expect(sent?.title).toBe(`${INTAKE_TITLE_PREFIX}: Getting started`);
    expect(sent?.note).toContain('This is your setup call');
    for (const line of INTAKE_READY) expect(sent?.note).toContain(line);
    expect(sent?.note).toContain('Mornings suit me best.');
    // It fits the booking contract however long the person's own note is.
    const long = intakeInvitation('x'.repeat(400), 'y'.repeat(600));
    expect(long.note.length).toBeLessThanOrEqual(500);
    expect(long.title.length).toBeLessThanOrEqual(200);
    expect(intakeInvitation('Setup call: again', undefined).title).toBe('Setup call: again');

    const listed = await service.list();
    expect(listed[0]?.intakeCall).toBe(true);
  });

  it('S16.112: a second booking by the same contact is an ordinary call', async () => {
    const { db, store } = await bookingDb();
    closers.push(() => db.close());
    const calendar = recordingCalendar();
    const service = createBookingService(store, calendar.adapter, {
      time_zone: 'UTC',
      meet_link: true,
      now: () => Date.parse(SETUP.start) - 86_400_000,
    });

    expect((await service.create(SETUP, { mode: 'book' })).ok).toBe(true);
    const again = await service.create(
      {
        ...SETUP,
        title: 'Follow-up',
        note: 'Next steps.',
        attendees: [{ name: 'Alex Example', email: 'ALEX@example.com' }],
      },
      { mode: 'book' },
    );
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.booking).toMatchObject({ intakeCall: false, title: 'Follow-up', note: 'Next steps.' });
    expect(calendar.sent[1]).toMatchObject({ title: 'Follow-up', note: 'Next steps.' });

    // A booking that is not on a setup link is never the intake call, even the first one.
    const plain = await service.create({
      ...SETUP,
      setupLink: false,
      attendees: [{ name: 'Sam', email: 'sam@example.com' }],
    });
    expect(plain.ok && plain.booking.intakeCall).toBe(false);
    // A refused intake call leaves the next setup booking as the intake call.
    const held = await service.create({ ...SETUP, attendees: [{ name: 'Kim', email: 'kim@example.com' }] });
    expect(held.ok && held.booking.intakeCall).toBe(true);
    if (held.ok) await service.refuse(held.booking.id);
    const retried = await service.create({ ...SETUP, attendees: [{ name: 'Kim', email: 'kim@example.com' }] });
    expect(retried.ok && retried.booking.intakeCall).toBe(true);
  });
});
