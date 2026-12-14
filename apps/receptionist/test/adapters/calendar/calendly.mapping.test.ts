// D4.9: Given a Zoom event whose link is not pushed yet, then is, a phone event, and a cancelled
// event, When they are read twice, Then the link appears at the second read under the same uid,
// the phone entry reaches the parser and the cancelled one is cancelled.
import { describe, expect, it } from 'vitest';
import { parseInvite } from '../../../src/meetings/invite/parse.js';
import { calendlyEvent, fakeCalendly } from '../../support/fake-calendly-calendar.js';
import { calendlyReader, signal, WINDOW } from './calendly-rig.js';

const ZOOM_URL = 'https://us02web.zoom.us/j/55501001234';
const PHONE = '+14155550100,,111222333#';
const PHONE_E164 = '+14155550100';

describe('calendar.calendly event mapping (D4.9)', () => {
  it('handles unpushed-then-pushed Zoom link, phone location and cancelled event across two reads', async () => {
    const zoom = calendlyEvent('zoom-evt-001', '2026-12-15T10:00:00Z', {
      name: 'Zoom Intro',
      location: { type: 'zoom', status: 'processing', join_url: ZOOM_URL },
    });
    const phone = calendlyEvent('phone-evt-002', '2026-12-15T11:00:00Z', {
      name: 'Phone Call',
      location: { type: 'inbound_call', location: PHONE },
    });
    const cancelled = calendlyEvent('cancelled-evt-003', '2026-12-15T12:00:00Z', {
      name: 'Cancelled Sync',
      status: 'canceled',
    });

    const calendly = fakeCalendly([zoom, phone, cancelled], {
      'zoom-evt-001': [{ email: 'alice@example.com', name: 'Alice Example' }],
      'phone-evt-002': [{ email: 'bob@example.com', name: 'Bob Example' }],
    });
    const reader = calendlyReader(calendly);

    // First read: Zoom link is not pushed yet -> no conference link.
    const first = await reader.list(WINDOW, signal());
    expect(first.complete).toBe(true);

    const firstZoom = first.events.find((e) => e.uid === 'zoom-evt-001');
    expect(firstZoom).toBeDefined();
    expect(firstZoom?.status).toBe('confirmed');
    expect(firstZoom?.conference).toBeUndefined();
    expect(firstZoom?.attendees.map((a) => a.address)).toEqual(['host@example.com', 'alice@example.com']);

    const firstPhone = first.events.find((e) => e.uid === 'phone-evt-002');
    expect(firstPhone).toBeDefined();
    expect(firstPhone?.conference).toEqual([{ kind: 'phone', value: PHONE }]);
    const parsedPhone = parseInvite(
      {
        conference: firstPhone?.conference,
        location: firstPhone?.text.location ?? '',
        description: firstPhone?.text.description ?? '',
      },
      { allowedCountries: ['US'] },
    );
    expect(parsedPhone.dialIn).toEqual({ e164: PHONE_E164, digits: ',,111222333#' });

    const firstCancelled = first.events.find((e) => e.uid === 'cancelled-evt-003');
    expect(firstCancelled).toBeDefined();
    expect(firstCancelled?.status).toBe('cancelled');

    // Second read: Zoom link is now pushed -> appears under the same uid.
    zoom.location = { type: 'zoom', status: 'pushed', join_url: ZOOM_URL };
    const second = await reader.list(WINDOW, signal());
    expect(second.complete).toBe(true);

    const secondZoom = second.events.find((e) => e.uid === 'zoom-evt-001');
    expect(secondZoom?.uid).toBe('zoom-evt-001');
    expect(secondZoom?.conference).toEqual([{ kind: 'link', value: ZOOM_URL }]);
    const parsedZoom = parseInvite(
      {
        conference: secondZoom?.conference,
        location: secondZoom?.text.location ?? '',
        description: secondZoom?.text.description ?? '',
      },
      { allowedCountries: ['US'] },
    );
    expect(parsedZoom.platform).toBe('zoom');
    expect(parsedZoom.link).toBe(ZOOM_URL);

    // Cancelled event stays cancelled and never fetched invitees.
    expect(second.events.find((e) => e.uid === 'cancelled-evt-003')?.status).toBe('cancelled');
    expect(calendly.requests.some((r) => r.path.includes('cancelled-evt-003'))).toBe(false);
  });
});
