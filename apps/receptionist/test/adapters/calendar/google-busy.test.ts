// S13.6 (PANT-2941): `calendar.google` answers busy() with one freebusy question for its own calendar and
// every listed one. Only start and end come back; a calendar the provider could not read makes the answer
// incomplete. The provider is the fake; nothing reaches a network.
import { afterEach, describe, expect, it } from 'vitest';
import { GOOGLE_FREEBUSY_URL } from '../../../src/adapters/calendar/google/settings.js';
import type { FetchLike } from '../../../src/adapters/calendar/ics-feed/index.js';
import { type FakeGoogle, fakeGoogle } from '../../support/fake-google-calendar.js';
import { googleReader, WINDOW } from './google-rig.js';

describe('S13.6 Google busy times', () => {
  let google: FakeGoogle | undefined;
  afterEach(async () => google?.close());

  async function withFreeBusy(answer: (ids: string[]) => unknown) {
    google = await fakeGoogle();
    const asked: { ids: string[]; authorised: boolean }[] = [];
    const inner = google.fetchImpl;
    const fetchImpl: FetchLike = async (input, init) => {
      if (String(input) !== GOOGLE_FREEBUSY_URL) return inner(input, init);
      const body = JSON.parse(String(init?.body)) as { items: { id: string }[] };
      const auth = String((init?.headers as Record<string, string>)?.authorization ?? '').replace(/^Bearer /, '');
      const ids = body.items.map((i) => i.id);
      asked.push({ ids, authorised: google?.access.has(auth) ?? false });
      return new Response(JSON.stringify(answer(ids)), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    return { reader: googleReader(google, { fetchImpl }), asked };
  }

  it('asks once for its own calendar and the listed ones, and gives intervals only', async () => {
    const { reader, asked } = await withFreeBusy(() => ({
      kind: 'calendar#freeBusy',
      calendars: {
        primary: { busy: [{ start: '2026-12-15T16:00:00Z', end: '2026-12-15T17:00:00Z' }] },
        'studio-team@example.com': {
          busy: [
            { start: '2026-12-15T16:30:00Z', end: '2026-12-15T18:00:00Z' },
            { start: '2026-12-16T15:00:00-06:00', end: '2026-12-16T16:00:00-06:00' },
          ],
        },
      },
    }));
    const busy = await reader.busy?.(WINDOW, AbortSignal.timeout(5_000), { calendars: ['studio-team@example.com'] });
    expect(asked).toEqual([{ ids: ['primary', 'studio-team@example.com'], authorised: true }]);
    expect(busy).toEqual({
      complete: true,
      intervals: [
        { start: '2026-12-15T16:00:00.000Z', end: '2026-12-15T18:00:00.000Z' },
        { start: '2026-12-16T21:00:00.000Z', end: '2026-12-16T22:00:00.000Z' },
      ],
    });
  });

  it('a calendar the provider could not read makes the answer incomplete', async () => {
    const { reader } = await withFreeBusy(() => ({
      calendars: {
        primary: { busy: [] },
        'studio-team@example.com': { errors: [{ domain: 'global', reason: 'notFound' }], busy: [] },
      },
    }));
    const busy = await reader.busy?.(WINDOW, AbortSignal.timeout(5_000), { calendars: ['studio-team@example.com'] });
    expect(busy).toEqual({ complete: false, intervals: [] });
  });
});
