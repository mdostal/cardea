// D4.3: status mapping, rescheduled bookings, host-in-attendees, and conference link recognition.
import { afterEach, expect, it } from 'vitest';
import { parseInvite } from '../../../src/meetings/invite/parse.js';
import { calcomBooking, calcomReader, type FakeCalcom, fakeCalcom } from '../../support/fake-calcom-calendar.js';
import { signal, WINDOW } from './caldav-rig.js';

let calcom: FakeCalcom | undefined;
afterEach(async () => {
  await calcom?.close();
  calcom = undefined;
});

it('maps every Cal.com status, reschedules, hosts in attendees, and meeting links', async () => {
  calcom = await fakeCalcom(
    [
      calcomBooking('bk-accepted', '2026-12-15T10:00:00Z', {
        icsUid: 'ics-accepted@example.com',
        status: 'accepted',
        title: 'Discovery Call',
        description: 'Agenda notes',
        location: 'https://meet.google.com/abc-defg-hij',
        hosts: [{ id: 1, name: 'Host', email: 'host@example.com' }],
        attendees: [{ name: 'Guest', email: 'guest@example.com' }],
      }),
      calcomBooking('bk-pending', '2026-12-15T11:00:00Z', {
        icsUid: undefined,
        status: 'pending',
        meetingUrl: 'https://zoom.us/j/1234567890',
        location: 'Online',
      }),
      calcomBooking('bk-awaiting', '2026-12-15T12:00:00Z', {
        icsUid: undefined,
        status: 'awaiting_host',
      }),
      calcomBooking('bk-rejected', '2026-12-15T13:00:00Z', {
        icsUid: undefined,
        status: 'rejected',
      }),
      // Rescheduled pair: old booking is cancelled, new booking has new uid + rescheduledFromUid.
      calcomBooking('bk-old', '2026-12-15T14:00:00Z', {
        icsUid: undefined,
        status: 'cancelled',
        rescheduledToUid: 'bk-new',
      }),
      calcomBooking('bk-new', '2026-12-15T15:00:00Z', {
        icsUid: undefined,
        status: 'accepted',
        rescheduledFromUid: 'bk-old',
      }),
    ],
    { pageSize: 10 },
  );

  const result = await calcomReader(calcom).list(WINDOW, signal());
  expect(result).toMatchObject({ complete: true, skipped: 0 });
  const byUid = new Map(result.events.map((e) => [e.uid, e]));

  const accepted = byUid.get('ics-accepted@example.com');
  expect(accepted).toBeDefined();
  expect(accepted?.status).toBe('confirmed');
  expect(accepted?.text).toEqual({
    summary: 'Discovery Call',
    description: 'Agenda notes',
    location: 'https://meet.google.com/abc-defg-hij',
  });
  // Hosts' addresses are included in attendees so `meetings.select: attendee` works.
  expect(accepted?.attendees.map((a) => a.address)).toEqual(['guest@example.com', 'host@example.com']);
  expect(accepted?.conference).toEqual([{ kind: 'link', value: 'https://meet.google.com/abc-defg-hij' }]);
  // Invitation parser recognises the conference link.
  const invite = parseInvite(
    {
      conference: accepted?.conference,
      location: accepted?.text.location ?? '',
      description: accepted?.text.description ?? '',
    },
    { allowedCountries: ['US'] },
  );
  expect(invite).toEqual({
    platform: 'google_meet',
    link: 'https://meet.google.com/abc-defg-hij',
  });

  // Deprecated `meetingUrl` fallback when `location` is not a web address.
  const pending = byUid.get('bk-pending');
  expect(pending?.status).toBe('tentative');
  expect(pending?.conference).toEqual([{ kind: 'link', value: 'https://zoom.us/j/1234567890' }]);
  const pendingInvite = parseInvite(
    {
      conference: pending?.conference,
      location: pending?.text.location ?? '',
      description: pending?.text.description ?? '',
    },
    { allowedCountries: ['US'] },
  );
  expect(pendingInvite).toEqual({
    platform: 'zoom',
    link: 'https://zoom.us/j/1234567890',
  });

  expect(byUid.get('bk-awaiting')?.status).toBe('tentative');
  expect(byUid.get('bk-rejected')?.status).toBe('cancelled');

  // Rescheduled: old occurrence is cancelled, new occurrence is confirmed.
  expect(byUid.get('bk-old')?.status).toBe('cancelled');
  expect(byUid.get('bk-new')?.status).toBe('confirmed');
});
