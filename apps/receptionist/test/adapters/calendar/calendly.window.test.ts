// D4.8: Given a window of three pages and a failing second page, When events are read, Then a good
// read returns the whole window and a failed one what it had with `complete: false`.
import { describe, expect, it } from 'vitest';
import { calendlyEvent, fakeCalendly } from '../../support/fake-calendly-calendar.js';
import { calendlyReader, signal, WINDOW } from './calendly-rig.js';

describe('calendar.calendly window pagination (D4.8)', () => {
  it('returns all three pages on a good read, and partial events with complete: false when page 2 fails', async () => {
    const events = Array.from({ length: 6 }, (_, i) =>
      calendlyEvent(`evt-page-${i + 1}`, `2026-12-${15 + Math.floor(i / 2)}T1${i % 2}:00:00Z`),
    );
    const calendly = fakeCalendly(events);
    calendly.pageSize = 2; // 6 events -> 3 pages

    const reader = calendlyReader(calendly);

    // Good read: all 3 pages returned with complete: true.
    const good = await reader.list(WINDOW, signal());
    expect(good.complete).toBe(true);
    expect(good.skipped).toBe(0);
    expect(good.events.map((e) => e.uid)).toEqual(events.map((_, i) => `evt-page-${i + 1}`));

    // Failing second page: returns what page 1 had with complete: false.
    calendly.resetRequests();
    calendly.pageAnswers = [undefined, { status: 500, body: '{"title":"Internal Server Error"}' }];
    const partial = await reader.list(WINDOW, signal());
    expect(partial.complete).toBe(false);
    expect(partial.events.map((e) => e.uid)).toEqual(['evt-page-1', 'evt-page-2']);
  });
});
