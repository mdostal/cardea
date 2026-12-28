// D4.10: Given forty events and a limit of 50 requests a minute, When the calendar is read every
// five minutes, Then no minute has more than 50 requests and no event is missing its attendees.
import { describe, expect, it } from 'vitest';
import { calendlyEvent, fakeCalendly } from '../../support/fake-calendly-calendar.js';
import { calendlyReader, signal, WINDOW } from './calendly-rig.js';

describe('calendar.calendly rate limits and caching (D4.10)', () => {
  it('stays under 50 requests/minute across 5-minute polls of 40 events and keeps all attendees', async () => {
    const events = Array.from({ length: 40 }, (_, i) => {
      const day = 15 + Math.floor(i / 8);
      const hour = 9 + (i % 8);
      return calendlyEvent(
        `evt-40-${i + 1}`,
        `2026-12-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:00:00Z`,
      );
    });
    const invitees = Object.fromEntries(
      events.map((_, i) => [`evt-40-${i + 1}`, [{ email: `guest${i + 1}@example.com`, name: `Guest ${i + 1}` }]]),
    );

    let clockMs = Date.parse('2026-12-14T09:00:00.000Z');
    const calendly = fakeCalendly(events, invitees);
    calendly.now = () => clockMs;
    calendly.delayMs = 2; // let concurrent invitee fetches overlap to verify concurrency cap

    const reader = calendlyReader(calendly);

    // Poll 3 times, 5 minutes apart.
    for (let poll = 0; poll < 3; poll += 1) {
      const result = await reader.list(WINDOW, signal());
      expect(result.complete).toBe(true);
      expect(result.events).toHaveLength(40);
      for (let i = 0; i < 40; i += 1) {
        const ev = result.events.find((e) => e.uid === `evt-40-${i + 1}`);
        expect(ev?.attendees.map((a) => a.address)).toContain(`guest${i + 1}@example.com`);
      }
      clockMs += 5 * 60_000;
    }

    // Concurrency never exceeded 4.
    expect(calendly.maxInFlight).toBeLessThanOrEqual(4);

    // Group requests by 1-minute bucket: no minute exceeds 50 requests.
    const perMinute = new Map<number, number>();
    for (const req of calendly.requests) {
      const bucket = Math.floor(req.at / 60_000);
      perMinute.set(bucket, (perMinute.get(bucket) ?? 0) + 1);
    }
    for (const count of perMinute.values()) {
      expect(count).toBeLessThanOrEqual(50);
    }
    // First read: 1 /users/me + 1 /scheduled_events + 40 invitees = 42.
    // Second & third reads: 1 /scheduled_events each = 2. Total = 44.
    expect(calendly.requests).toHaveLength(44);
  });
});
