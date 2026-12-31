import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';
import { expect, it, vi } from 'vitest';
import { knockDialog } from '../../../src/adapters/channel/meet-browser/admission.js';
import { openBookingStore } from '../../../src/booking/store.js';
import { untrustedText } from '../../../src/events/types.js';
import { admission, bookedGuest, guestKey } from '../../../src/meetings/admission.js';
import { fixture, memorySink, parseFrames } from '../../events-stream/support.js';
import { meetingsHome } from '../../operations/meetings-home.js';
import { SLUG } from '../../support/fake-providers.js';

const path = '/abc-defg-hij';
const link = `https://meet.google.com${path}`;
it('rechecks the room, needs no host controls and never clicks a group control', async () => {
  const win = new Window({ url: link });
  try {
    vi.stubGlobal('document', win.document);
    vi.stubGlobal('location', win.location);
    win.document.body.innerHTML = readFileSync(new URL('./fixtures/admission.html', import.meta.url), 'utf8');
    const clicks: string[] = [];
    for (const button of win.document.querySelectorAll('button'))
      button.onclick = () => {
        clicks.push(button.getAttribute('aria-label') ?? '');
      };
    expect(knockDialog({ path })).toEqual(['Example Guest', 'Example Visitor']);
    const action = { name: 'Example Guest', deny: false };
    knockDialog({ path, action });
    knockDialog({ path, action: { name: 'Example Visitor', deny: true } });
    knockDialog({ path, action: { name: 'all', deny: false } });
    knockDialog({ path: '/other', action });
    // The organiser is away: Meet gives a guest the Admit buttons, but no host controls (PANT-4774).
    win.document.querySelector('button[aria-label="Host controls"]')?.remove();
    expect(knockDialog({ path })).toEqual(['Example Guest', 'Example Visitor']);
    expect(knockDialog({ path, action })).toEqual([]);
    expect(clicks).toEqual(['Admit Example Guest', 'Deny Example Visitor', 'Admit Example Guest']);
    for (const button of win.document.querySelectorAll('button[aria-label^="Admit"]')) button.remove();
    expect(knockDialog({ path, action })).toBeNull();
  } finally {
    vi.unstubAllGlobals();
    await win.happyDOM.close();
  }
});
it('binds the attendee to the booked occurrence and requires confirmation', async () => {
  const h = await meetingsHome();
  try {
    await h.withStore(async (_, db) => {
      const bookings = await openBookingStore(db);
      const slotStart = '2030-01-01T01:00:00Z';
      const b = await bookings.create({
        eventTypeId: 'demo',
        state: 'booking',
        slotStart,
        attendeeName: 'Guest',
        attendeeTimeZone: 'UTC',
      });
      await bookings.finishBooking(b.id, 'provider', undefined, link);
      expect(await bookedGuest(db, link, slotStart)).toBe('Guest');
      expect(await bookedGuest(db, link, '2030-01-02T01:00:00Z')).toBeUndefined();
      expect(await bookedGuest(db, `${link}x`, slotStart)).toBeUndefined();
      await bookings.markCancelled(b.id);
      expect(await bookedGuest(db, link, slotStart)).toBeUndefined();
    });
    expect((await h.api('meetings.admit', { slug: SLUG, name: 'Guest' })).status).toBe(409);
  } finally {
    await h.close();
  }
});
it('compares whole names, refuses ambiguity and consumes a one-time allowance', async () => {
  expect(guestKey(' AÉ   B ')).toBe(guestKey('ae\u0301 b'));
  expect(guestKey('a\u202eb')).toBe('');
  const report = vi.fn();
  const guests = admission(async () => 'Example Guest', report);
  const names = ['example  guest', 'Guest', 'Guest X', 'GUEST'];
  const act = vi.fn(async () => true);
  const door = { read: async () => names, act };
  await guests.poll(door);
  expect(act.mock.calls).toEqual([['example  guest', false]]);
  expect(await guests.decide({ name: 'guest' })).toBe(false);
  expect(await guests.decide({ name: 'Guest X', deny: true })).toBe(true);
  expect(await guests.decide({ name: 'Visitor', expect: true })).toBe(true);
  names.splice(0, names.length, 'visitor');
  await guests.poll(door);
  await guests.poll(door);
  expect(act.mock.calls).toEqual([
    ['example  guest', false],
    ['Guest X', true],
    ['visitor', false],
  ]);
  expect(report).toHaveBeenCalledWith('visitor', true);
  const away = { read: async () => null, act };
  await guests.poll(away);
  expect(await guests.decide({ name: 'Visitor', expect: true })).toBe(false);
  expect(act).toHaveBeenCalledTimes(3);
});
it('keeps the waiting name only in untrusted data on the correct live stream', async () => {
  const { bus, streams } = fixture();
  const sink = memorySink(),
    other = memorySink();
  const opened = streams.open({ scopeId: SLUG, tokenId: 'test' }, sink);
  streams.open({ scopeId: 'other', tokenId: 'test' }, other);
  if (opened.ok) await opened.stream.ready;
  const name = '<img src=x>';
  bus.publishKnock({
    type: 'meeting.knock',
    scopeId: SLUG,
    meetingId: 'm-1',
    data: { waiting: true },
    untrusted: { name: untrustedText(name, 'party') },
  });
  expect(other.text()).toBe('');
  const [frame] = parseFrames(sink.text());
  expect(frame?.event).toBe('meeting.knock');
  const payload = JSON.parse(frame?.data[0] ?? '');
  expect(payload.data).toEqual({ waiting: true });
  expect(payload.untrusted.name.text).toBe(name);
});

it('routes the CLI and API to the same live host and refuses a different meeting', async () => {
  const h = await meetingsHome();
  try {
    await h.addJoiner();
    const join = h.link.join.bind(h.link);
    const act = vi.fn(async () => true);
    h.link.join = async (req) => {
      await req.onKnocks?.({ read: async () => ['Example Guest'], act });
      return join(req);
    };
    const service = await h.start();
    const joined = await service.confirmed('meetings.join', { slug: SLUG, way_in: link });
    expect(joined.status).toBe(200);
    const input = { slug: SLUG, name: 'Example Guest' };
    expect((await service.confirmed('meetings.admit', { ...input, id: 'wrong' })).status).toBe(400);
    expect(act).not.toHaveBeenCalled();
    await h.must(['meetings', 'admit', SLUG, input.name, '--yes']);
    expect(act).toHaveBeenCalledWith(input.name, false);
    expect((await service.confirmed('meetings.admit', { ...input, id: joined.body.data.id, deny: true })).status).toBe(
      200,
    );
    expect(act).toHaveBeenCalledWith(input.name, true);
    await service.call('meetings.leave', { slug: SLUG, id: joined.body.data.id });
  } finally {
    await h.close();
  }
});
