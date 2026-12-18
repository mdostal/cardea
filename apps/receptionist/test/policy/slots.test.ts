// S13.6 (PANT-2941): discrete times across several calendars, labelled in both zones, with fallbacks.
// Two fake calendars (one answers busy() itself, one only lists events); nothing reaches a provider.
import { describe, expect, it } from 'vitest';
import { busyAcross } from '../../src/calendar/busy.js';
import type { CalendarEvent, CalendarReader } from '../../src/contracts/calendar.js';
import { type Proposal, proposeSlots } from '../../src/policy/slots.js';
import { examplePolicy } from './support.js';

// Monday 14 Dec 2026, 09:00 in Chicago (CST, UTC-6).
const NOW = Date.parse('2026-12-14T15:00:00.000Z');
const WINDOW = { from: '2026-12-14T00:00:00.000Z', to: '2027-01-01T00:00:00.000Z' };

/** A calendar that answers busy() itself, as Google's freebusy does. */
const answersBusy: CalendarReader = {
  async list() {
    throw new Error('busy() must be used');
  },
  async busy() {
    // Tue 15 Dec 10:00-12:00 CT.
    return { intervals: [{ start: '2026-12-15T16:00:00.000Z', end: '2026-12-15T18:00:00.000Z' }], complete: true };
  },
};

const event = (start: string, end: string, status: CalendarEvent['status'] = 'confirmed'): CalendarEvent => ({
  uid: `${start}-${status}`,
  originalStart: start,
  start,
  end,
  status,
  sequence: 0,
  attendees: [],
  text: { summary: 'Private appointment', description: '', location: '' },
});

/** A calendar that only lists events: busy times are worked out from them. */
const listsEvents: CalendarReader = {
  async list() {
    return {
      events: [
        // Mon 14 Dec all afternoon, and Wed 16 Dec the whole working day, in CT.
        event('2026-12-14T19:00:00.000Z', '2026-12-14T23:00:00.000Z'),
        event('2026-12-16T15:00:00.000Z', '2026-12-16T23:00:00.000Z'),
        // A cancelled event is not busy.
        event('2026-12-17T16:00:00.000Z', '2026-12-17T17:00:00.000Z', 'cancelled'),
      ],
      complete: true,
      skipped: 0,
    };
  },
};

const overlaps = (a: { start: string; end: string }, b: { start: string; end: string }) =>
  Date.parse(a.start) < Date.parse(b.end) && Date.parse(b.start) < Date.parse(a.end);

/** Minutes after midnight in Chicago. */
const ctMinutes = (iso: string) => {
  const p = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago',
    hourCycle: 'h23',
    hour: 'numeric',
    minute: 'numeric',
  }).formatToParts(new Date(iso));
  return Number(p.find((x) => x.type === 'hour')?.value) * 60 + Number(p.find((x) => x.type === 'minute')?.value);
};

describe('S13.6 discrete times across calendars', () => {
  it('two calendars and a weekday 06:00-10:00 block give 2-3 one-hour segments clear of both, named in CT and their zone', async () => {
    const busy = await busyAcross(
      [{ reader: answersBusy }, { reader: listsEvents }],
      WINDOW,
      AbortSignal.timeout(5_000),
    );
    expect(busy.complete).toBe(true);
    expect(JSON.stringify(busy)).not.toContain('Private appointment');

    const proposal = proposeSlots({
      policy: examplePolicy(),
      busy: busy.intervals,
      now: NOW,
      counterpartyZone: 'America/New_York',
    });
    expect(proposal.segments.length).toBeGreaterThanOrEqual(2);
    expect(proposal.segments.length).toBeLessThanOrEqual(3);
    expect(proposal.fallbacks).toEqual([]);
    for (const segment of proposal.segments) {
      expect(Date.parse(segment.end) - Date.parse(segment.start)).toBe(3_600_000);
      for (const b of busy.intervals) expect(overlaps(segment, b), segment.label).toBe(false);
      // Never inside the morning block: a segment starts at 10:00 CT or later.
      expect(ctMinutes(segment.start)).toBeGreaterThanOrEqual(600);
      expect(segment.label).toMatch(/ CT /);
      expect(segment.label).toMatch(/ ET\)$/);
    }
    // Discrete, never a wide range: each label names one hour.
    expect(proposal.segments[0]?.label).toMatch(/^[A-Z][a-z]{2}, [A-Z][a-z]{2} \d+, \d+:\d{2}–\d+:\d{2} [AP]M CT/);
  });

  it('a counterparty in UTC+4 asking for 7 AM CT: the morning block holds, and the evening-CT/their-morning option and the fallbacks are offered', () => {
    const proposal: Proposal = proposeSlots({
      policy: examplePolicy(),
      busy: [],
      now: NOW,
      counterpartyZone: 'Asia/Dubai',
      // Tue 15 Dec 07:00 CT.
      requested: '2026-12-15T13:00:00.000Z',
    });
    expect(proposal.requested).toEqual({ allowed: false, why: 'hard_block' });
    // Our 10:00-17:00 is their 20:00-03:00: no ordinary time fits both.
    expect(proposal.segments).toEqual([]);
    expect(proposal.fallbacks.map((f) => f.kind)).toEqual(['evening_window', 'async_video', 'screener_call']);
    const evening = proposal.fallbacks[0];
    if (evening?.kind !== 'evening_window') throw new Error('no evening option');
    expect(evening.segments.length).toBeGreaterThanOrEqual(2);
    for (const segment of evening.segments) {
      // 22:00-23:00 CT is 08:00-09:00 in Dubai.
      expect(ctMinutes(segment.start)).toBe(22 * 60);
      expect(segment.label).toContain('10:00–11:00 PM CT');
      expect(segment.label).toContain('8:00–9:00 AM GMT+4 Dubai');
    }
    const screener = proposal.fallbacks[2];
    expect(screener).toMatchObject({ kind: 'screener_call', earliest: '2026-12-21T15:00:00.000Z' });
  });

  it('a time asked for that is free is offered first', () => {
    const proposal = proposeSlots({
      policy: examplePolicy(),
      busy: [],
      now: NOW,
      requested: '2026-12-15T20:00:00.000Z',
    });
    expect(proposal.requested).toEqual({ allowed: true });
    expect(proposal.segments[0]?.start).toBe('2026-12-15T20:00:00.000Z');
  });

  it('offers nothing ordinary when a calendar could not be read', async () => {
    const failing: CalendarReader = {
      async list() {
        throw new Error('down');
      },
    };
    const busy = await busyAcross([{ reader: answersBusy }, { reader: failing }], WINDOW, AbortSignal.timeout(5_000));
    expect(busy.complete).toBe(false);
    const proposal = proposeSlots({
      policy: examplePolicy(),
      busy: busy.intervals,
      busyComplete: busy.complete,
      now: NOW,
    });
    expect(proposal.segments).toEqual([]);
    expect(proposal.fallbacks.map((f) => f.kind)).toEqual(['async_video', 'screener_call']);
  });
});
